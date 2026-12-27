import {
  BUYBACK_DEFAULTS,
  CLAIM_ERROR_TEXT,
  EXPLORER_KINDS,
  REGIME_DEFAULTS,
  RewardBook,
  classifyConnect,
  depthLadder,
  executionAnalytics,
  healthScore,
  priceE12,
  projectBuy,
  projectLedger,
  projectSell,
  searchExplorer,
  simulateMarket,
  twapE12,
  type ConnectEvidence,
  type ConnectResult,
  type DamConfig,
  type DamEvent,
  type ImpactObservation,
  type PoolReserves,
} from "@holderflow/dam";
import { INTERVALS, SIM_AMM_PROGRAM, SIM_TOKEN_PROGRAM, migrationOf, priceAtE12, runToQuiet, simAddress, simHolders, simTrades, toCandles, type Interval, type LockBehaviour, type MarketSeed, type SimTrade, type World } from "@holderflow/dam/sim";
import { ALGORITHM, ENFORCEMENT, NonceBook, STANDARD, attest, canonical, compareWithSetup, testKey, verify, type Attestation, type LaunchTerms } from "@holderflow/shield";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { DamApi } from "./dam";

/**
 * DAM V2: Explorer, Terminal, Intelligence, Shield, Rewards and Connect.
 *
 * The Explorer and the market simulator read nothing but the dams' own books and work the same
 * on a real deployment and in the demo. Everything that needs market data, a wallet, a reward
 * pot or a Shield key exists in the demo only, as simulation, and on a real deployment answers
 * with `available: false` and the concrete reason. No route here signs or sends anything.
 */

const SOL = 1_000_000_000n;
const QUOTE_TTL_MS = 20_000;
const DEMO_WALLET = simAddress("demo-wallet");
const DEMO_WALLET_START = 100n * SOL;
const SIM_LAUNCH_PROGRAM = simAddress("program:dam-launch");
const RULE_VERSION = "dam-rules-test-1";

interface DemoQuote {
  id: string;
  mint: string;
  side: "BUY" | "SELL";
  input: bigint;
  expectedOut: bigint;
  minOut: bigint;
  impactPpm: number;
  tradeFee: bigint;
  networkFee: bigint;
  slippageBps: number;
  priceBeforeE12: bigint;
  venue: "CURVE" | "POOL";
  fetchedAtMs: number;
  expiresAtMs: number;
  result: Record<string, unknown> | null;
}

/** What the demo keeps for V2 between requests. In memory only: a restart or a reset starts it over. */
export class DemoV2State {
  walletSol = DEMO_WALLET_START;
  readonly holdings = new Map<string, bigint>();
  readonly trades = new Map<string, SimTrade[]>();
  readonly quotes = new Map<string, DemoQuote>();
  readonly rewards = new Map<string, RewardBook>();
  readonly attestations = new Map<string, Attestation>();
  readonly nonces = new NonceBook();
  /** A test key: anyone can derive it from this text, which is why every result made with it says "Test key". */
  readonly shield = testKey("local-demo", "2026-01-01T00:00:00.000Z");
  private queue: Promise<unknown> = Promise.resolve();

  serial<T>(work: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  reset(): void {
    this.walletSol = DEMO_WALLET_START;
    this.holdings.clear();
    this.trades.clear();
    this.quotes.clear();
    this.rewards.clear();
    this.attestations.clear();
  }
}

class V2Error extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const Mint = z.object({ mint: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/) });
const Amount = z.string().regex(/^[0-9]{1,30}$/);
const iso = (ms: number) => new Date(ms).toISOString();
const str = (value: bigint | null) => (value === null ? null : value.toString());

/** Why a part of V2 is not there on a real deployment. Said in full wherever it is asked for. */
const NOT_CONNECTED = {
  market: "Market data is not connected on this deployment: it needs an indexer of the token's trades, which is not built. The dam's own figures are on the Dam view.",
  trading: "Trading from this site is not connected on this deployment: the route that builds a swap for a visitor's wallet is not built or tested. Nothing was sent.",
  rewards: "Rewards are off on this deployment. A reward pot needs its own funding source and a decision to turn it on.",
  shield: "This deployment issues no Shield attestations: it has no Shield key. Nothing about this token was signed.",
};

export function registerDamV2Routes(app: FastifyInstance, dam: DamApi & { demoV2: DemoV2State | null; events(mint: string): Promise<DamEvent[] | null>; config(mint: string): Promise<DamConfig | null> }): void {
  const guard =
    <T>(handler: (request: { params: unknown; query: unknown; body: unknown }) => Promise<T>) =>
    async (request: { params: unknown; query: unknown; body: unknown }, reply: { code(status: number): { send(body: unknown): unknown } }) => {
      try {
        return await handler(request);
      } catch (error) {
        if (error instanceof V2Error) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
        throw error;
      }
    };
  const parse = <T extends z.ZodType>(schema: T, data: unknown): z.infer<T> => {
    const result = schema.safeParse(data);
    if (!result.success) throw new V2Error(400, "BAD_REQUEST", "Request validation failed.");
    return result.data;
  };
  const notFound = (what: string) => new V2Error(404, "NOT_FOUND", `${what} not found.`);
  const demo = (): { world: World; state: DemoV2State; saved(): void } => {
    if (!dam.demo || !dam.demoV2) throw new V2Error(404, "NOT_FOUND", "This is not the demo.");
    return { world: dam.demo.world(), state: dam.demoV2, saved: dam.demo.saved };
  };
  const need = async (mint: string): Promise<DamConfig> => {
    const config = await dam.config(mint);
    if (!config || !config.listed) throw notFound("Dam");
    return config;
  };
  const stamp = () => ({ asOf: iso(dam.now()), network: dam.network, simulated: dam.mode === "demo" });

  /* ─────────────── A. Explorer ─────────────── */

  app.get(
    "/v1/dam/explorer",
    guard(async (request) => {
      const q = parse(z.object({ q: z.string().trim().max(200).optional(), mint: Mint.shape.mint.optional(), kinds: z.string().max(200).optional(), cursor: z.string().max(300).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }), request.query);
      const kinds = (q.kinds ?? "").split(",").filter((k): k is (typeof EXPLORER_KINDS)[number] => (EXPLORER_KINDS as readonly string[]).includes(k));
      const page = await searchExplorer(dam.reader, { query: q.q, mint: q.mint, kinds, cursor: q.cursor, limit: q.limit });
      return { ...page, kinds: EXPLORER_KINDS, ...stamp() };
    }),
  );

  /* ─────────────── B. Terminal ─────────────── */

  const seedOf = (world: World, config: DamConfig): MarketSeed => {
    const market = world.chain.markets.get(config.mint);
    // The tape moves around the price a quote would be given at right now, so the chart, the trades and the trade panel agree.
    const price = market && market.reserves.base > 0n && market.reserves.quote > 0n ? { quote: market.reserves.quote, base: market.reserves.base } : (market?.referencePrice ?? { quote: SOL, base: 1_000_000n * 10n ** BigInt(config.decimals) });
    return { mint: config.mint, createdAtMs: config.createdAtMs, venue: market?.venue ?? "NONE", price, volatilityPpm: market?.volatilityPpm ?? 8_000 };
  };
  /** The tape and the visitor's own simulated trades, as one list with no trade in it twice. */
  const tradesOf = (world: World, state: DemoV2State, config: DamConfig, fromMs: number, toMs: number): SimTrade[] => {
    const now = dam.now();
    const own = (state.trades.get(config.mint) ?? []).filter((t) => t.atMs >= fromMs && t.atMs <= toMs);
    const byId = new Map<string, SimTrade>();
    for (const trade of [...simTrades(seedOf(world, config), fromMs, toMs, now), ...own]) byId.set(trade.id, trade);
    return [...byId.values()].sort((a, b) => a.atMs - b.atMs);
  };
  /**
   * The simulated holder list of a token. The fixed examples' pools are sized for price impact,
   * not to fit the simulated supply, so the pool is shown with at most a fifth of the supply.
   */
  const holdersOf = async (world: World, config: DamConfig) => {
    const pool = await world.chain.pool(config.mint);
    const ledger = projectLedger(config.mint, (await dam.events(config.mint)) ?? []);
    const cap = config.supply / 5n;
    const poolBase = pool ? (pool.reserves.base < cap ? pool.reserves.base : cap) : 0n;
    return simHolders({ mint: config.mint, supply: config.supply, burned: ledger.tokens.burned, damHeld: ledger.tokens.locked + ledger.liquidity.tokensHeld, poolBase, pool: pool?.identity.address ?? null, vault: config.vault, creator: config.creator });
  };
  const tradeDto = (t: SimTrade) => ({ id: t.id, at: iso(t.atMs), side: t.side, quote: t.quote.toString(), base: t.base.toString(), priceE12: t.priceE12.toString(), trader: t.trader, venue: t.venue, mine: t.trader === DEMO_WALLET, simulated: true });

  async function marketOf(mint: string, interval: Interval) {
    const config = await need(mint);
    if (dam.mode !== "demo") return { mint, available: false as const, reason: NOT_CONNECTED.market, ...stamp() };
    const { world, state } = demo();
    const now = dam.now();
    const seed = seedOf(world, config);
    const step = INTERVALS[interval];
    const from = Math.max(now - 240 * step, config.createdAtMs, now - 30 * 86_400_000);
    const trades = tradesOf(world, state, config, from, now);
    const candles = toCandles(trades, step, from, now, priceAtE12(seed, from, now));
    const day = tradesOf(world, state, config, now - 86_400_000, now);
    const last = day.at(-1)?.priceE12 ?? priceAtE12(seed, now, now);
    const change = (agoMs: number) => {
      if (now - agoMs < config.createdAtMs) return null;
      const then = priceAtE12(seed, now - agoMs, now);
      return then === 0n ? null : Number(((last - then) * 1_000_000n) / then);
    };
    const pool = await world.chain.pool(mint);
    const ledger = projectLedger(mint, (await dam.events(mint)) ?? []);
    const held = ledger.tokens.locked + ledger.liquidity.tokensHeld;
    const afterBurn = config.supply > ledger.tokens.burned ? config.supply - ledger.tokens.burned : 0n;
    const circulating = afterBurn > held ? afterBurn - held : 0n;
    const value = (units: bigint) => (last * units) / 1_000_000_000_000n;
    const migration = migrationOf(seed, now);
    return {
      mint,
      available: true as const,
      interval,
      name: config.name,
      symbol: config.symbol,
      decimals: config.decimals,
      quote: { symbol: config.quoteSymbol, decimals: config.quoteDecimals },
      venue: seed.venue,
      priceE12: last.toString(),
      changePpm: { m5: change(300_000), h1: change(3_600_000), h4: change(14_400_000), h24: change(86_400_000) },
      volume24h: day.reduce((s, t) => s + t.quote, 0n).toString(),
      trades24h: day.length,
      /** Both sides of the pool at the pool's price. Null while the token is on the curve. */
      liquidity: pool ? (pool.reserves.quote * 2n).toString() : null,
      /** Price times what can trade: the supply left after burns, less what the dam holds. */
      marketCap: value(circulating).toString(),
      /** Price times the whole supply left after burns. */
      fullyDiluted: value(afterBurn).toString(),
      supply: { total: config.supply.toString(), burned: ledger.tokens.burned.toString(), heldByDam: held.toString(), circulating: circulating.toString() },
      migration: { progressBps: migration.progressBps, migratedAt: migration.migratedAtMs === null ? null : iso(migration.migratedAtMs), venueAfter: "PumpSwap" },
      candles: candles.map((c) => ({ t: iso(c.t), o: c.o.toString(), h: c.h.toString(), l: c.l.toString(), c: c.c.toString(), v: c.v.toString(), n: c.trades })),
      delayed: false,
      note: "Simulated market tape: generated from the token's mint so the terminal can be tried. It is not market data.",
      ...stamp(),
    };
  }

  app.get(
    "/v1/dam/tokens/:mint/market",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const { interval } = parse(z.object({ interval: z.enum(["1m", "5m", "15m", "1h", "4h", "1d"]).default("5m") }), request.query);
      return marketOf(mint, interval);
    }),
  );

  app.get(
    "/v1/dam/tokens/:mint/trades",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const { limit } = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }), request.query);
      const config = await need(mint);
      if (dam.mode !== "demo") return { mint, available: false, reason: NOT_CONNECTED.market, items: [], ...stamp() };
      const { world, state } = demo();
      const now = dam.now();
      const items = tradesOf(world, state, config, now - 6 * 3_600_000, now).slice(-limit).reverse();
      return { mint, available: true, items: items.map(tradeDto), ...stamp() };
    }),
  );

  app.get(
    "/v1/dam/tokens/:mint/holders",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const config = await need(mint);
      if (dam.mode !== "demo") return { mint, available: false, reason: NOT_CONNECTED.market, items: [], ...stamp() };
      const { world, state } = demo();
      const all = await holdersOf(world, config);
      // The visitor's own simulated holding comes out of the largest ordinary holder, so the list still adds up to the supply.
      const mine = state.holdings.get(mint) ?? 0n;
      const largest = all.find((h) => !h.excluded && h.label === null);
      if (mine > 0n && largest && largest.balance > mine) {
        largest.balance -= mine;
        all.push({ address: DEMO_WALLET, balance: mine, label: null, excluded: false });
        all.sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : 0));
      }
      const counted = all.filter((h) => !h.excluded);
      const countedSupply = counted.reduce((s, h) => s + h.balance, 0n);
      const share = (balance: bigint) => (countedSupply === 0n ? 0 : Number((balance * 10_000n) / countedSupply));
      const creator = all.find((h) => h.label === "Creator");
      return {
        mint,
        available: true,
        items: all.slice(0, 20).map((h) => ({ address: h.address, balance: h.balance.toString(), label: h.label, excluded: h.excluded, shareBps: h.excluded ? null : share(h.balance), you: h.address === DEMO_WALLET })),
        holders: all.length,
        top10ShareBps: share(counted.slice(0, 10).reduce((s, h) => s + h.balance, 0n)),
        creator: creator ? { address: creator.address, balance: creator.balance.toString(), shareBps: share(creator.balance) } : null,
        countedSupply: countedSupply.toString(),
        excluded: [
          { label: "Pool", reason: "Tokens in the pool belong to nobody: they are what the market trades against." },
          { label: "Burned", reason: "Burned tokens no longer exist for anyone." },
          { label: "This token's dam", reason: "Held by the dam until they are burned or become liquidity, under the dam's rules." },
        ],
        rule: "Shares are of the supply left after the three exclusions. No address is assumed to belong to anyone: only the creator's, which the token's own record names, is labelled.",
        note: "Simulated holders: generated from the token's mint. They are not holder data.",
        ...stamp(),
      };
    }),
  );

  /** One row per dam for The River's market filters. Demo only. */
  app.get(
    "/v1/dam/markets",
    guard(async () => {
      if (dam.mode !== "demo") return { available: false, reason: NOT_CONNECTED.market, items: [], ...stamp() };
      const { world, state } = demo();
      const now = dam.now();
      const items = [];
      for (const config of (await world.store.listConfigs()).filter((c) => c.listed)) {
        const seed = seedOf(world, config);
        const day = tradesOf(world, state, config, now - 86_400_000, now);
        const pool = await world.chain.pool(config.mint);
        const migration = migrationOf(seed, now);
        items.push({ mint: config.mint, creator: config.creator, venue: seed.venue, volume24h: day.reduce((s, t) => s + t.quote, 0n).toString(), liquidity: pool ? (pool.reserves.quote * 2n).toString() : null, progressBps: migration.progressBps, migrated: migration.migratedAtMs !== null });
      }
      return { available: true, items, ...stamp() };
    }),
  );

  app.post(
    "/v1/dam/tokens/:mint/quote",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const body = parse(z.object({ side: z.enum(["BUY", "SELL"]), amount: Amount, slippageBps: z.coerce.number().int().min(1).max(5_000).default(100) }), request.body);
      await need(mint);
      if (dam.mode !== "demo") throw new V2Error(501, "TRADING_NOT_CONNECTED", NOT_CONNECTED.trading);
      const { world, state } = demo();
      const market = world.chain.markets.get(mint);
      if (!market || market.venue === "NONE" || market.reserves.base <= 0n || market.reserves.quote <= 0n) throw new V2Error(409, "NO_ROUTE", "This token has nowhere to trade right now, so there is no price to quote.");
      const input = BigInt(body.amount);
      if (input <= 0n) throw new V2Error(400, "BAD_REQUEST", "The amount must be more than nothing.");
      if (body.side === "SELL" && input >= market.reserves.base * 100n) throw new V2Error(400, "BAD_REQUEST", "That is more than this market can price.");
      const fill = body.side === "BUY" ? projectBuy(market.reserves, input) : projectSell(market.reserves, input);
      const now = dam.now();
      const quote: DemoQuote = {
        id: randomUUID(),
        mint,
        side: body.side,
        input,
        expectedOut: fill.out,
        minOut: (fill.out * BigInt(10_000 - body.slippageBps)) / 10_000n,
        impactPpm: fill.impactPpm,
        tradeFee: fill.tradeFee,
        networkFee: world.chain.networkFee,
        slippageBps: body.slippageBps,
        priceBeforeE12: priceE12(market.reserves.quote, market.reserves.base),
        venue: market.venue,
        fetchedAtMs: now,
        expiresAtMs: now + QUOTE_TTL_MS,
        result: null,
      };
      if (state.quotes.size > 500) for (const [id, old] of state.quotes) if (old.expiresAtMs < now - 600_000) state.quotes.delete(id);
      state.quotes.set(quote.id, quote);
      return quoteDto(quote);
    }),
  );
  const quoteDto = (q: DemoQuote) => ({
    quoteId: q.id,
    mint: q.mint,
    side: q.side,
    input: q.input.toString(),
    expectedOut: q.expectedOut.toString(),
    minOut: q.minOut.toString(),
    impactPpm: q.impactPpm,
    slippageBps: q.slippageBps,
    /** Inside the price: already reflected in what is received. */
    tradeFee: q.tradeFee.toString(),
    networkFee: q.networkFee.toString(),
    priceBeforeE12: q.priceBeforeE12.toString(),
    venue: q.venue,
    fetchedAt: iso(q.fetchedAtMs),
    expiresAt: iso(q.expiresAtMs),
    simulated: true,
  });

  app.post(
    "/v1/dam/demo/trade",
    guard(async (request) => {
      const { quoteId } = parse(z.object({ quoteId: z.string().uuid() }), request.body);
      const { world, state, saved } = demo();
      // One at a time: two requests for the same quote arriving together are the same trade.
      return state.serial(() => {
        const quote = state.quotes.get(quoteId);
        if (!quote) throw new V2Error(404, "UNKNOWN_QUOTE", "This quote is not known. Ask for a new one.");
        if (quote.result) return { ...quote.result, repeated: true };
        const now = dam.now();
        if (now >= quote.expiresAtMs) throw new V2Error(409, "QUOTE_EXPIRED", "The quote has expired. Nothing was traded; ask for a fresh one.");
        const market = world.chain.markets.get(quote.mint);
        if (!market || market.venue === "NONE") throw new V2Error(409, "NO_ROUTE", "This token has nowhere to trade right now.");
        const fill = quote.side === "BUY" ? projectBuy(market.reserves, quote.input) : projectSell(market.reserves, quote.input);
        if (fill.out < quote.minOut) throw new V2Error(409, "PRICE_MOVED", "The price moved past your minimum since the quote. Nothing was traded.");
        const held = state.holdings.get(quote.mint) ?? 0n;
        if (quote.side === "BUY" && state.walletSol < quote.input + quote.networkFee) throw new V2Error(409, "INSUFFICIENT_FUNDS", "The simulated wallet does not hold enough SOL for this order and its network fee.");
        if (quote.side === "SELL" && (held < quote.input || state.walletSol < quote.networkFee)) throw new V2Error(409, "INSUFFICIENT_FUNDS", "The simulated wallet does not hold that many tokens.");
        market.reserves = fill.after as PoolReserves;
        if (quote.side === "BUY") {
          state.walletSol -= quote.input + quote.networkFee;
          state.holdings.set(quote.mint, held + fill.out);
        } else {
          state.walletSol += fill.out - quote.networkFee;
          state.holdings.set(quote.mint, held - quote.input);
        }
        const quoteAmount = quote.side === "BUY" ? quote.input : fill.out;
        const baseAmount = quote.side === "BUY" ? fill.out : quote.input;
        const trade: SimTrade = { id: `demo-trade-${quote.id}`, atMs: now, side: quote.side, quote: quoteAmount, base: baseAmount, priceE12: priceE12(quoteAmount, baseAmount), trader: DEMO_WALLET, venue: market.venue === "POOL" ? "POOL" : "CURVE" };
        state.trades.set(quote.mint, [...(state.trades.get(quote.mint) ?? []), trade]);
        quote.result = { status: "SIMULATED", tradeId: trade.id, mint: quote.mint, side: quote.side, input: quote.input.toString(), received: fill.out.toString(), minOut: quote.minOut.toString(), networkFee: quote.networkFee.toString(), at: iso(now), signature: null, note: "Simulated in the demo wallet. No transaction exists, so there is nothing to look up.", simulated: true };
        saved();
        return { ...quote.result, repeated: false };
      });
    }),
  );

  app.get(
    "/v1/dam/demo/wallet",
    guard(async () => {
      const { world, state } = demo();
      const configs = await world.store.listConfigs();
      const holdings = [];
      for (const [mint, balance] of state.holdings) {
        if (balance === 0n) continue;
        const config = configs.find((c) => c.mint === mint);
        const market = world.chain.markets.get(mint);
        const value = market && market.reserves.base > 0n ? (balance * market.reserves.quote) / market.reserves.base : null;
        holdings.push({ mint, name: config?.name ?? null, symbol: config?.symbol ?? null, decimals: config?.decimals ?? 6, balance: balance.toString(), valueQuote: str(value) });
      }
      const rewards = [...state.rewards.entries()].map(([mint, book]) => ({ mint, symbol: configs.find((c) => c.mint === mint)?.symbol ?? null, ...Object.fromEntries(Object.entries(book.account(DEMO_WALLET)).map(([k, v]) => [k, v.toString()])) }));
      return {
        address: DEMO_WALLET,
        label: "Simulated wallet",
        sol: state.walletSol.toString(),
        holdings,
        // Tokens this visitor launched in the demo. On a real deployment this is read from the token's own record.
        created: configs.filter((c) => c.launchKey !== null).map((c) => ({ mint: c.mint, name: c.name, symbol: c.symbol, stage: c.stage })),
        rewards,
        note: "A simulated wallet that exists only in this demo. It holds no key and can sign nothing.",
        ...stamp(),
      };
    }),
  );

  /* ─────────────── C. Intelligence ─────────────── */

  app.get(
    "/v1/dam/tokens/:mint/intelligence",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const config = await need(mint);
      const events = (await dam.events(mint)) ?? [];
      const detail = await dam.reader.detail(mint);
      const now = dam.now();
      const observations: ImpactObservation[] = events.flatMap((e) => (e.kind === "IMPACT_OBSERVED" ? [{ atMs: e.atMs, pool: e.pool, order: e.order, impactPpm: e.impactPpm, source: e.source, ...(e.volatilityPpm !== undefined ? { volatilityPpm: e.volatilityPpm } : {}) }] : []));
      const newest = observations.reduce<ImpactObservation | null>((best, o) => (!best || o.atMs > best.atMs ? o : best), null);
      const world = dam.mode === "demo" ? demo().world : null;
      const pool = world ? await world.chain.pool(mint) : null;
      const clock = world ? world.chain.nowMs() : now;
      // The score is read at the newest measurement and shown with that measurement's age: a score is never quietly kept current.
      const scored = healthScore({ pool: pool ? { address: pool.identity.address, reserves: pool.reserves } : null, observations, nowMs: newest?.atMs ?? clock });
      const ageMs = newest ? Math.max(clock - newest.atMs, 0) : null;
      const cycles = events.filter((e) => e.kind === "CYCLE_OPENED");
      const cycle = cycles.at(-1);
      let execution = null;
      if (cycle && cycle.kind === "CYCLE_OPENED") {
        const fills = events.flatMap((e) => (e.kind === "BUYBACK_FILLED" && e.atMs >= cycle.atMs && e.strategy !== "LEGACY" ? [e] : []));
        // The pool's price before each order, from what was paid and the impact measured for it. The trading fee is inside what was paid.
        const before = fills.filter((f) => f.tokens > 0n).map((f) => ({ atMs: f.atMs, priceE12: (priceE12(f.spent, f.tokens) * BigInt(1_000_000 - (f.impactPpm ?? 0))) / 1_000_000n }));
        const a = executionAnalytics({ budget: cycle.buyback, fills: fills.map((f) => ({ atMs: f.atMs, spent: f.spent, tokens: f.tokens, networkFee: f.networkFee, rent: f.rent })), referenceE12: before[0]?.priceE12 ?? null, prices: before, startedMs: cycle.atMs });
        execution = {
          cycle: cycle.number,
          cycleId: `cycle:${mint}:${cycle.number}`,
          regime: cycle.regime,
          orders: a.orders,
          budget: a.budget.toString(),
          spent: a.spent.toString(),
          otherCosts: a.otherCosts.toString(),
          tokens: a.tokens.toString(),
          costPerTokenE12: str(a.costPerTokenE12),
          referenceE12: str(a.referenceE12),
          twapE12: str(a.twapE12),
          vsReferenceBps: a.vsReferenceBps,
          vsTwapBps: a.vsTwapBps,
          durationMs: a.durationMs,
          executedBps: a.executedBps,
          worseThanReference: a.worseThanReference,
          referenceRule: "The pool's price before the cycle's first order. TWAP: the pool's price before each order, weighted by time, from the first order to the last.",
        };
      }
      const decisions = events.filter((e) => e.kind === "BUYBACK_FILLED" || e.kind === "BUYBACK_WAITED" || e.kind === "CYCLE_OPENED").slice(-6).reverse();
      const lines = (await dam.reader.activity(mint)) ?? [];
      let tape: { volume24h: string; twap1hE12: string | null } | null = null;
      if (world && dam.demoV2) {
        const day = tradesOf(world, dam.demoV2, config, now - 86_400_000, now);
        tape = { volume24h: day.reduce((s, t) => s + t.quote, 0n).toString(), twap1hE12: str(twapE12(day.map((t) => ({ atMs: t.atMs, priceE12: t.priceE12 })), now - 3_600_000, now)) };
      }
      return {
        mint,
        health: { ...scored, newestAt: scored.newestAtMs === null ? null : iso(scored.newestAtMs), ageSeconds: ageMs === null ? null : Math.round(ageMs / 1_000), stale: ageMs !== null && ageMs > REGIME_DEFAULTS.windowMs, disclaimer: "The score describes liquidity as measured. It is not a statement about safety, and says nothing about price." },
        depth: depthLadder(pool?.reserves ?? null, [1n, 4n, 10n, 25n, 50n].map((n) => n * SOL)).map((d) => ({ order: d.order.toString(), impactPpm: d.impactPpm, expectedOut: str(d.expectedOut), tradeFee: str(d.tradeFee) })),
        depthSource: pool ? "The token's own pool as it stands now." : dam.mode === "demo" ? "No pool yet: nothing to price." : "The pool is not read by this API on this deployment.",
        volatility: { ppm: newest?.volatilityPpm ?? null, measured: newest?.volatilityPpm !== undefined && newest?.volatilityPpm !== null, source: newest?.source ?? null },
        tape,
        regime: detail?.regime ?? null,
        nextBuyback: detail?.nextBuyback ?? null,
        waiting: detail?.waiting ?? [],
        liquidityJob: detail?.liquidityJob ?? null,
        decisions: decisions.map((e) => {
          const line = lines.find((l) => l.at === iso(e.atMs) && l.kind === e.kind);
          return { receiptId: line?.id ?? null, kind: e.kind, at: iso(e.atMs), title: line?.title ?? e.kind, reason: e.kind === "BUYBACK_WAITED" ? e.reason : e.kind === "CYCLE_OPENED" ? e.regimeReason : `Bought with one order of the ${e.strategy === "SPLIT" ? "split" : "single-order"} plan; measured impact ${e.impactPpm === null ? "unknown" : `${(e.impactPpm / 10_000).toFixed(2)}%`}.` };
        }),
        execution,
        limits: { maxImpactPpm: BUYBACK_DEFAULTS.maxImpactPpm, maxParts: BUYBACK_DEFAULTS.maxParts, referenceOrder: REGIME_DEFAULTS.referenceOrder.toString(), windowMinutes: REGIME_DEFAULTS.windowMs / 60_000, confirmations: REGIME_DEFAULTS.confirmations },
        ...stamp(),
      };
    }),
  );

  app.post(
    "/v1/dam/simulate/market",
    guard(async (request) => {
      const b = parse(
        z.object({
          volume: Amount,
          creatorFeeBps: z.coerce.number().int().min(0).max(1_000),
          poolQuote: Amount.nullable(),
          volatilityPpm: z.coerce.number().int().min(0).max(1_000_000).nullable(),
          tradeFeeBps: z.coerce.number().int().min(0).max(1_000).default(25),
          networkFee: Amount.default("5000"),
          forceRegime: z.enum(["LOW", "NORMAL", "HIGH", "EXTREME_VOLATILITY"]).optional(),
        }),
        request.body,
      );
      const r = simulateMarket({ volume: BigInt(b.volume), creatorFeeBps: b.creatorFeeBps, poolQuote: b.poolQuote === null ? null : BigInt(b.poolQuote), volatilityPpm: b.volatilityPpm, tradeFeeBps: b.tradeFeeBps, networkFee: BigInt(b.networkFee), price: { quote: SOL, base: 1_000_000n * 1_000_000n }, maxImpactPpm: BUYBACK_DEFAULTS.maxImpactPpm, maxParts: BUYBACK_DEFAULTS.maxParts, forceRegime: b.forceRegime });
      return {
        creatorFees: r.creatorFees.toString(),
        own: r.own.toString(),
        bigDam: r.bigDam.toString(),
        regime: r.regime,
        regimeReason: r.regimeReason,
        buyback: r.buyback.toString(),
        liquidity: r.liquidity.toString(),
        reservoir: r.reservoir.toString(),
        referenceImpactPpm: r.referenceImpactPpm,
        plan: { decision: r.plan.decision, orders: r.plan.orders.map(String), tokens: r.plan.tokens.toString(), tradeFees: r.plan.tradeFees.toString(), networkFees: r.plan.networkFees.toString(), unused: r.plan.unused.toString(), reason: r.plan.reason },
        liquidityStatus: r.liquidityStatus,
        reconciles: r.reconciles,
        note: "A simulation in a pool of its own. It reads no balance and places no order.",
        simulated: true,
      };
    }),
  );

  /* ─────────────── D. Shield ─────────────── */

  const keyDto = (state: DemoV2State) => ({ keyId: state.shield.key.keyId, label: state.shield.key.label, test: state.shield.key.test, algorithm: ALGORITHM, standard: STANDARD, publicKey: state.shield.key.publicKey, validFrom: state.shield.key.validFrom, validTo: state.shield.key.validTo });
  const recipientsOf = (config: DamConfig, bigVault: string) => (config.split.ownBps === null || config.split.bigDamBps === null || !config.vault ? null : [{ role: "OWN_DAM" as const, address: config.vault, shareBps: config.split.ownBps }, ...(config.split.bigDamBps > 0 ? [{ role: "BIG_DAM" as const, address: bigVault, shareBps: config.split.bigDamBps }] : []), ...(config.split.otherBps ? [{ role: "OWN_DAM" as const, address: simAddress(`other:${config.mint}`), shareBps: config.split.otherBps }] : [])]);

  app.get(
    "/v1/dam/shield/keys",
    guard(async () => (dam.mode === "demo" ? { available: true, enforcement: ENFORCEMENT, keys: [keyDto(demo().state)], ...stamp() } : { available: false, reason: NOT_CONNECTED.shield, enforcement: ENFORCEMENT, keys: [], ...stamp() })),
  );

  app.get(
    "/v1/dam/shield/:query",
    guard(async (request) => {
      const { query } = parse(z.object({ query: z.string().trim().min(1).max(200) }), request.params);
      const { tamper } = parse(z.object({ tamper: z.enum(["recipient", "split", "network"]).optional() }), request.query);
      // A mint, or a transaction or event reference that leads to one.
      const found = await searchExplorer(dam.reader, { query, limit: 1 });
      const mint = found.match && found.match.type !== "NONE" ? found.match.mint : null;
      if (!mint) throw notFound("A launch with this mint or transaction");
      const config = await need(mint);
      if (dam.mode !== "demo") return { mint, available: false as const, reason: NOT_CONNECTED.shield, enforcement: ENFORCEMENT, ...stamp() };
      const { world, state } = demo();
      const registered = recipientsOf(config, world.bigVault);
      // Terms are approved once, when the split is made final through a new DAM launch. Nothing else has any.
      if (config.split.status !== "LOCKED_80_20" || config.engine !== "DAM" || !registered) {
        return { mint, available: false as const, reason: config.split.status === "INCOMPLETE" ? "This token's fee setup is not final yet, so no terms have been approved for it." : "This token was not launched under DAM's signed terms: its split was made final before DAM, or is not DAM's.", enforcement: ENFORCEMENT, ...stamp() };
      }
      let attestation = state.attestations.get(mint);
      if (!attestation) {
        const terms: LaunchTerms = { version: 1, purpose: "LAUNCH_TERMS", network: config.network, programId: SIM_LAUNCH_PROGRAM, mint, creator: config.creator, recipients: registered, ruleVersion: RULE_VERSION, nonce: `launch:${mint}`, issuedAt: iso(config.createdAtMs), expiresAt: iso(config.createdAtMs + 600_000) };
        attestation = attest(terms, state.shield.secretKey, state.shield.key.keyId);
        state.attestations.set(mint, attestation);
        state.nonces.use(terms.nonce);
      }
      // The demo can hand out a copy with one thing changed, to show what a changed receipt looks like.
      const shown: Attestation = structuredClone(attestation);
      if (tamper && shown.terms.purpose === "LAUNCH_TERMS") {
        if (tamper === "recipient") shown.terms.recipients[shown.terms.recipients.length - 1]!.address = simAddress("someone-else");
        if (tamper === "split") shown.terms.recipients = shown.terms.recipients.map((r) => ({ ...r, shareBps: r.role === "OWN_DAM" ? 7_000 : 3_000 }));
        if (tamper === "network") shown.terms.network = "mainnet-beta";
      }
      const v = verify(shown, [state.shield.key], { nowMs: dam.now(), expect: { network: config.network, programId: SIM_LAUNCH_PROGRAM, purpose: "LAUNCH_TERMS" }, isUsed: state.nonces.isUsed });
      const setup = shown.terms.purpose === "LAUNCH_TERMS" ? compareWithSetup(shown.terms, { network: config.network, mint, creator: config.creator, recipients: registered.map((r) => ({ address: r.address, shareBps: r.shareBps })) }) : { matches: null, differences: [] };
      let text: string | null = null;
      try {
        text = canonical(shown.terms);
      } catch {
        text = null;
      }
      return {
        mint,
        available: true as const,
        name: config.name,
        symbol: config.symbol,
        tampered: tamper ?? null,
        attestation: shown,
        signedText: text,
        key: keyDto(state),
        checks: {
          signatureValid: v.signatureValid,
          keyValidAtIssue: v.keyValidAtIssue,
          validAsRecord: v.validAsRecord,
          setupMatches: setup.matches,
          /** Nothing on a chain checks this signature in this build. */
          enforcedOnChain: false,
        },
        expired: v.expired,
        usableForNewLaunch: v.acceptableForNewAction,
        problems: v.problems,
        differences: setup.differences,
        enforcement: ENFORCEMENT,
        enforcementLabel: "Off-chain attestation",
        note: "Signed with a test key in the local demo. It shows how the check works and proves nothing about a real launch.",
        ...stamp(),
      };
    }),
  );

  /* ─────────────── E. Rewards ─────────────── */

  const rewardDto = (book: RewardBook | null, mint: string) => {
    const view = book?.view();
    const account = book?.account(DEMO_WALLET);
    return {
      mint,
      available: true,
      enabled: view?.enabled ?? false,
      source: "A separate simulated reward pot. No dam vault, no creator fee and no trading fee pays into it.",
      funded: (view?.funded ?? 0n).toString(),
      paid: (view?.paid ?? 0n).toString(),
      balance: (view?.balance ?? 0n).toString(),
      periods: (view?.periods ?? []).map((p) => ({ id: p.id, pot: p.pot.toString(), start: iso(p.startMs), end: iso(p.endMs), snapshotAt: iso(p.snapshotAtMs), rule: p.rule, excluded: p.excluded, eligibleTotal: p.eligibleTotal.toString(), holders: p.entitlements.length, remainder: p.remainder.toString(), top: p.entitlements.slice(0, 5).map((e) => ({ holder: e.holder, balance: e.balance.toString(), amount: e.amount.toString() })), yours: p.entitlements.find((e) => e.holder === DEMO_WALLET)?.amount.toString() ?? null })),
      claims: (view?.claims ?? []).map((c) => ({ id: c.id, periodId: c.periodId, holder: c.holder, amount: c.amount.toString(), at: iso(c.atMs), simulated: c.simulated })),
      you: { address: DEMO_WALLET, earned: (account?.earned ?? 0n).toString(), paid: (account?.paid ?? 0n).toString(), available: (account?.available ?? 0n).toString() },
      ...stamp(),
    };
  };

  app.get(
    "/v1/dam/tokens/:mint/rewards",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      await need(mint);
      if (dam.mode !== "demo") return { mint, available: false, enabled: false, reason: NOT_CONNECTED.rewards, ...stamp() };
      return rewardDto(demo().state.rewards.get(mint) ?? null, mint);
    }),
  );

  app.post(
    "/v1/dam/demo/tokens/:mint/rewards/fund",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const { sol } = parse(z.object({ sol: z.coerce.number().int().min(1).max(1_000).default(10) }), request.body ?? {});
      const config = await need(mint);
      const { world, state } = demo();
      const book = state.rewards.get(mint) ?? new RewardBook(mint, true);
      state.rewards.set(mint, book);
      const pot = BigInt(sol) * SOL;
      await book.fund(pot);
      const holders = await holdersOf(world, config);
      const mine = state.holdings.get(mint) ?? 0n;
      const now = dam.now();
      await book.settle({
        id: `period-${book.view().periods.length + 1}`,
        source: "Simulated reward pot",
        pot,
        startMs: now - 7 * 86_400_000,
        endMs: now,
        snapshotAtMs: now,
        holdings: [...holders.map((h) => ({ holder: h.address, balance: h.balance })), ...(mine > 0n ? [{ holder: DEMO_WALLET, balance: mine }] : [])],
        excluded: holders.filter((h) => h.excluded).map((h) => ({ address: h.address, reason: h.label ?? "Excluded" })),
      });
      return rewardDto(book, mint);
    }),
  );

  app.post(
    "/v1/dam/demo/tokens/:mint/rewards/claim",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const body = parse(z.object({ periodId: z.string().max(64), holder: z.string().max(64).optional(), recipient: z.string().max(64).optional() }), request.body);
      await need(mint);
      const { state } = demo();
      const book = state.rewards.get(mint);
      if (!book) throw new V2Error(409, "REWARDS_OFF", CLAIM_ERROR_TEXT.REWARDS_OFF);
      const holder = body.holder ?? DEMO_WALLET;
      // The demo wallet is the only address this demo can stand for. Any other receiver is unverified here.
      const result = await book.claim({ periodId: body.periodId, holder, recipient: body.recipient ?? holder, recipientVerified: holder === DEMO_WALLET, atMs: dam.now() });
      if (!result.ok) throw new V2Error(409, result.error, result.message);
      if (!result.receipt.repeated) state.walletSol += result.receipt.amount;
      return { receipt: { id: result.receipt.id, periodId: result.receipt.periodId, holder: result.receipt.holder, amount: result.receipt.amount.toString(), at: iso(result.receipt.atMs), repeated: result.receipt.repeated, signature: null, simulated: true }, rewards: rewardDto(book, mint) };
    }),
  );

  /* ─────────────── F. Connect ─────────────── */

  const EXAMPLES: Array<{ id: string; label: string; evidence: (bigVault: string) => ConnectEvidence }> = [
    { id: "open", label: "A token whose fee split is not final", evidence: (big) => ({ ...blank(simAddress("connect:open")), name: "Open Water", symbol: "OPEN", shareholders: [{ address: simAddress("connect:open:creator"), shareBps: 10_000 }], feeConfigFinal: false, feeAuthority: simAddress("connect:open:creator"), bigDamVault: big }) },
    { id: "locked", label: "A token with a final split that is not DAM's", evidence: (big) => ({ ...blank(simAddress("connect:locked")), name: "Old Lock", symbol: "LOCK", shareholders: [{ address: simAddress("connect:locked:creator"), shareBps: 10_000 }], feeConfigFinal: true, feeAuthority: null, bigDamVault: big }) },
    { id: "transfer-fee", label: "A token that takes a fee on every transfer", evidence: (big) => ({ ...blank(simAddress("connect:fee")), name: "Toll Bridge", symbol: "TOLL", transferExtensions: ["transfer fee"], bigDamVault: big }) },
  ];
  function blank(mint: string): ConnectEvidence {
    return { mint, network: "simulation", simulated: true, name: null, symbol: null, tokenProgram: SIM_TOKEN_PROGRAM, supportedTokenPrograms: [SIM_TOKEN_PROGRAM], transferExtensions: [], pool: { address: simAddress(`pool:${mint}`), program: SIM_AMM_PROGRAM, verified: true }, feeSource: "PUMP_CREATOR_FEES", shareholders: null, feeConfigFinal: null, feeAuthority: null, mintAuthority: null, freezeAuthority: null, ownVault: simAddress(`vault:${mint}`), bigDamVault: null, knownHere: false };
  }
  const connectDto = (result: ConnectResult, e: Pick<ConnectEvidence, "name" | "symbol" | "network" | "tokenProgram" | "pool" | "feeSource" | "feeAuthority" | "knownHere">) => ({ ...result, token: { name: e.name, symbol: e.symbol, network: e.network, tokenProgram: e.tokenProgram, pool: e.pool?.address ?? null, feeSource: e.feeSource, feeAuthority: e.feeAuthority, knownHere: e.knownHere }, ...stamp() });

  app.get(
    "/v1/dam/connect/examples",
    guard(async () => ({ items: dam.mode === "demo" ? EXAMPLES.map((x) => ({ id: x.id, label: x.label, mint: x.evidence("").mint })) : [], ...stamp() })),
  );

  app.get(
    "/v1/dam/connect/:mint",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const config = await dam.config(mint);
      if (dam.mode !== "demo") {
        // A real deployment knows the tokens that already have a dam. Reading any other mint from the chain is not wired into this route.
        if (!config) return connectDto(classifyConnect({ ...blank(mint), network: null, simulated: false }), { name: null, symbol: null, network: null, tokenProgram: null, pool: null, feeSource: null, feeAuthority: null, knownHere: false });
        const result: ConnectResult = { mint, status: "READ_ONLY", label: "Read only", reasons: ["This token already has a dam here. Its page, receipts and the read API are open to everyone.", "Changing its fee setup goes through the creator's own wallet on the Launch and Register pages, not through this check."], split: config.split, features: [], proofNeeded: null, consequences: ["Nothing is changed by looking."] };
        return connectDto(result, { name: config.name, symbol: config.symbol, network: config.network, tokenProgram: null, pool: config.pool ? { address: config.pool, program: "", verified: true } : null, feeSource: "PUMP_CREATOR_FEES", feeAuthority: null, knownHere: true });
      }
      const { world } = demo();
      const example = EXAMPLES.find((x) => x.evidence(world.bigVault).mint === mint);
      let evidence: ConnectEvidence;
      if (example) evidence = example.evidence(world.bigVault);
      else if (config) {
        const pool = await world.chain.pool(mint);
        const final = config.split.status !== "INCOMPLETE";
        evidence = { ...blank(mint), name: config.name, symbol: config.symbol, pool: pool ? { address: pool.identity.address, program: SIM_AMM_PROGRAM, verified: true } : null, shareholders: recipientsOf(config, world.bigVault)?.map((r) => ({ address: r.address, shareBps: r.shareBps })) ?? [{ address: config.creator, shareBps: 10_000 }], feeConfigFinal: final, feeAuthority: final ? null : config.creator, ownVault: config.vault, bigDamVault: world.bigVault, knownHere: true };
      } else evidence = { ...blank(mint), network: null };
      return connectDto(classifyConnect(evidence), evidence);
    }),
  );

  /* ─────────────── Demo only: how the next lock turns out ─────────────── */

  app.post(
    "/v1/dam/demo/tokens/:mint/lock",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const { behaviour } = parse(z.object({ behaviour: z.enum(["BURN", "FAIL", "TIMED", "UNVERIFIED"]) }), request.body);
      const { world, saved } = demo();
      const market = world.chain.markets.get(mint);
      if (!market) throw notFound("Dam");
      market.lock = behaviour as LockBehaviour;
      // A lock that failed stops after its attempts are used up. Choosing how the lock turns out is also the operator asking for it to be tried again: only the lock, never the deposit.
      const job = (await world.store.jobs(mint)).find((j) => j.kind === "LP" && j.state !== "LOCKED" && j.state !== "CANCELLED" && j.attempts > 0);
      if (job) await world.store.commit({ job: { key: job.key, version: job.version, next: { ...job, attempts: 0 } } });
      const steps = await runToQuiet(world, mint);
      saved();
      return { mint, behaviour, steps, simulated: true };
    }),
  );
}
