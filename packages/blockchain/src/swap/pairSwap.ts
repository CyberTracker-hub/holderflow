import { validatePairSwapInstructions, type Violation } from "@holderflow/security";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, TransactionMessage, VersionedTransaction, type Connection, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { MAX_TRANSACTION_BYTES, PROGRAM_IDS } from "../constants";
import type { PumpState } from "../pump";
import type { ChainReader } from "../reader";
import { attachVaultSignature, type SigningIntent } from "../signer";
import { estimateFeeLamports, waitForConfirmation, type AdapterRuntime } from "./adapter";
import { buildQuoteCurveBuy } from "./quoteCurve";
import { buildQuotePoolBuy } from "./quotePool";

/** A purchase of a campaign's own coin, paid with the pair token its vault holds. */
export interface PairSwapRequest {
  vault: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  /** The pair token the coin's curve names. A quote for any other token is refused. */
  quoteMint: PublicKey;
  /** Pair-token base units to spend. Exactly this much, never more. */
  spend: bigint;
  slippageBps: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

export interface PairQuote {
  venue: string;
  quoteMint: PublicKey;
  quoteTokenProgram: PublicKey;
  spend: bigint;
  expectedOut: bigint;
  minOut: bigint;
  priceImpactBps: bigint | null;
  fetchedAtMs: number;
  /** Without a compute-unit limit; it is added after simulation. */
  instructions: TransactionInstruction[];
  venuePrograms: string[];
}

/** Where a paired coin is bought. One real venue exists: Pump.fun's bonding curve. */
export interface PairVenue {
  readonly name: string;
  supports(pump: PumpState): boolean;
  quote(request: PairSwapRequest): Promise<PairQuote>;
  /** The instruction rules this purchase must pass before it is simulated. The signer applies its own again. */
  validate(quote: PairQuote, request: PairSwapRequest): Violation[];
}

/** Pump.fun's bonding curve for a coin paired with something other than SOL, built with Pump's own SDK. */
export class PumpPairCurveVenue implements PairVenue {
  readonly name = "pump-bonding-curve-pair";
  constructor(private readonly connection: Connection, private readonly now: () => number = Date.now) {}

  supports(pump: PumpState): boolean {
    return pump.venue === "PUMP_BONDING_CURVE" && !pump.quoteIsSol && Boolean(pump.quoteMint);
  }

  async quote(request: PairSwapRequest): Promise<PairQuote> {
    const buy = await buildQuoteCurveBuy(this.connection, { mint: request.mint, vault: request.vault, tokenProgram: request.tokenProgram, spend: request.spend, slippageBps: request.slippageBps });
    return {
      venue: this.name,
      quoteMint: buy.quoteMint,
      quoteTokenProgram: buy.quoteTokenProgram,
      spend: request.spend,
      expectedOut: buy.expectedOut,
      minOut: buy.minOut,
      priceImpactBps: buy.priceImpactBps,
      fetchedAtMs: this.now(),
      instructions: buy.instructions,
      venuePrograms: [PROGRAM_IDS.PUMP],
    };
  }

  validate(quote: PairQuote, request: PairSwapRequest): Violation[] {
    return validatePairSwapInstructions(quote.instructions, {
      vault: request.vault,
      mint: request.mint,
      quoteMint: quote.quoteMint,
      direction: "BUY",
      venuePrograms: new Set(quote.venuePrograms),
      maxPriorityFeeMicroLamports: request.maxPriorityFeeMicroLamports,
      maxComputeUnits: request.maxComputeUnits,
    });
  }
}

/**
 * The coin's own PumpSwap pool, once a coin paired with something other than SOL has left the
 * bonding curve. The pool trades the coin against the same pair token, so the purchase is direct:
 * no router, no third token, built with Pump's own SDK.
 */
export class PumpPairPoolVenue implements PairVenue {
  readonly name = "pump-swap-pair";
  constructor(private readonly connection: Connection, private readonly now: () => number = Date.now) {}

  supports(pump: PumpState): boolean {
    return pump.venue === "PUMP_SWAP" && !pump.quoteIsSol && Boolean(pump.quoteMint) && Boolean(pump.pool);
  }

  async quote(request: PairSwapRequest): Promise<PairQuote> {
    const buy = await buildQuotePoolBuy(this.connection, { mint: request.mint, quoteMint: request.quoteMint, vault: request.vault, spend: request.spend, slippageBps: request.slippageBps });
    return {
      venue: this.name,
      quoteMint: buy.quoteMint,
      quoteTokenProgram: buy.quoteTokenProgram,
      spend: request.spend,
      expectedOut: buy.expectedOut,
      minOut: buy.minOut,
      priceImpactBps: buy.priceImpactBps,
      fetchedAtMs: this.now(),
      instructions: buy.instructions,
      venuePrograms: [PROGRAM_IDS.PUMP_AMM],
    };
  }

  validate(quote: PairQuote, request: PairSwapRequest): Violation[] {
    return validatePairSwapInstructions(quote.instructions, {
      vault: request.vault,
      mint: request.mint,
      quoteMint: quote.quoteMint,
      direction: "BUY",
      venuePrograms: new Set(quote.venuePrograms),
      maxPriorityFeeMicroLamports: request.maxPriorityFeeMicroLamports,
      maxComputeUnits: request.maxComputeUnits,
    });
  }
}

/** What a landed pair purchase did to the vault, read from the transaction itself. */
export interface PairSettlement {
  signature: string;
  slot: number;
  blockTime: number | null;
  quoteMint: string;
  /** Pair-token base units that left the vault's own pair-token account. */
  quoteSpent: bigint;
  tokensReceived: bigint;
  feeLamports: bigint;
  /** Every other lamport that left the vault: rent for token accounts the purchase opened. */
  rentLamports: bigint;
}

export type PairSwapOutcome =
  | { status: "REJECTED"; reason: string; quote: PairQuote | null }
  | { status: "CONFIRMED"; quote: PairQuote; settlement: PairSettlement }
  /** The transaction landed and failed on-chain; only the network fee was spent. */
  | { status: "FAILED"; quote: PairQuote; signature: string }
  /** The blockhash expired and the signature never appeared: nothing was spent. */
  | { status: "EXPIRED"; quote: PairQuote; signature: string }
  /** Outcome not yet known. Must be reconciled from `signature`; must not be sent again. */
  | { status: "AMBIGUOUS"; quote: PairQuote; signature: string };

export interface RunPairSwapInput {
  runtime: AdapterRuntime;
  venue: PairVenue;
  request: PairSwapRequest;
  policy: { maxPriceImpactBps: bigint; maxSlippageBps: bigint; maxQuoteAgeMs: number };
  keyId: string;
  campaignId: string;
  roundId: string;
  /** SOL this transaction may cost the vault in all: network fee and rent. The purchase itself costs no SOL. */
  maxLamportsOut: bigint;
  now: () => number;
  /** Called once the quote passed every check and the simulation, before signing. */
  onQuoted: (quote: PairQuote) => Promise<void>;
  /** Called with the signature after signing and BEFORE broadcast. Must persist it. */
  onSigned: (signature: string, lastValidBlockHeight: number) => Promise<void>;
}

const tokenAmount = (data: Buffer | undefined): bigint => (data && data.length >= 72 ? data.readBigUInt64LE(64) : 0n);
const reject = (reason: string, quote: PairQuote | null = null): PairSwapOutcome => ({ status: "REJECTED", reason, quote });

function checkPairQuote(quote: PairQuote, input: RunPairSwapInput): string[] {
  const { request, policy } = input;
  const problems: string[] = [];
  if (!quote.quoteMint.equals(request.quoteMint)) problems.push("the venue quotes a different pair token than the coin is paired with");
  if (quote.spend !== request.spend) problems.push("the quote is for a different amount than was asked for");
  if (quote.expectedOut <= 0n || quote.minOut <= 0n) problems.push("the quote delivers nothing");
  if (quote.minOut > quote.expectedOut) problems.push("the minimum is above the quote");
  // The on-chain minimum must not be further under the quote than the slippage allows.
  if (quote.minOut * 10_000n < quote.expectedOut * (10_000n - policy.maxSlippageBps)) problems.push("the enforced minimum is further under the quote than the slippage limit allows");
  if (quote.priceImpactBps === null) problems.push("the price impact is unknown");
  else if (quote.priceImpactBps > policy.maxPriceImpactBps) problems.push(`price impact ${quote.priceImpactBps} bps is over the limit ${policy.maxPriceImpactBps} bps`);
  if (input.now() - quote.fetchedAtMs > policy.maxQuoteAgeMs) problems.push("the quote is stale");
  return problems;
}

async function build(reader: ChainReader, quote: PairQuote, request: PairSwapRequest, computeUnitLimit: number) {
  const latest = await reader.getLatestBlockhash();
  const withoutLimit = quote.instructions.filter((ix) => !(ix.programId.equals(ComputeBudgetProgram.programId) && ix.data[0] === 2));
  const message = new TransactionMessage({
    payerKey: request.vault,
    recentBlockhash: latest.blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(computeUnitLimit, request.maxComputeUnits) }), ...withoutLimit],
  }).compileToV0Message();
  const transaction = new VersionedTransaction(message);
  if (transaction.serialize().length > MAX_TRANSACTION_BYTES) throw new Error("The purchase exceeds the Solana transaction size limit");
  return { transaction, lastValidBlockHeight: latest.lastValidBlockHeight };
}

/** Simulates and reads what the purchase would do to the vault: SOL out, pair token out, coins in. */
async function simulate(reader: ChainReader, transaction: VersionedTransaction, quote: PairQuote, request: PairSwapRequest) {
  const vaultAta = getAssociatedTokenAddressSync(request.mint, request.vault, true, request.tokenProgram);
  const quoteAta = getAssociatedTokenAddressSync(quote.quoteMint, request.vault, true, quote.quoteTokenProgram);
  const [lamportsBefore, ataBefore, quoteBefore] = await Promise.all([reader.getBalance(request.vault), reader.getAccount(vaultAta), reader.getAccount(quoteAta)]);
  const result = await reader.simulate(transaction, [request.vault, vaultAta, quoteAta]);
  if (result.err) throw new Error(`Simulation failed: ${JSON.stringify(result.err)}`);
  const lamportsAfter = result.accounts[0]?.lamports ?? 0n;
  const before = tokenAmount(quoteBefore?.data);
  const after = tokenAmount(result.accounts[2]?.data);
  return {
    lamportsOut: lamportsBefore > lamportsAfter ? lamportsBefore - lamportsAfter : 0n,
    tokensIn: tokenAmount(result.accounts[1]?.data) - tokenAmount(ataBefore?.data),
    quoteOut: before > after ? before - after : 0n,
    unitsConsumed: result.unitsConsumed ?? request.maxComputeUnits,
  };
}

/**
 * Buys a paired coin with the pair token the vault holds: quote, the venue's instruction rules,
 * simulation, the three limits (pair token out, coins in, SOL cost), isolated signing, broadcast,
 * confirmation, and settlement from the landed transaction. The same order as the SOL purchase.
 *
 * Nothing is ever sent twice: the signature is persisted before the broadcast, and an outcome
 * that is not known is returned as AMBIGUOUS to be reconciled from that signature.
 */
export async function runPairSwap(input: RunPairSwapInput): Promise<PairSwapOutcome> {
  const { runtime, venue, request } = input;
  const { reader } = runtime;
  if (request.spend <= 0n) return reject("nothing to spend");

  let quote: PairQuote;
  try {
    quote = await venue.quote(request);
  } catch (error) {
    return reject(`quote failed: ${(error as Error).message}`);
  }
  const problems = checkPairQuote(quote, input);
  if (problems.length) return reject(problems.join("; "), quote);
  const violations = venue.validate(quote, request);
  if (violations.length) return reject(`instructions rejected by policy: ${violations.map((v) => v.rule).join(", ")}`, quote);

  let built: Awaited<ReturnType<typeof build>>;
  try {
    // First at the maximum unit limit to measure, then with a tight limit.
    const probe = await build(reader, quote, request, request.maxComputeUnits);
    const measured = await simulate(reader, probe.transaction, quote, request);
    const limit = Math.min(request.maxComputeUnits, Math.ceil(measured.unitsConsumed * 1.2) + 5_000);
    built = await build(reader, quote, request, limit);
    const effect = await simulate(reader, built.transaction, quote, request);
    if (effect.quoteOut > request.spend) return reject(`simulated spend ${effect.quoteOut} of the pair token is over the ${request.spend} asked for`, quote);
    if (effect.tokensIn < quote.minOut) return reject(`simulated output ${effect.tokensIn} is below the minimum ${quote.minOut}`, quote);
    const cost = effect.lamportsOut + estimateFeeLamports(limit, request.maxPriorityFeeMicroLamports);
    if (cost > input.maxLamportsOut) return reject(`the purchase would cost the vault ${cost} lamports in fees and rent, over the ${input.maxLamportsOut} set aside`, quote);
  } catch (error) {
    return reject((error as Error).message, quote);
  }

  if (input.now() - quote.fetchedAtMs > input.policy.maxQuoteAgeMs) return reject("the quote went stale before signing", quote);
  await input.onQuoted(quote);

  const intent: SigningIntent = {
    kind: "QUOTE_SWAP",
    campaignId: input.campaignId,
    roundId: input.roundId,
    mint: request.mint.toBase58(),
    tokenProgram: request.tokenProgram.toBase58(),
    quoteMint: quote.quoteMint.toBase58(),
    quoteTokenProgram: quote.quoteTokenProgram.toBase58(),
    maxQuoteOut: request.spend.toString(),
    minTokensIn: quote.minOut.toString(),
    venuePrograms: quote.venuePrograms,
  };

  let signature: string | null = null;
  let persisted = false;
  try {
    const unsigned = Buffer.from(built.transaction.serialize()).toString("base64");
    signature = await runtime.signer.sign({ keyId: input.keyId, transaction: unsigned, intent });
    attachVaultSignature(built.transaction, request.vault, signature);
    // Persist the signature BEFORE broadcasting, so a crash after this line can be reconciled.
    await input.onSigned(signature, built.lastValidBlockHeight);
    persisted = true;
    await reader.send(built.transaction.serialize());
  } catch (error) {
    // Not signed: nothing can land.
    if (!signature) return reject(`signing failed: ${(error as Error).message}`, quote);
    // Signed but not persisted: it was never broadcast. Surface the error.
    if (!persisted) throw error;
    // Persisted and the broadcast call failed: it may or may not have gone out. Reconcile.
  }

  const outcome = await waitForConfirmation(runtime, signature, built.lastValidBlockHeight);
  if (outcome === "EXPIRED") return { status: "EXPIRED", quote, signature };
  if (outcome === "FAILED") return { status: "FAILED", quote, signature };
  if (outcome === "UNKNOWN") return { status: "AMBIGUOUS", quote, signature };
  const settlement = await reconcilePairSettlement(reader, signature, { vault: request.vault, mint: request.mint, tokenProgram: request.tokenProgram, quoteMint: quote.quoteMint, quoteTokenProgram: quote.quoteTokenProgram });
  if (!settlement) return { status: "AMBIGUOUS", quote, signature };
  return { status: "CONFIRMED", quote, settlement };
}

/**
 * What a landed pair purchase did to the vault, from the transaction's own balances. Also the
 * entry point for recovery of a persisted signature. Null when the transaction is not readable
 * yet or failed.
 */
export async function reconcilePairSettlement(
  reader: ChainReader,
  signature: string,
  keys: { vault: PublicKey; mint: PublicKey; tokenProgram: PublicKey; quoteMint: PublicKey; quoteTokenProgram: PublicKey },
): Promise<PairSettlement | null> {
  const tx = await reader.getTransaction(signature);
  if (!tx || tx.err) return null;
  const vault = keys.vault.toBase58();
  const coinAta = getAssociatedTokenAddressSync(keys.mint, keys.vault, true, keys.tokenProgram).toBase58();
  const quoteAta = getAssociatedTokenAddressSync(keys.quoteMint, keys.vault, true, keys.quoteTokenProgram).toBase58();
  const delta = (account: string) => (tx.postTokenBalances.find((b) => b.account === account)?.amount ?? 0n) - (tx.preTokenBalances.find((b) => b.account === account)?.amount ?? 0n);
  const index = tx.accountKeys.indexOf(vault);
  const lamportsOut = index === -1 ? 0n : (tx.preBalances[index] ?? 0n) - (tx.postBalances[index] ?? 0n);
  const other = lamportsOut - tx.feeLamports;
  const spent = -delta(quoteAta);
  return {
    signature,
    slot: tx.slot,
    blockTime: tx.blockTime,
    quoteMint: keys.quoteMint.toBase58(),
    quoteSpent: spent > 0n ? spent : 0n,
    tokensReceived: delta(coinAta),
    feeLamports: tx.feeLamports,
    rentLamports: other > 0n ? other : 0n,
  };
}
