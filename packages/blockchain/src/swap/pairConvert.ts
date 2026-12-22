import { ratioStringToBps } from "@holderflow/core";
import { validatePairSwapInstructions, type Violation } from "@holderflow/security";
import { NATIVE_MINT, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { MAX_TRANSACTION_BYTES, PROGRAM_IDS, SIGNATURE_FEE_LAMPORTS } from "../constants";
import type { ChainReader } from "../reader";
import { attachVaultSignature, type SigningIntent } from "../signer";
import { estimateFeeLamports, waitForConfirmation, type AdapterRuntime } from "./adapter";
import { JupiterError, toInstruction, type JupiterBuildResponse, type JupiterConfig } from "./jupiter";

/**
 * An exchange of a pair token a vault holds for SOL, which stays in the vault. It exists for
 * two things only: the central vault turning the pair tokens it is paid into the SOL its own
 * mechanism runs on, and a paired coin's vault keeping enough SOL to pay network fees. It is
 * never a way to sell the campaign's own coin: the signer refuses any transaction that moves it.
 */
export interface PairConvertRequest {
  vault: PublicKey;
  /** The campaign's own coin. It must not move. */
  mint: PublicKey;
  tokenProgram: PublicKey;
  quoteMint: PublicKey;
  quoteTokenProgram: PublicKey;
  /** Pair-token base units to exchange. Exactly this much, never more. */
  spend: bigint;
  slippageBps: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

export interface ConvertQuote {
  converter: string;
  quoteMint: PublicKey;
  spend: bigint;
  /** Lamports the exchange pays out at the quoted price, and the least it may pay out. */
  expectedLamports: bigint;
  minLamports: bigint;
  priceImpactBps: bigint | null;
  fetchedAtMs: number;
  /** Without a compute-unit limit; it is added after simulation. */
  instructions: TransactionInstruction[];
  lookupTables: PublicKey[];
  venuePrograms: string[];
  route: string;
}

export interface PairConverter {
  readonly name: string;
  quote(request: PairConvertRequest): Promise<ConvertQuote>;
  /** The instruction rules the exchange must pass before it is simulated. The signer applies its own again. */
  validate(quote: ConvertQuote, request: PairConvertRequest): Violation[];
}

/** Account limits tried in turn: none of our own first (Jupiter's default, 64), then tighter. */
export const ROUTE_ACCOUNT_LIMITS: ReadonlyArray<number | null> = [null, 40, 28, 20];
const ROUTE_RETRY_PAUSE_MS = 350;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Jupiter Swap API v2, `GET {base}/build`, with the pair token as input and SOL as output.
 * Jupiter returns raw instructions, so the transaction is built, checked and simulated here
 * and never signed as a third party serialized it. Requires an `x-api-key`.
 */
export class JupiterPairConverter implements PairConverter {
  readonly name = "jupiter-v2-to-sol";
  constructor(private readonly config: JupiterConfig) {}

  /**
   * Asks for a route, and asks again for a simpler one when the first goes through a third token.
   *
   * Jupiter's router is free to exchange through other tokens on the way, and such a route makes
   * the vault open a token account for each of them, which the exchange rules refuse. `/build`
   * has no "direct route only" switch (checked against its parameter list, 2026-12-22); what it
   * has is `maxAccounts`, and a route with fewer accounts has fewer steps. So the question is
   * repeated with a lower limit until the route needs no such account or the limits run out.
   * The last answer is returned either way: the rules judge it, here and again in the signer.
   */
  async quote(request: PairConvertRequest): Promise<ConvertQuote> {
    let answer: ConvertQuote | null = null;
    for (const limit of ROUTE_ACCOUNT_LIMITS) {
      if (answer) await (this.config.pause ?? pause)(ROUTE_RETRY_PAUSE_MS);
      let next: ConvertQuote;
      try {
        next = await this.ask(request, limit);
      } catch (error) {
        // No route inside a tighter limit leaves the earlier answer standing. A failure on the first question is the caller's to see.
        if (!answer) throw error;
        break;
      }
      answer = next;
      if (!this.validate(answer, request).some((violation) => violation.rule === "ATA_MINT")) break;
    }
    return answer!;
  }

  /** One question to Jupiter. `maxAccounts` left out asks without a limit of our own (Jupiter's default is 64). */
  private async ask(request: PairConvertRequest, maxAccounts: number | null): Promise<ConvertQuote> {
    const url = new URL(`${this.config.baseUrl.replace(/\/$/, "")}/build`);
    url.searchParams.set("inputMint", request.quoteMint.toBase58());
    url.searchParams.set("outputMint", NATIVE_MINT.toBase58());
    url.searchParams.set("amount", request.spend.toString());
    url.searchParams.set("taker", request.vault.toBase58());
    url.searchParams.set("slippageBps", request.slippageBps.toString());
    url.searchParams.set("wrapAndUnwrapSol", "true");
    if (maxAccounts !== null) url.searchParams.set("maxAccounts", maxAccounts.toString());

    const response = await (this.config.fetchImpl ?? fetch)(url, { headers: { "x-api-key": this.config.apiKey, accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    const fetchedAtMs = (this.config.now ?? Date.now)();
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      throw new JupiterError(body.error ?? `Jupiter responded ${response.status}`, response.status);
    }
    const body = (await response.json()) as JupiterBuildResponse;
    if (body.inputMint !== request.quoteMint.toBase58() || body.outputMint !== NATIVE_MINT.toBase58()) throw new JupiterError("Jupiter returned a route for different mints than requested");
    if (body.swapMode !== "ExactIn") throw new JupiterError(`Unexpected swap mode ${body.swapMode}`);
    if (body.inAmount !== request.spend.toString()) throw new JupiterError("Jupiter quoted a different amount than was asked for");
    if (body.tipInstruction) throw new JupiterError("Unexpected tip instruction in a route that requested none");
    if (body.otherInstructions.length > 0) throw new JupiterError("Route contains instructions that are not recognised");

    return {
      converter: this.name,
      quoteMint: request.quoteMint,
      spend: BigInt(body.inAmount),
      expectedLamports: BigInt(body.outAmount),
      minLamports: BigInt(body.otherAmountThreshold),
      priceImpactBps: ratioStringToBps(body.priceImpactPct),
      fetchedAtMs,
      instructions: [...body.computeBudgetInstructions, ...body.setupInstructions, body.swapInstruction, ...(body.cleanupInstruction ? [body.cleanupInstruction] : [])].map(toInstruction),
      // Only the table ADDRESSES are taken from the response; their contents are read from chain.
      lookupTables: Object.keys(body.addressesByLookupTableAddress ?? {}).map((a) => new PublicKey(a)),
      venuePrograms: [PROGRAM_IDS.JUPITER_V6],
      route: body.routePlan.map((r) => r.swapInfo.label).join(" → ").slice(0, 200),
    };
  }

  validate(quote: ConvertQuote, request: PairConvertRequest): Violation[] {
    return validatePairSwapInstructions(quote.instructions, {
      vault: request.vault,
      mint: request.mint,
      quoteMint: request.quoteMint,
      direction: "CONVERT",
      venuePrograms: new Set(quote.venuePrograms),
      maxPriorityFeeMicroLamports: request.maxPriorityFeeMicroLamports,
      maxComputeUnits: request.maxComputeUnits,
    });
  }
}

/** What a landed exchange did to the vault, read from the transaction itself. */
export interface ConvertSettlement {
  signature: string;
  slot: number;
  blockTime: number | null;
  /** Each pair token that left the vault's own token accounts, by mint. Normally one. */
  spent: Array<{ mint: string; amount: bigint }>;
  /** Lamports the exchange paid into the vault, before the network fee the vault paid. Never negative. */
  proceedsLamports: bigint;
  feeLamports: bigint;
  /** Lamports the transaction cost the vault beyond the fee, when it paid out less than that. Normally zero. */
  shortfallLamports: bigint;
  /** Change in the vault's balance of its own coin. Must be zero; reported so the caller can refuse to book anything else. */
  coinDelta: bigint;
}

export type PairConvertOutcome =
  | { status: "REJECTED"; reason: string; quote: ConvertQuote | null }
  | { status: "CONFIRMED"; quote: ConvertQuote; settlement: ConvertSettlement }
  | { status: "FAILED"; quote: ConvertQuote; signature: string }
  | { status: "EXPIRED"; quote: ConvertQuote; signature: string }
  /** Outcome not yet known. Must be reconciled from `signature`; must not be sent again. */
  | { status: "AMBIGUOUS"; quote: ConvertQuote; signature: string };

export interface RunPairConvertInput {
  runtime: AdapterRuntime;
  converter: PairConverter;
  request: PairConvertRequest;
  policy: { maxPriceImpactBps: bigint; maxSlippageBps: bigint; maxQuoteAgeMs: number };
  /** The exchange is not made unless the vault ends up at least this many lamports richer, fees paid. */
  minNetLamports: bigint;
  keyId: string;
  campaignId: string;
  now: () => number;
  /** Called with the signature after signing and BEFORE broadcast. Must persist it. */
  onSigned: (signature: string, lastValidBlockHeight: number) => Promise<void>;
}

const tokenAmount = (data: Buffer | undefined): bigint => (data && data.length >= 72 ? data.readBigUInt64LE(64) : 0n);
const reject = (reason: string, quote: ConvertQuote | null = null): PairConvertOutcome => ({ status: "REJECTED", reason, quote });

/** What the quote must satisfy before anything is built from it. */
export function checkConvertQuote(quote: ConvertQuote, request: PairConvertRequest, policy: RunPairConvertInput["policy"], nowMs: number): string[] {
  const problems: string[] = [];
  if (!quote.quoteMint.equals(request.quoteMint)) problems.push("the quote is for a different pair token");
  if (quote.spend !== request.spend) problems.push("the quote is for a different amount than was asked for");
  if (quote.expectedLamports <= 0n || quote.minLamports <= 0n) problems.push("the quote pays out nothing");
  if (quote.minLamports > quote.expectedLamports) problems.push("the minimum is above the quote");
  if (quote.minLamports * 10_000n < quote.expectedLamports * (10_000n - policy.maxSlippageBps)) problems.push("the enforced minimum is further under the quote than the slippage limit allows");
  if (quote.priceImpactBps === null) problems.push("the price impact is unknown");
  else if (quote.priceImpactBps > policy.maxPriceImpactBps) problems.push(`price impact ${quote.priceImpactBps} bps is over the limit ${policy.maxPriceImpactBps} bps`);
  if (nowMs - quote.fetchedAtMs > policy.maxQuoteAgeMs) problems.push("the quote is stale");
  return problems;
}

async function build(reader: ChainReader, quote: ConvertQuote, request: PairConvertRequest, computeUnitLimit: number) {
  const [tables, latest] = await Promise.all([reader.getAddressLookupTables(quote.lookupTables), reader.getLatestBlockhash()]);
  const withoutLimit = quote.instructions.filter((ix) => !(ix.programId.equals(ComputeBudgetProgram.programId) && ix.data[0] === 2));
  const message = new TransactionMessage({
    payerKey: request.vault,
    recentBlockhash: latest.blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(computeUnitLimit, request.maxComputeUnits) }), ...withoutLimit],
  }).compileToV0Message(tables);
  const transaction = new VersionedTransaction(message);
  if (transaction.serialize().length > MAX_TRANSACTION_BYTES) throw new Error("The exchange exceeds the Solana transaction size limit");
  return { transaction, lastValidBlockHeight: latest.lastValidBlockHeight };
}

async function simulate(reader: ChainReader, transaction: VersionedTransaction, request: PairConvertRequest) {
  const coinAta = getAssociatedTokenAddressSync(request.mint, request.vault, true, request.tokenProgram);
  const quoteAta = getAssociatedTokenAddressSync(request.quoteMint, request.vault, true, request.quoteTokenProgram);
  const [lamportsBefore, coinBefore, quoteBefore] = await Promise.all([reader.getBalance(request.vault), reader.getAccount(coinAta), reader.getAccount(quoteAta)]);
  const result = await reader.simulate(transaction, [request.vault, coinAta, quoteAta]);
  if (result.err) throw new Error(`Simulation failed: ${JSON.stringify(result.err)}`);
  const before = tokenAmount(quoteBefore?.data);
  const after = tokenAmount(result.accounts[2]?.data);
  return {
    // What the vault's balance changed by in the simulation. The signer measures the same thing.
    lamportsDelta: (result.accounts[0]?.lamports ?? 0n) - lamportsBefore,
    coinDelta: tokenAmount(result.accounts[1]?.data) - tokenAmount(coinBefore?.data),
    quoteOut: before > after ? before - after : 0n,
    unitsConsumed: result.unitsConsumed ?? request.maxComputeUnits,
  };
}

/**
 * Exchanges a pair token the vault holds for SOL: quote, instruction rules, simulation, the
 * limits (no more of the pair token out than asked, the vault's own coin untouched, at least
 * `minNetLamports` gained), isolated signing, broadcast, confirmation, and settlement from
 * the landed transaction. Nothing is sent twice: the signature is persisted before the
 * broadcast, and an unknown outcome is returned as AMBIGUOUS to be reconciled from it.
 */
export async function runPairConvert(input: RunPairConvertInput): Promise<PairConvertOutcome> {
  const { runtime, converter, request } = input;
  const { reader } = runtime;
  if (request.spend <= 0n) return reject("nothing to exchange");
  if (request.quoteMint.equals(request.mint)) return reject("a vault's own coin is never exchanged");

  let quote: ConvertQuote;
  try {
    quote = await converter.quote(request);
  } catch (error) {
    return reject(`quote failed: ${(error as Error).message}`);
  }
  const problems = checkConvertQuote(quote, request, input.policy, input.now());
  if (problems.length) return reject(problems.join("; "), quote);
  const violations = converter.validate(quote, request);
  if (violations.length) return reject(`instructions rejected by policy: ${violations.map((v) => v.rule).join(", ")}`, quote);

  let built: Awaited<ReturnType<typeof build>>;
  let floor: bigint;
  try {
    // First at the maximum unit limit to measure, then with a tight limit.
    const probe = await build(reader, quote, request, request.maxComputeUnits);
    const measured = await simulate(reader, probe.transaction, request);
    const limit = Math.min(request.maxComputeUnits, Math.ceil(measured.unitsConsumed * 1.2) + 5_000);
    built = await build(reader, quote, request, limit);
    const effect = await simulate(reader, built.transaction, request);
    if (effect.quoteOut > request.spend) return reject(`simulated exchange takes ${effect.quoteOut} of the pair token, over the ${request.spend} asked for`, quote);
    if (effect.coinDelta !== 0n) return reject("the exchange would move the vault's own coin", quote);
    // The floor handed to the signer: what the exchange must pay out, less what the vault pays to send it.
    // The signer subtracts one signature fee from the simulated change itself, so the same is done here.
    floor = quote.minLamports - estimateFeeLamports(limit, request.maxPriorityFeeMicroLamports);
    if (floor < input.minNetLamports) return reject(`the exchange would leave the vault at most ${floor > 0n ? floor : 0n} lamports richer, under the ${input.minNetLamports} that makes it worth sending`, quote);
    if (effect.lamportsDelta - SIGNATURE_FEE_LAMPORTS < floor) return reject(`simulated gain ${effect.lamportsDelta} lamports is below the minimum ${floor}`, quote);
  } catch (error) {
    return reject((error as Error).message, quote);
  }

  if (input.now() - quote.fetchedAtMs > input.policy.maxQuoteAgeMs) return reject("the quote went stale before signing", quote);

  const intent: SigningIntent = {
    kind: "QUOTE_CONVERT",
    campaignId: input.campaignId,
    mint: request.mint.toBase58(),
    tokenProgram: request.tokenProgram.toBase58(),
    quoteMint: request.quoteMint.toBase58(),
    quoteTokenProgram: request.quoteTokenProgram.toBase58(),
    maxQuoteOut: request.spend.toString(),
    minLamportsIn: floor.toString(),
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
    if (!signature) return reject(`signing failed: ${(error as Error).message}`, quote);
    if (!persisted) throw error;
    // Persisted and the broadcast call failed: it may or may not have gone out. Reconcile.
  }

  const outcome = await waitForConfirmation(runtime, signature, built.lastValidBlockHeight);
  if (outcome === "EXPIRED") return { status: "EXPIRED", quote, signature };
  if (outcome === "FAILED") return { status: "FAILED", quote, signature };
  if (outcome === "UNKNOWN") return { status: "AMBIGUOUS", quote, signature };
  const settlement = await reconcileConvertSettlement(reader, signature, { vault: request.vault, mint: request.mint, tokenProgram: request.tokenProgram });
  if (!settlement) return { status: "AMBIGUOUS", quote, signature };
  return { status: "CONFIRMED", quote, settlement };
}

/**
 * What a landed exchange did to the vault, from the transaction's own balances: which pair
 * tokens left the vault's token accounts, and what the vault's SOL changed by. Also the entry
 * point for recovery of a persisted signature, which is why it needs no quote. Null when the
 * transaction is not readable yet or failed.
 */
export async function reconcileConvertSettlement(reader: ChainReader, signature: string, keys: { vault: PublicKey; mint: PublicKey; tokenProgram: PublicKey }): Promise<ConvertSettlement | null> {
  const tx = await reader.getTransaction(signature);
  if (!tx || tx.err) return null;
  const vault = keys.vault.toBase58();
  const coin = keys.mint.toBase58();
  const wsol = NATIVE_MINT.toBase58();
  const change = new Map<string, bigint>();
  for (const post of tx.postTokenBalances) {
    if (post.owner !== vault) continue;
    const before = tx.preTokenBalances.find((pre) => pre.account === post.account)?.amount ?? 0n;
    change.set(post.mint, (change.get(post.mint) ?? 0n) + post.amount - before);
  }
  // An account the exchange emptied and closed is absent from the post balances.
  for (const pre of tx.preTokenBalances) {
    if (pre.owner !== vault || tx.postTokenBalances.some((post) => post.account === pre.account)) continue;
    change.set(pre.mint, (change.get(pre.mint) ?? 0n) - pre.amount);
  }
  const index = tx.accountKeys.indexOf(vault);
  const delta = index === -1 ? 0n : (tx.postBalances[index] ?? 0n) - (tx.preBalances[index] ?? 0n);
  const gross = delta + tx.feeLamports;
  return {
    signature,
    slot: tx.slot,
    blockTime: tx.blockTime,
    spent: [...change.entries()].filter(([mint, amount]) => mint !== coin && mint !== wsol && amount < 0n).map(([mint, amount]) => ({ mint, amount: -amount })),
    proceedsLamports: gross > 0n ? gross : 0n,
    feeLamports: tx.feeLamports,
    shortfallLamports: gross < 0n ? -gross : 0n,
    coinDelta: change.get(coin) ?? 0n,
  };
}
