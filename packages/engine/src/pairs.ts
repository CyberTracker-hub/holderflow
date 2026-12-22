import { describeQuoteMint, readSupportedQuotes, readTokenNames, type QuoteMintFacts, type QuoteRisk, type QuoteSource, type SupportedQuote } from "@holderflow/blockchain";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { EngineContext } from "./context";
import { MIN_CONVERSION_NET_LAMPORTS } from "./pairConversion";

/**
 * Which of Pump.fun's pairs a coin can be launched or registered with here.
 *
 * Pump.fun lists a couple of hundred pair tokens. A coin paired with one of them pays its
 * creator fees in that token, so the mechanism works for a pair only when three things hold:
 *
 *   1. Pump.fun lists it (read from chain).
 *   2. A vault can hold it and spend it without the issuer being able to stop that or take it.
 *   3. It can be exchanged for SOL: the central vault's 30% has to become SOL, and a paired
 *      coin's own vault has to pay its network fees in SOL.
 *
 * Every listed pair is checked against all three and gets a verdict with a reason. Nothing is
 * offered on an assumption: a pair that could not be checked is not offered.
 */

export type PairBlock =
  /** The listed address could not be read as a token. */
  | "NOT_A_TOKEN"
  /** The issuer can take tokens back, pause every transfer, or start every account frozen. */
  | "ISSUER_CONTROL"
  /** The token withholds a fee on transfers or runs an issuer's program on them. Not verified with this mechanism. */
  | "NOT_VERIFIED"
  /** This deployment has no exchange for pair tokens configured, or no vault to check a route with. */
  | "NO_EXCHANGE"
  /** No route from the token to SOL passed the checks. */
  | "NO_ROUTE_TO_SOL";

export interface PairEntry {
  mint: string;
  /** From the token's own metadata on chain. Falls back to a shortened address. */
  symbol: string;
  name: string;
  decimals: number | null;
  tokenProgram: string | null;
  source: QuoteSource;
  mintable: boolean;
  /** Powers the issuer keeps. On an available pair these are shown as warnings. */
  risks: QuoteRisk[];
  status: "AVAILABLE" | "BLOCKED";
  reason: PairBlock | null;
  /** For the operator: what exactly failed. Never shown to visitors. */
  detail: string | null;
  /** When a route to SOL last passed every check. Null for a pair that never has. */
  routeCheckedAt: string | null;
  /** Logo and market figures from an outside market-data service, for display only. Null when it had none or could not be asked. */
  market?: PairMarket | null;
}

/**
 * What a market-data service says about a token. Shown in the pair picker and used for nothing
 * else: no check and no amount depends on it. Whole US dollars.
 */
export interface PairMarket {
  marketCapUsd: number | null;
  /** Liquidity of the largest pool the service lists for the token. */
  liquidityUsd: number | null;
  imageUrl: string | null;
  /** When the service was asked. */
  at: string;
}

export interface PairMarketSource {
  readonly name: string;
  /** Figures for as many of `mints` as the service knows. A token it does not know is absent. */
  lookup(mints: string[]): Promise<Map<string, Omit<PairMarket, "at">>>;
}

/** DexScreener's public API: `GET {base}/tokens/v1/solana/{up to 30 addresses}` returns the pools of each token. No key. */
export class DexScreenerPairMarket implements PairMarketSource {
  readonly name = "DexScreener";
  constructor(private readonly options: { baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number } = {}) {}

  async lookup(mints: string[]): Promise<Map<string, Omit<PairMarket, "at">>> {
    const out = new Map<string, Omit<PairMarket, "at">>();
    const best = new Map<string, number>();
    const wanted = new Set(mints);
    const call = this.options.fetch ?? fetch;
    for (let i = 0; i < mints.length; i += 30) {
      const response = await call(`${this.options.baseUrl ?? "https://api.dexscreener.com"}/tokens/v1/solana/${mints.slice(i, i + 30).join(",")}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000) });
      if (!response.ok) throw new Error(`DexScreener answered ${response.status}`);
      const pools = (await response.json()) as unknown;
      if (!Array.isArray(pools)) throw new Error("DexScreener answered something other than a list of pools");
      for (const pool of pools as Array<{ baseToken?: { address?: unknown }; liquidity?: { usd?: unknown }; marketCap?: unknown; info?: { imageUrl?: unknown } }>) {
        const mint = pool?.baseToken?.address;
        if (typeof mint !== "string" || !wanted.has(mint)) continue;
        const liquidity = wholeDollars(pool.liquidity?.usd);
        // A token has many pools: the one with the most liquidity speaks for it.
        if (out.has(mint) && (liquidity ?? -1) <= (best.get(mint) ?? -1)) continue;
        best.set(mint, liquidity ?? -1);
        out.set(mint, { marketCapUsd: wholeDollars(pool.marketCap), liquidityUsd: liquidity, imageUrl: dexScreenerImage(pool.info?.imageUrl) });
      }
    }
    return out;
  }
}

const wholeDollars = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1e15 ? Math.round(value) : null);

/** A logo is taken only from DexScreener's own image hosts, over https. Anything else is dropped, not shown. */
function dexScreenerImage(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 400) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "cdn.dexscreener.com" || url.hostname === "dd.dexscreener.com") ? url.toString() : null;
  } catch {
    return null;
  }
}

export interface PairCatalogue {
  builtAt: string;
  pairs: PairEntry[];
}

/** A catalogue older than this is not used: the site then offers SOL only until a fresh one exists. */
export const PAIR_CATALOGUE_MAX_AGE_MS = 24 * 3_600_000;
/** Powers that keep a pair off the list whatever else is true of it. */
const ISSUER_CONTROL: readonly QuoteRisk[] = ["PERMANENT_DELEGATE", "PAUSABLE", "FROZEN_BY_DEFAULT"];

const short = (mint: string): string => `${mint.slice(0, 4)}…${mint.slice(-4)}`;
const errorText = (error: unknown): string => String((error as Error)?.message ?? error).slice(0, 200);

/** What the token's own mint account rules out, before any route is looked for. */
export function policyBlock(facts: QuoteMintFacts | null): { reason: PairBlock; detail: string } | null {
  if (!facts) return { reason: "NOT_A_TOKEN", detail: "the listed address is not a token mint" };
  const control = facts.risks.filter((risk) => ISSUER_CONTROL.includes(risk));
  if (control.length > 0) return { reason: "ISSUER_CONTROL", detail: control.join(", ") };
  if (facts.risks.includes("TRANSFER_FEE")) return { reason: "NOT_VERIFIED", detail: "TRANSFER_FEE" };
  if (facts.hookProgram) return { reason: "NOT_VERIFIED", detail: `transfer program ${facts.hookProgram}` };
  return null;
}

type Probe = { vault: PublicKey; mint: PublicKey; tokenProgram: PublicKey } | null;

/** The central vault: the account the route to SOL is checked for, because it is the one that exchanges every pair. */
async function probeAccount(ctx: Pick<EngineContext, "db" | "central">): Promise<Probe> {
  const mainMint = ctx.central?.mainMint ?? null;
  if (!mainMint) return null;
  const main = await ctx.db.campaign.findFirst({ where: { mint: mainMint, state: { not: "CLOSED" } }, include: { vault: true, token: true } });
  if (!main?.vault) return null;
  return { vault: new PublicKey(main.vault.address), mint: new PublicKey(mainMint), tokenProgram: new PublicKey(main.token.tokenProgram) };
}

/**
 * Reads Pump.fun's pair list and checks every pair. Route checks are made one at a time with a
 * pause between them, so that a list of a couple of hundred pairs stays inside an exchange API's
 * rate limit. Reads only: nothing is signed or sent.
 */
export async function buildPairCatalogue(ctx: EngineContext, options: PairCheckOptions = {}): Promise<PairCatalogue> {
  return checkPairs(ctx, await readSupportedQuotes(ctx.reader), options);
}

export interface PairCheckOptions {
  /** Wait this long between two route questions. */
  pauseMs?: number;
  /**
   * The list before this one. When the exchange cannot be asked at all (it is down, or refuses
   * for a moment), a pair whose route passed every check within the last day stays offered, so
   * that an outage of a few minutes does not take every pair off the site. A route that is
   * answered and fails is never carried over.
   */
  previous?: PairCatalogue | null;
}

/** The checks themselves, for a given list of pairs. */
export async function checkPairs(ctx: EngineContext, listed: SupportedQuote[], options: PairCheckOptions = {}): Promise<PairCatalogue> {
  const keys = listed.map((entry) => new PublicKey(entry.mint));
  const accounts: Array<Awaited<ReturnType<typeof ctx.reader.getAccount>>> = [];
  for (let i = 0; i < keys.length; i += 100) accounts.push(...(await ctx.reader.getMultipleAccounts(keys.slice(i, i + 100))));
  const names = await readTokenNames(ctx.reader, listed.map((entry, index) => ({ mint: entry.mint, account: accounts[index] ?? null })));

  const converter = ctx.pairConverter;
  const probe = converter ? await probeAccount(ctx) : null;
  const pause = ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pairs: PairEntry[] = [];
  const now = ctx.now();
  let asked = 0;

  for (const [index, entry] of listed.entries()) {
    const account = accounts[index] ?? null;
    const facts = describeQuoteMint(entry.mint, account);
    const name = names.get(entry.mint);
    const base = {
      mint: entry.mint,
      symbol: name?.symbol || short(entry.mint),
      name: name?.name || name?.symbol || short(entry.mint),
      decimals: facts?.decimals ?? null,
      tokenProgram: facts?.tokenProgram ?? null,
      source: entry.source,
      mintable: facts?.mintable ?? false,
      risks: facts?.risks ?? [],
    };
    const blocked = (reason: PairBlock, detail: string): void => void pairs.push({ ...base, status: "BLOCKED", reason, detail, routeCheckedAt: null });

    const policy = policyBlock(facts);
    if (policy) {
      blocked(policy.reason, policy.detail);
      continue;
    }
    if (!converter) {
      blocked("NO_EXCHANGE", "no exchange for pair tokens is configured");
      continue;
    }
    if (!probe) {
      blocked("NO_EXCHANGE", "there is no central vault to check a route with");
      continue;
    }
    // About a thousandth of the reserves Pump.fun starts a curve with: the size of a real fee payout.
    const spend = entry.initialVirtualQuoteReserves / 1000n > 0n ? entry.initialVirtualQuoteReserves / 1000n : 1n;
    const request = {
      ...probe,
      quoteMint: new PublicKey(entry.mint),
      quoteTokenProgram: facts!.tokenProgram === TOKEN_2022_PROGRAM_ID.toBase58() ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID,
      spend,
      slippageBps: ctx.limits.maxSlippageBps,
      maxPriorityFeeMicroLamports: ctx.limits.maxPriorityFeeMicroLamports,
      maxComputeUnits: ctx.limits.maxComputeUnits,
    };
    if (asked > 0 && (options.pauseMs ?? 0) > 0) await pause(options.pauseMs!);
    asked += 1;
    try {
      const quote = await converter.quote(request);
      const violations = converter.validate(quote, request);
      if (violations.length > 0) blocked("NO_ROUTE_TO_SOL", `the route breaks the exchange rules: ${violations.map((v) => v.rule).join(", ")}`.slice(0, 200));
      else if (quote.expectedLamports < MIN_CONVERSION_NET_LAMPORTS) blocked("NO_ROUTE_TO_SOL", `the route pays ${quote.expectedLamports} lamports for ${spend} base units`);
      else if (quote.priceImpactBps !== null && quote.priceImpactBps > ctx.limits.maxPriceImpactBps) blocked("NO_ROUTE_TO_SOL", `price impact ${quote.priceImpactBps} bps on ${spend} base units`);
      else pairs.push({ ...base, status: "AVAILABLE", reason: null, detail: `${quote.route}: ${spend} base units -> ${quote.expectedLamports} lamports`, routeCheckedAt: now.toISOString() });
    } catch (error) {
      const before = options.previous?.pairs.find((pair) => pair.mint === entry.mint);
      const lastPassed = before?.status === "AVAILABLE" && before.routeCheckedAt ? Date.parse(before.routeCheckedAt) : Number.NaN;
      if (now.getTime() - lastPassed <= PAIR_CATALOGUE_MAX_AGE_MS) pairs.push({ ...base, status: "AVAILABLE", reason: null, detail: `kept from the check at ${before!.routeCheckedAt}; now: ${errorText(error)}`.slice(0, 300), routeCheckedAt: before!.routeCheckedAt });
      else blocked("NO_ROUTE_TO_SOL", errorText(error));
    }
  }
  // Logos and market figures for the approved pairs, for the pair picker. A service that cannot
  // be asked changes no verdict: the figures of the list before this one are kept, or left out.
  const approved = pairs.filter((pair) => pair.status === "AVAILABLE");
  if (ctx.pairMarket && approved.length > 0) {
    const found = await ctx.pairMarket.lookup(approved.map((pair) => pair.mint)).catch((error: unknown) => {
      ctx.logger.warn({ error: errorText(error), source: ctx.pairMarket!.name }, "pair market data could not be read");
      return null;
    });
    for (const pair of approved) {
      const fresh = found?.get(pair.mint);
      pair.market = fresh ? { ...fresh, at: now.toISOString() } : (options.previous?.pairs.find((before) => before.mint === pair.mint)?.market ?? null);
    }
  }
  return { builtAt: now.toISOString(), pairs };
}

/** Where the list is kept between builds, so that every process reads the same one. */
export interface PairCatalogueStore {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
}

export interface PairRefreshSummary {
  total: number;
  available: string[];
  blocked: Partial<Record<PairBlock, number>>;
}

/** Builds a fresh list and stores it. A build that fails leaves the stored list as it was. Does nothing while pairing is off. */
export async function refreshPairCatalogue(ctx: EngineContext, store: PairCatalogueStore, options: { pauseMs?: number } = {}): Promise<PairRefreshSummary | null> {
  if (!ctx.pairingEnabled) return null;
  const previous = parsePairCatalogue(await store.read(), ctx.now());
  const catalogue = await buildPairCatalogue(ctx, { ...options, previous });
  await store.write(JSON.stringify(catalogue));
  const blocked: Partial<Record<PairBlock, number>> = {};
  for (const pair of catalogue.pairs) if (pair.reason) blocked[pair.reason] = (blocked[pair.reason] ?? 0) + 1;
  return { total: catalogue.pairs.length, available: catalogue.pairs.filter((pair) => pair.status === "AVAILABLE").map((pair) => pair.symbol), blocked };
}

/** Reads a stored catalogue. Anything unreadable or too old counts as no catalogue. */
export function parsePairCatalogue(raw: string | null, now: Date): PairCatalogue | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PairCatalogue;
    const builtAt = Date.parse(parsed.builtAt);
    if (!Array.isArray(parsed.pairs) || !Number.isFinite(builtAt)) return null;
    if (now.getTime() - builtAt > PAIR_CATALOGUE_MAX_AGE_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export type PairVerdict = { allowed: true; pair: PairEntry } | { allowed: false; message: string };

const BLOCK_TEXT: Record<PairBlock, string> = {
  NOT_A_TOKEN: "it could not be read as a token",
  ISSUER_CONTROL: "its issuer can take tokens back, pause transfers or freeze accounts, also while they sit in a vault",
  NOT_VERIFIED: "it withholds a fee on transfers or runs an issuer's program on them, which has not been verified with this mechanism",
  NO_EXCHANGE: "pair tokens cannot be exchanged for SOL on this deployment yet",
  NO_ROUTE_TO_SOL: "no route to exchange it for SOL passed the checks",
};

export const PAIR_TEST_PHASE_MESSAGE = "Coins paired with something other than SOL are being tested and are not open yet. Only SOL-paired coins can be launched or registered for now.";

/** Whether this wallet may launch or register a paired coin: everyone, unless a test phase limits it to named wallets. */
export function mayUsePairs(ctx: Pick<EngineContext, "pairingEnabled" | "pairCreators">, wallet: string | null): boolean {
  if (!ctx.pairingEnabled) return false;
  return !ctx.pairCreators || (wallet !== null && ctx.pairCreators.has(wallet));
}

/** Whether a coin paired with `mint` can be launched or registered here, in words when it cannot. */
export async function pairVerdict(ctx: Pick<EngineContext, "pairingEnabled" | "pairCatalogue">, mint: string): Promise<PairVerdict> {
  if (!ctx.pairingEnabled) return { allowed: false, message: "Only SOL-paired Pump.fun coins are supported." };
  const catalogue = (await ctx.pairCatalogue?.()) ?? null;
  if (!catalogue) return { allowed: false, message: "The pairs have not been checked yet. Until they are, only SOL-paired coins are supported." };
  const pair = catalogue.pairs.find((entry) => entry.mint === mint);
  if (!pair) return { allowed: false, message: "This pair is not on the checked list of Pump.fun pairs." };
  if (pair.status !== "AVAILABLE") return { allowed: false, message: `The pair token ${pair.symbol} is not supported here: ${BLOCK_TEXT[pair.reason ?? "NO_ROUTE_TO_SOL"]}.` };
  return { allowed: true, pair };
}
