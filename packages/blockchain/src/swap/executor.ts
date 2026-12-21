import type { QuotePolicy, QuoteRejection } from "@holderflow/core";
import type { Violation } from "@holderflow/security";
import type { SigningIntent } from "../signer";
import { SwapSimulationError, estimateFeeLamports, type Settlement, type SwapAdapter, type SwapQuote, type SwapRequest } from "./adapter";

export type SwapOutcome =
  | { status: "REJECTED"; reason: string; quoteRejections: QuoteRejection[]; violations: Violation[]; quote: SwapQuote | null }
  | { status: "CONFIRMED"; quote: SwapQuote; settlement: Settlement }
  /** The transaction landed and failed on-chain; only the network fee was spent. */
  | { status: "FAILED"; quote: SwapQuote; signature: string }
  /** The blockhash expired and the signature never appeared: nothing was spent. */
  | { status: "EXPIRED"; quote: SwapQuote; signature: string }
  /** Outcome not yet known. Must be reconciled from `signature`; must not be retried. */
  | { status: "AMBIGUOUS"; quote: SwapQuote; signature: string };

export interface RunSwapInput {
  adapter: SwapAdapter;
  request: SwapRequest;
  policy: QuotePolicy;
  keyId: string;
  campaignId: string;
  roundId: string;
  /** Total lamports this purchase may take out of the vault, purchase + fees + own-ATA rent. */
  maxLamportsOut: bigint;
  now: () => number;
  /** Called with the quote once it passed validation and simulation, before signing. */
  onQuoted: (quote: SwapQuote) => Promise<void>;
  /** Called with the signature after signing and BEFORE broadcast. Must persist it. */
  onSigned: (signature: string, lastValidBlockHeight: number) => Promise<void>;
}

const reject = (reason: string, quote: SwapQuote | null = null, quoteRejections: QuoteRejection[] = [], violations: Violation[] = []): SwapOutcome => ({
  status: "REJECTED",
  reason,
  quoteRejections,
  violations,
  quote,
});

/**
 * How far over the round budget a simulated purchase may be and still be retried once with a
 * smaller purchase. A venue can ask the buyer for a one-time cost the plan could not know (an
 * account the venue creates for a first-time buyer, for example). The budget itself is never
 * raised: the purchase is made smaller until everything fits inside it, or it is not made.
 */
export const BUDGET_FIT_MAX_LAMPORTS = 5_000_000n;
/** Headroom on the retry, for compute-unit differences between two simulations. */
export const BUDGET_FIT_MARGIN_LAMPORTS = 10_000n;

type Prepared =
  | { kind: "READY"; request: SwapRequest; quote: SwapQuote; built: Awaited<ReturnType<SwapAdapter["buildTransaction"]>> }
  | { kind: "OVER_BUDGET"; quote: SwapQuote; reason: string; overBy: bigint }
  | { kind: "REJECTED"; outcome: SwapOutcome };

/** Quote → validation → simulation → budget check, for one purchase size. Nothing is signed here. */
async function prepareSwap(input: RunSwapInput, request: SwapRequest): Promise<Prepared> {
  const { adapter, policy } = input;

  let quote: SwapQuote;
  try {
    quote = await adapter.quote(request);
  } catch (error) {
    return { kind: "REJECTED", outcome: reject(`quote failed: ${(error as Error).message}`) };
  }

  const route = adapter.validateRoute(quote, request, policy, input.now());
  if (!route.ok) return { kind: "REJECTED", outcome: reject("quote or route rejected by policy", quote, route.quoteRejections, route.violations) };

  try {
    // First pass at the maximum unit limit to measure consumption, second pass with a tight limit.
    const probe = await adapter.buildTransaction(quote, request, request.maxComputeUnits);
    const measured = await adapter.simulate(probe, quote, request);
    const limit = Math.min(request.maxComputeUnits, Math.ceil(measured.unitsConsumed * 1.2) + 5_000);
    const built = await adapter.buildTransaction(quote, request, limit);
    const effect = await adapter.simulate(built, quote, request);
    const spend = effect.lamportsOut + estimateFeeLamports(limit, request.maxPriorityFeeMicroLamports);
    if (spend > input.maxLamportsOut) {
      return { kind: "OVER_BUDGET", quote, reason: `simulated spend ${spend} exceeds the round budget ${input.maxLamportsOut}`, overBy: spend - input.maxLamportsOut };
    }
    return { kind: "READY", request, quote, built };
  } catch (error) {
    if (error instanceof SwapSimulationError) return { kind: "REJECTED", outcome: reject(error.message, quote) };
    return { kind: "REJECTED", outcome: reject(`transaction construction failed: ${(error as Error).message}`, quote) };
  }
}

/**
 * Purchase pipeline, steps 4–13 of the execution protections (status, balance and lock
 * checks are the caller's job, since they involve the database):
 * fresh quote → output and price-impact validation → instruction validation →
 * simulation → budget check → isolated signing → broadcast → confirmation → settlement
 * from the landed transaction.
 *
 * A purchase that simulates slightly over the budget is prepared once more, smaller by the
 * overshoot. Nothing has been signed at that point, so this is a new purchase, not a retry
 * of a sent one.
 */
export async function runSwap(input: RunSwapInput): Promise<SwapOutcome> {
  const { adapter, policy } = input;

  let prepared = await prepareSwap(input, input.request);
  if (prepared.kind === "OVER_BUDGET") {
    const shave = prepared.overBy + BUDGET_FIT_MARGIN_LAMPORTS;
    if (prepared.overBy > BUDGET_FIT_MAX_LAMPORTS || shave >= input.request.inputLamports) return reject(prepared.reason, prepared.quote);
    prepared = await prepareSwap(input, { ...input.request, inputLamports: input.request.inputLamports - shave });
  }
  if (prepared.kind === "OVER_BUDGET") return reject(prepared.reason, prepared.quote);
  if (prepared.kind === "REJECTED") return prepared.outcome;
  const { request, quote, built } = prepared;

  // The quote may have aged during simulation; re-check staleness right before signing.
  const recheck = adapter.validateRoute(quote, request, policy, input.now());
  if (!recheck.ok) return reject("quote went stale before signing", quote, recheck.quoteRejections, recheck.violations);

  await input.onQuoted(quote);

  const intent: SigningIntent = {
    kind: "SWAP",
    campaignId: input.campaignId,
    roundId: input.roundId,
    mint: request.mint.toBase58(),
    tokenProgram: request.tokenProgram.toBase58(),
    maxLamportsOut: input.maxLamportsOut.toString(),
    minTokensIn: quote.quote.minOut.toString(),
    venuePrograms: quote.venuePrograms,
  };

  let signature: string | null = null;
  let persisted = false;
  try {
    signature = await adapter.execute(built, input.keyId, intent, request, async (sig) => {
      signature = sig;
      await input.onSigned(sig, built.lastValidBlockHeight);
      persisted = true;
    });
  } catch (error) {
    // Not signed → nothing can land.
    if (!signature) return reject(`signing failed: ${(error as Error).message}`, quote);
    // Signed but persisting the signature failed → the transaction was never broadcast
    // (broadcast only happens after persistence). Surface the error to the caller.
    if (!persisted) throw error;
    // Persisted and the broadcast call failed → it may or may not have gone out: reconcile.
  }

  return settleSwap(adapter, request, quote, signature!, built.lastValidBlockHeight);
}

/** Confirmation + settlement. Also the entry point for crash recovery of a persisted signature. */
export async function settleSwap(adapter: SwapAdapter, request: SwapRequest, quote: SwapQuote, signature: string, lastValidBlockHeight: number): Promise<SwapOutcome> {
  const outcome = await adapter.confirm(signature, lastValidBlockHeight);
  if (outcome === "EXPIRED") return { status: "EXPIRED", quote, signature };
  if (outcome === "FAILED") return { status: "FAILED", quote, signature };
  if (outcome === "UNKNOWN") return { status: "AMBIGUOUS", quote, signature };
  const settlement = await adapter.reconcile(signature, request);
  if (!settlement) return { status: "AMBIGUOUS", quote, signature };
  return { status: "CONFIRMED", quote, settlement };
}
