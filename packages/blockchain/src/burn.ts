import { assertNoViolations, validateBurnInstructions } from "@holderflow/security";
import { createBurnCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, TransactionMessage, VersionedTransaction, type PublicKey } from "@solana/web3.js";
import type { ChainReader } from "./reader";
import { attachVaultSignature, type SigningIntent, type VaultSigner } from "./signer";
import { waitForConfirmation, type ConfirmationOutcome } from "./swap/adapter";

/** Destroying tokens a vault holds. A burn has no destination: the supply simply shrinks. */
export interface BurnParams {
  vault: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  decimals: number;
  amount: bigint;
  computeUnitPriceMicroLamports: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

/** Builds the burn transaction and checks it against the same policy the signer enforces. */
export function buildBurnTransaction(params: BurnParams, blockhash: string, computeUnitLimit: number): VersionedTransaction {
  const vaultAta = getAssociatedTokenAddressSync(params.mint, params.vault, true, params.tokenProgram);
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(computeUnitLimit, params.maxComputeUnits) }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: params.computeUnitPriceMicroLamports }),
    createBurnCheckedInstruction(vaultAta, params.mint, params.vault, params.amount, params.decimals, [], params.tokenProgram),
  ];
  assertNoViolations(validateBurnInstructions(instructions, { vault: params.vault, mint: params.mint, tokenProgram: params.tokenProgram, decimals: params.decimals, amount: params.amount, maxPriorityFeeMicroLamports: params.maxPriorityFeeMicroLamports, maxComputeUnits: params.maxComputeUnits }));
  return new VersionedTransaction(new TransactionMessage({ payerKey: params.vault, recentBlockhash: blockhash, instructions }).compileToV0Message());
}

export interface SendBurnInput {
  runtime: { reader: ChainReader; signer: VaultSigner; sleep?: (ms: number) => Promise<void> };
  params: BurnParams;
  keyId: string;
  campaignId: string;
  roundId: string;
  /** Persist the signature BEFORE broadcast, so an interrupted run is reconciled, never resent. */
  onSigned: (submission: { signature: string; lastValidBlockHeight: number }) => Promise<void>;
}

export type BurnOutcome = { status: "SIMULATION_FAILED"; error: string } | { status: "SIGNING_REJECTED"; error: string } | { status: ConfirmationOutcome; signature: string };

/** Builds, simulates, signs, persists, broadcasts and waits for one burn. */
export async function sendBurn(input: SendBurnInput): Promise<BurnOutcome> {
  const { runtime, params } = input;
  const latest = await runtime.reader.getLatestBlockhash();
  const probe = buildBurnTransaction(params, latest.blockhash, params.maxComputeUnits);
  const simulation = await runtime.reader.simulate(probe, []);
  if (simulation.err) return { status: "SIMULATION_FAILED", error: JSON.stringify(simulation.err) };
  const limit = Math.min(params.maxComputeUnits, Math.ceil((simulation.unitsConsumed ?? params.maxComputeUnits) * 1.2) + 2_000);
  const transaction = buildBurnTransaction(params, latest.blockhash, limit);

  const intent: SigningIntent = { kind: "BURN", campaignId: input.campaignId, roundId: input.roundId, mint: params.mint.toBase58(), tokenProgram: params.tokenProgram.toBase58(), decimals: params.decimals, amount: params.amount.toString() };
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
    // The broadcast may or may not have reached a leader; confirmation resolves it, never a blind resend.
  }
  return { status: await waitForConfirmation(runtime, signature, latest.lastValidBlockHeight), signature };
}
