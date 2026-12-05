import { checkQuote, type NormalizedQuote, type QuotePolicy, type QuoteRejection } from "@holderflow/core";
import { validateSwapInstructions, type Violation } from "@holderflow/security";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { MAX_TRANSACTION_BYTES, SIGNATURE_FEE_LAMPORTS, TOKEN_ACCOUNT_SIZE } from "../constants";
import type { PumpState } from "../pump";
import type { ChainReader } from "../reader";
import { attachVaultSignature, type SigningIntent, type VaultSigner } from "../signer";

export interface SwapRequest {
  vault: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  decimals: number;
  /** Lamports to spend on the purchase (fees and rent are budgeted separately). */
  inputLamports: bigint;
  slippageBps: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

export interface SwapQuote {
  quote: NormalizedQuote;
  /** Swap instructions WITHOUT a compute-unit limit; the adapter base adds it after simulation. */
  instructions: TransactionInstruction[];
  lookupTables: PublicKey[];
  /** Programs this route invokes at the top level; must be approved by policy and by the signer. */
  venuePrograms: string[];
  routeSummary: Record<string, string | number | boolean | null>;
}

export interface BuiltSwapTransaction {
  transaction: VersionedTransaction;
  lastValidBlockHeight: number;
}

export interface SimulatedEffect {
  lamportsOut: bigint;
  tokensIn: bigint;
  unitsConsumed: number;
}

export type ConfirmationOutcome = "CONFIRMED" | "FAILED" | "EXPIRED" | "UNKNOWN";

export interface Settlement {
  signature: string;
  slot: number;
  blockTime: number | null;
  /** Lamports that left the vault for the purchase itself (excludes network fee and rent). */
  solSpentLamports: bigint;
  feeLamports: bigint;
  /** Rent paid to create the vault's own token account, when this swap created it. */
  rentLamports: bigint;
  tokensReceived: bigint;
}

export type RouteCheck = { ok: true } | { ok: false; quoteRejections: QuoteRejection[]; violations: Violation[] };

/** The seven capabilities every liquidity adapter exposes. */
export interface SwapAdapter {
  readonly name: string;
  supports(pump: PumpState): boolean;
  quote(request: SwapRequest): Promise<SwapQuote>;
  validateRoute(quote: SwapQuote, request: SwapRequest, policy: QuotePolicy, nowMs: number): RouteCheck;
  buildTransaction(quote: SwapQuote, request: SwapRequest, computeUnitLimit: number): Promise<BuiltSwapTransaction>;
  simulate(built: BuiltSwapTransaction, quote: SwapQuote, request: SwapRequest): Promise<SimulatedEffect>;
  execute(built: BuiltSwapTransaction, keyId: string, intent: SigningIntent, request: SwapRequest, onSigned: (signature: string) => Promise<void>): Promise<string>;
  confirm(signature: string, lastValidBlockHeight: number): Promise<ConfirmationOutcome>;
  reconcile(signature: string, request: SwapRequest): Promise<Settlement | null>;
}

export class SwapSimulationError extends Error {
  constructor(message: string, public readonly logs: string[] = []) {
    super(message);
    this.name = "SwapSimulationError";
  }
}

const tokenAmount = (data: Buffer | undefined): bigint => (data && data.length >= 72 ? data.readBigUInt64LE(64) : 0n);

export interface AdapterRuntime {
  reader: ChainReader;
  signer: VaultSigner;
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  /** Give up waiting (outcome UNKNOWN) after this long; the caller then reconciles. */
  confirmTimeoutMs?: number;
}

/** Shared implementation of everything except venue-specific quoting. */
export abstract class BaseSwapAdapter implements SwapAdapter {
  abstract readonly name: string;
  constructor(protected readonly runtime: AdapterRuntime) {}

  abstract supports(pump: PumpState): boolean;
  abstract quote(request: SwapRequest): Promise<SwapQuote>;

  validateRoute(quote: SwapQuote, request: SwapRequest, policy: QuotePolicy, nowMs: number): RouteCheck {
    const quoteCheck = checkQuote(quote.quote, policy, request.inputLamports, nowMs);
    const violations = validateSwapInstructions(quote.instructions, {
      vault: request.vault,
      mint: request.mint,
      tokenProgram: request.tokenProgram,
      venuePrograms: new Set(quote.venuePrograms),
      maxWrapLamports: request.inputLamports,
      maxPriorityFeeMicroLamports: request.maxPriorityFeeMicroLamports,
      maxComputeUnits: request.maxComputeUnits,
    });
    if (quoteCheck.ok && violations.length === 0) return { ok: true };
    return { ok: false, quoteRejections: quoteCheck.rejections, violations };
  }

  async buildTransaction(quote: SwapQuote, request: SwapRequest, computeUnitLimit: number): Promise<BuiltSwapTransaction> {
    const { reader } = this.runtime;
    const [tables, latest] = await Promise.all([reader.getAddressLookupTables(quote.lookupTables), reader.getLatestBlockhash()]);
    const withoutLimit = quote.instructions.filter((ix) => !(ix.programId.equals(ComputeBudgetProgram.programId) && ix.data[0] === 2));
    const message = new TransactionMessage({
      payerKey: request.vault,
      recentBlockhash: latest.blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(computeUnitLimit, request.maxComputeUnits) }), ...withoutLimit],
    }).compileToV0Message(tables);
    const transaction = new VersionedTransaction(message);
    if (transaction.serialize().length > MAX_TRANSACTION_BYTES) throw new Error("Swap transaction exceeds the Solana size limit");
    return { transaction, lastValidBlockHeight: latest.lastValidBlockHeight };
  }

  async simulate(built: BuiltSwapTransaction, quote: SwapQuote, request: SwapRequest): Promise<SimulatedEffect> {
    const { reader } = this.runtime;
    const vaultAta = getAssociatedTokenAddressSync(request.mint, request.vault, true, request.tokenProgram);
    const [lamportsBefore, ataBefore] = await Promise.all([reader.getBalance(request.vault), reader.getAccount(vaultAta)]);
    const result = await reader.simulate(built.transaction, [request.vault, vaultAta]);
    if (result.err) throw new SwapSimulationError(`Simulation failed: ${JSON.stringify(result.err)}`, result.logs);
    const lamportsAfter = result.accounts[0]?.lamports ?? 0n;
    const lamportsOut = lamportsBefore > lamportsAfter ? lamportsBefore - lamportsAfter : 0n;
    const tokensIn = tokenAmount(result.accounts[1]?.data) - tokenAmount(ataBefore?.data);
    if (tokensIn < quote.quote.minOut) throw new SwapSimulationError(`Simulated output ${tokensIn} is below the minimum ${quote.quote.minOut}`, result.logs);
    return { lamportsOut, tokensIn, unitsConsumed: result.unitsConsumed ?? request.maxComputeUnits };
  }

  async execute(built: BuiltSwapTransaction, keyId: string, intent: SigningIntent, request: SwapRequest, onSigned: (signature: string) => Promise<void>): Promise<string> {
    const unsigned = Buffer.from(built.transaction.serialize()).toString("base64");
    const signature = await this.runtime.signer.sign({ keyId, transaction: unsigned, intent });
    attachVaultSignature(built.transaction, request.vault, signature);
    // Persist the signature BEFORE broadcasting, so a crash after this line can be reconciled.
    await onSigned(signature);
    await this.runtime.reader.send(built.transaction.serialize());
    return signature;
  }

  async confirm(signature: string, lastValidBlockHeight: number): Promise<ConfirmationOutcome> {
    return waitForConfirmation(this.runtime, signature, lastValidBlockHeight);
  }

  async reconcile(signature: string, request: SwapRequest): Promise<Settlement | null> {
    return reconcileSwapSettlement(this.runtime.reader, signature, request);
  }
}

/**
 * Derives what a landed purchase actually did to the vault from the transaction itself.
 * Used for normal settlement and for crash recovery of a persisted signature.
 */
export async function reconcileSwapSettlement(reader: ChainReader, signature: string, request: Pick<SwapRequest, "vault" | "mint" | "tokenProgram">): Promise<Settlement | null> {
  const tx = await reader.getTransaction(signature);
  if (!tx || tx.err) return null;
  const vault = request.vault.toBase58();
  const vaultAta = getAssociatedTokenAddressSync(request.mint, request.vault, true, request.tokenProgram).toBase58();
  const index = tx.accountKeys.indexOf(vault);
  const lamportsOut = index === -1 ? 0n : (tx.preBalances[index] ?? 0n) - (tx.postBalances[index] ?? 0n);
  const pre = tx.preTokenBalances.find((b) => b.account === vaultAta);
  const post = tx.postTokenBalances.find((b) => b.account === vaultAta);
  const ataIndex = tx.accountKeys.indexOf(vaultAta);
  const ataCreated = ataIndex !== -1 && (tx.preBalances[ataIndex] ?? 0n) === 0n && (tx.postBalances[ataIndex] ?? 0n) > 0n;
  // Rent is the exemption minimum for the account's size — not its balance, which for a
  // wrapped-SOL account also contains the wrapped lamports.
  const ataSize = ataCreated ? ((await reader.getAccount(new PublicKey(vaultAta)))?.data.length ?? TOKEN_ACCOUNT_SIZE) : 0;
  const rentLamports = ataCreated ? await reader.getMinimumBalanceForRentExemption(ataSize) : 0n;
  const solSpent = lamportsOut - tx.feeLamports - rentLamports;
  return {
    signature,
    slot: tx.slot,
    blockTime: tx.blockTime,
    solSpentLamports: solSpent > 0n ? solSpent : 0n,
    feeLamports: tx.feeLamports,
    rentLamports,
    tokensReceived: (post?.amount ?? 0n) - (pre?.amount ?? 0n),
  };
}

/**
 * Waits for a signature to confirm. EXPIRED is returned only when the blockhash can no
 * longer land AND the signature is still unknown — the one case where the transaction
 * is definitely dead. A timeout returns UNKNOWN and must be reconciled, never retried.
 */
export async function waitForConfirmation(runtime: Pick<AdapterRuntime, "reader" | "sleep" | "pollIntervalMs" | "confirmTimeoutMs">, signature: string, lastValidBlockHeight: number): Promise<ConfirmationOutcome> {
  const sleep = runtime.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const interval = runtime.pollIntervalMs ?? 1_000;
  const deadline = Date.now() + (runtime.confirmTimeoutMs ?? 90_000);
  for (;;) {
    const status = await runtime.reader.getSignatureStatus(signature);
    if (status.state === "CONFIRMED" || status.state === "FINALIZED") return status.err ? "FAILED" : "CONFIRMED";
    if (status.state === "NOT_FOUND") {
      const height = await runtime.reader.getBlockHeight();
      if (height > lastValidBlockHeight) {
        const again = await runtime.reader.getSignatureStatus(signature);
        if (again.state === "NOT_FOUND") return "EXPIRED";
        continue;
      }
    }
    if (Date.now() > deadline) return "UNKNOWN";
    await sleep(interval);
  }
}

/** Estimated network fee of a single-signature transaction, in lamports. */
export function estimateFeeLamports(computeUnitLimit: number, microLamportsPerUnit: bigint): bigint {
  return SIGNATURE_FEE_LAMPORTS + (BigInt(computeUnitLimit) * microLamportsPerUnit + 999_999n) / 1_000_000n;
}
