import { assertNoViolations, validateRefundInstructions } from "@holderflow/security";
import { createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, SystemProgram, TransactionMessage, VersionedTransaction, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { attachVaultSignature, type SigningIntent } from "./signer";
import { estimateFeeLamports, waitForConfirmation, type AdapterRuntime, type ConfirmationOutcome } from "./swap/adapter";

/**
 * Refunds return what a closed campaign's vault still holds to the campaign's creator —
 * the wallet that was verified on-chain at registration and bound to the vault key inside
 * the signing service. Nothing here accepts a destination from a caller.
 */
export interface RefundParams {
  vault: PublicKey;
  creator: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  decimals: number;
  computeUnitPriceMicroLamports: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

/** Compute budget for a bare lamport transfer (System transfer + two compute budget instructions). */
export const SOL_REFUND_COMPUTE_UNITS = 2_000;
/** Compute budget for: create creator ATA (idempotent) + TransferChecked + CloseAccount. */
export const TOKEN_REFUND_COMPUTE_UNITS = 80_000;

export const solRefundFeeLamports = (params: Pick<RefundParams, "computeUnitPriceMicroLamports">): bigint =>
  estimateFeeLamports(SOL_REFUND_COMPUTE_UNITS, params.computeUnitPriceMicroLamports);

export const tokenRefundFeeLamports = (params: Pick<RefundParams, "computeUnitPriceMicroLamports">): bigint =>
  estimateFeeLamports(TOKEN_REFUND_COMPUTE_UNITS, params.computeUnitPriceMicroLamports);

function compile(params: RefundParams, units: number, body: TransactionInstruction[], blockhash: string): VersionedTransaction {
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: params.computeUnitPriceMicroLamports }),
    ...body,
  ];
  assertNoViolations(
    validateRefundInstructions(instructions, {
      vault: params.vault,
      creator: params.creator,
      mint: params.mint,
      tokenProgram: params.tokenProgram,
      decimals: params.decimals,
      maxPriorityFeeMicroLamports: params.maxPriorityFeeMicroLamports,
      maxComputeUnits: params.maxComputeUnits,
    }),
  );
  return new VersionedTransaction(new TransactionMessage({ payerKey: params.vault, recentBlockhash: blockhash, instructions }).compileToV0Message());
}

/**
 * Moves the vault's whole token balance to the creator's token account (created if needed,
 * rent paid by the vault) and closes the vault's token account, which returns its rent to
 * the vault. With `amount` 0 it only closes the empty account.
 */
export function buildTokenRefundTransaction(params: RefundParams, amount: bigint, blockhash: string): VersionedTransaction {
  const vaultAta = getAssociatedTokenAddressSync(params.mint, params.vault, true, params.tokenProgram);
  const creatorAta = getAssociatedTokenAddressSync(params.mint, params.creator, true, params.tokenProgram);
  const body: TransactionInstruction[] = [];
  if (amount > 0n) {
    body.push(
      createAssociatedTokenAccountIdempotentInstruction(params.vault, creatorAta, params.creator, params.mint, params.tokenProgram),
      createTransferCheckedInstruction(vaultAta, params.mint, creatorAta, params.vault, amount, params.decimals, [], params.tokenProgram),
    );
  }
  body.push(createCloseAccountInstruction(vaultAta, params.vault, params.vault, [], params.tokenProgram));
  return compile(params, TOKEN_REFUND_COMPUTE_UNITS, body, blockhash);
}

/** Sends `lamports` from the vault to the creator. */
export function buildSolRefundTransaction(params: RefundParams, lamports: bigint, blockhash: string): VersionedTransaction {
  return compile(params, SOL_REFUND_COMPUTE_UNITS, [SystemProgram.transfer({ fromPubkey: params.vault, toPubkey: params.creator, lamports })], blockhash);
}

export interface SendRefundInput {
  runtime: AdapterRuntime;
  params: RefundParams;
  keyId: string;
  campaignId: string;
  build: (blockhash: string) => VersionedTransaction;
  /** Called with the signature BEFORE broadcast; must persist it durably. A throw aborts the send. */
  onSigned: (info: { signature: string; lastValidBlockHeight: number }) => Promise<void>;
}

export type RefundSendOutcome =
  | { status: "SIMULATION_FAILED" | "SIGNING_REJECTED"; error: string }
  | { status: ConfirmationOutcome; signature: string };

/**
 * Signs and broadcasts one refund transaction. Like every other spend it is simulated first,
 * its signature is persisted before broadcast, and an unclear broadcast is resolved by
 * confirmation — never by sending again.
 */
export async function sendRefundTransaction(input: SendRefundInput): Promise<RefundSendOutcome> {
  const { runtime, params } = input;
  const latest = await runtime.reader.getLatestBlockhash();
  const transaction = input.build(latest.blockhash);
  const simulation = await runtime.reader.simulate(transaction, []);
  if (simulation.err) return { status: "SIMULATION_FAILED", error: JSON.stringify(simulation.err) };

  const intent: SigningIntent = { kind: "REFUND", campaignId: input.campaignId, mint: params.mint.toBase58(), tokenProgram: params.tokenProgram.toBase58(), decimals: params.decimals };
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
    // May or may not have reached a leader; confirmation below decides.
  }
  return { status: await waitForConfirmation(runtime, signature, latest.lastValidBlockHeight), signature };
}
