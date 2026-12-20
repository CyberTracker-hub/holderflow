import { assertNoViolations, validateDistributionInstructions } from "@holderflow/security";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { MAX_TRANSACTION_BYTES } from "./constants";
import type { ChainReader } from "./reader";
import { attachVaultSignature, type SigningIntent, type VaultSigner } from "./signer";
import { waitForConfirmation, type AdapterRuntime, type ConfirmationOutcome } from "./swap/adapter";

export interface DistributionParams {
  vault: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  decimals: number;
  amountPerRecipient: bigint;
  /** Planned amount per recipient wallet; when present it replaces `amountPerRecipient`. */
  amounts?: ReadonlyMap<string, bigint>;
  computeUnitPriceMicroLamports: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

/** What this recipient is paid: their own planned amount, or the round's uniform amount. */
export function amountFor(params: Pick<DistributionParams, "amountPerRecipient" | "amounts">, wallet: string): bigint {
  if (!params.amounts) return params.amountPerRecipient;
  const amount = params.amounts.get(wallet);
  if (amount === undefined || amount <= 0n) throw new Error(`No planned amount for recipient ${wallet}`);
  return amount;
}

/** Idempotent token-account creation followed by a checked transfer, for each recipient. */
export function buildRecipientInstructions(params: DistributionParams, recipients: readonly string[]): TransactionInstruction[] {
  const vaultAta = getAssociatedTokenAddressSync(params.mint, params.vault, true, params.tokenProgram);
  return recipients.flatMap((wallet) => {
    const owner = new PublicKey(wallet);
    const ata = getAssociatedTokenAddressSync(params.mint, owner, false, params.tokenProgram);
    return [
      createAssociatedTokenAccountIdempotentInstruction(params.vault, ata, owner, params.mint, params.tokenProgram),
      createTransferCheckedInstruction(vaultAta, params.mint, ata, params.vault, amountFor(params, wallet), params.decimals, [], params.tokenProgram),
    ];
  });
}

export function buildDistributionTransaction(params: DistributionParams, recipients: readonly string[], blockhash: string, computeUnitLimit: number): VersionedTransaction {
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(computeUnitLimit, params.maxComputeUnits) }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: params.computeUnitPriceMicroLamports }),
    ...buildRecipientInstructions(params, recipients),
  ];
  assertNoViolations(
    validateDistributionInstructions(instructions, {
      vault: params.vault,
      mint: params.mint,
      tokenProgram: params.tokenProgram,
      decimals: params.decimals,
      amountPerRecipient: params.amountPerRecipient,
      amounts: params.amounts ? new Map(recipients.map((wallet) => [wallet, amountFor(params, wallet)])) : undefined,
      allowedRecipients: new Set(recipients),
      maxPriorityFeeMicroLamports: params.maxPriorityFeeMicroLamports,
      maxComputeUnits: params.maxComputeUnits,
    }),
  );
  const message = new TransactionMessage({ payerKey: params.vault, recentBlockhash: blockhash, instructions }).compileToV0Message();
  return new VersionedTransaction(message);
}

const PLACEHOLDER_BLOCKHASH = "11111111111111111111111111111111";

function fits(params: DistributionParams, recipients: readonly string[]): boolean {
  try {
    // +64 bytes for the signature that will be attached later is already part of serialize().
    return buildDistributionTransaction(params, recipients, PLACEHOLDER_BLOCKHASH, params.maxComputeUnits).serialize().length <= MAX_TRANSACTION_BYTES;
  } catch {
    return false;
  }
}

/** Packs recipients into the fewest batches that respect Solana's transaction size limit. */
export function packBatches(params: DistributionParams, recipients: readonly string[], maxPerBatch = 20): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  for (const wallet of recipients) {
    const candidate = [...current, wallet];
    if (candidate.length <= maxPerBatch && fits(params, candidate)) {
      current = candidate;
    } else {
      if (current.length === 0) throw new Error("A single recipient does not fit into a transaction");
      batches.push(current);
      current = [wallet];
    }
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Reads the campaign-token balance of each wallet's associated token account. Missing account = 0. */
export async function readTokenBalances(reader: ChainReader, mint: PublicKey, tokenProgram: PublicKey, wallets: readonly string[]): Promise<Map<string, bigint>> {
  const atas = wallets.map((w) => getAssociatedTokenAddressSync(mint, new PublicKey(w), true, tokenProgram));
  const accounts = await reader.getMultipleAccounts(atas);
  const balances = new Map<string, bigint>();
  wallets.forEach((wallet, i) => {
    const account = accounts[i];
    const valid = account && account.owner.equals(tokenProgram) && account.data.length >= 72;
    balances.set(wallet, valid ? account.data.readBigUInt64LE(64) : 0n);
  });
  return balances;
}

/** For each wallet: whether its token account exists (decides whether rent must be budgeted). */
export async function tokenAccountsExist(reader: ChainReader, mint: PublicKey, tokenProgram: PublicKey, wallets: readonly string[]): Promise<Map<string, boolean>> {
  const atas = wallets.map((w) => getAssociatedTokenAddressSync(mint, new PublicKey(w), true, tokenProgram));
  const accounts = await reader.getMultipleAccounts(atas);
  return new Map(wallets.map((w, i) => [w, accounts[i] !== null && accounts[i] !== undefined]));
}

/** Whether an address is a plain wallet: on the ed25519 curve and either unfunded or owned by the System Program. */
export async function classifyWalletAccounts(reader: ChainReader, wallets: readonly string[]): Promise<Map<string, boolean>> {
  const keys = wallets.map((w) => new PublicKey(w));
  const accounts = await reader.getMultipleAccounts(keys);
  const SYSTEM = "11111111111111111111111111111111";
  return new Map(
    wallets.map((w, i) => {
      const account = accounts[i];
      const onCurve = PublicKey.isOnCurve(keys[i]!.toBytes());
      const plain = onCurve && (!account || (account.owner.toBase58() === SYSTEM && !account.executable && account.data.length === 0));
      return [w, plain];
    }),
  );
}

export interface BatchSubmission {
  signature: string;
  lastValidBlockHeight: number;
}

export interface SendBatchInput {
  runtime: AdapterRuntime & { signer: VaultSigner };
  params: DistributionParams;
  recipients: readonly string[];
  keyId: string;
  campaignId: string;
  roundId: string;
  /** Persist the signature for these recipients BEFORE broadcast. */
  onSigned: (submission: BatchSubmission) => Promise<void>;
}

export type BatchOutcome =
  | { status: "SIMULATION_FAILED"; error: string }
  | { status: "SIGNING_REJECTED"; error: string }
  | { status: ConfirmationOutcome; signature: string };

/** Builds, simulates, signs, persists, broadcasts and waits for one batch of transfers. */
export async function sendDistributionBatch(input: SendBatchInput): Promise<BatchOutcome> {
  const { runtime, params, recipients } = input;
  const latest = await runtime.reader.getLatestBlockhash();

  const probe = buildDistributionTransaction(params, recipients, latest.blockhash, params.maxComputeUnits);
  const simulation = await runtime.reader.simulate(probe, []);
  if (simulation.err) return { status: "SIMULATION_FAILED", error: JSON.stringify(simulation.err) };
  const limit = Math.min(params.maxComputeUnits, Math.ceil((simulation.unitsConsumed ?? params.maxComputeUnits) * 1.2) + 2_000);
  const transaction = buildDistributionTransaction(params, recipients, latest.blockhash, limit);

  const intent: SigningIntent = {
    kind: "DISTRIBUTION",
    campaignId: input.campaignId,
    roundId: input.roundId,
    mint: params.mint.toBase58(),
    tokenProgram: params.tokenProgram.toBase58(),
    decimals: params.decimals,
    amountPerRecipient: params.amountPerRecipient.toString(),
    recipients: [...recipients],
    ...(params.amounts ? { amounts: recipients.map((wallet) => amountFor(params, wallet).toString()) } : {}),
  };

  let signature: string;
  try {
    signature = await runtime.signer.sign({ keyId: input.keyId, transaction: Buffer.from(transaction.serialize()).toString("base64"), intent });
    attachVaultSignature(transaction, params.vault, signature);
  } catch (error) {
    return { status: "SIGNING_REJECTED", error: (error as Error).message };
  }

  await input.onSigned({ signature, lastValidBlockHeight: latest.lastValidBlockHeight });
  try {
    await runtime.reader.send(transaction.serialize());
  } catch {
    // The broadcast may or may not have reached a leader. Fall through to confirmation,
    // which resolves it as CONFIRMED, EXPIRED or UNKNOWN — never a blind resend.
  }
  return { status: await waitForConfirmation(runtime, signature, latest.lastValidBlockHeight), signature };
}
