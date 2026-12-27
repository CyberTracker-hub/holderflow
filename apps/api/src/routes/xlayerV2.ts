import { CLAIM_ERROR_TEXT, RewardBook, healthScore, type HealthScore, type PoolReserves } from "@holderflow/dam";
import { INTERVALS, priceAtE12, simHolders, simTrades, toCandles, type Interval, type MarketSeed, type SimTrade } from "@holderflow/dam/sim";
import { ALGORITHM, ENFORCEMENT, NonceBook, STANDARD, attest, canonical, testKey, verify, type Attestation, type LaunchTerms } from "@holderflow/shield";
import { DAM_SPLIT, DEAD_ADDRESS, FLAP_XLAYER, TRADE_TOPICS, XLAYER, decodeQuote, decodeTrades, factsAreEmpty, minOutput, quoteRequest, readCurve, readTokenFacts, simulateTax, splitTax, tradeTransactions, ERC20_ABI, type CurveState, type CurveTrade, type TokenFacts, type TradeSide } from "@holderflow/xlayer";
import type { FastifyInstance } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { decodeFunctionResult, encodeFunctionData, type Address, type Hex } from "viem";
import { z } from "zod";
import type { XChain, XLayerApi, XLayerToken } from "./xlayer";

/**
 * DAM V2 on X Layer: Terminal, Intelligence, Shield, Rewards, Connect and the Explorer for
 * tokens launched through Flap with the DAM split. Amounts are in wei (OKB and tokens both
 * have 18 decimals).
 *
 * On a real deployment the figures come from Flap's Portal and the token's own contracts: the
 * curve's state, quotes, and the Portal's trade events. An order is built here and signed by the
 * trader in their own wallet; this API signs and sends nothing. Holders, rewards and Shield
 * signatures are not connected there and say so. In the demo everything is simulated.
 */

const OKB = 10n ** 18n;
const E12 = 1_000_000_000_000n;
const QUOTE = { symbol: "OKB", decimals: 18 };
const QUOTE_TTL_MS = 20_000;
/** How far back the Portal's trade events are read. A public RPC endpoint may refuse a wider range. */
const LOG_BLOCKS = 20_000;
const SUPPLY = 1_000_000_000n * OKB;
const CURVE_TOKENS = 800_000_000n * OKB;
const RULE_VERSION = "dam-rules-test-1";
export const X_DEMO_WALLET = "0x51a7ed00000000000000000000000000000da001";
/** The creator a launch simulated in the demo is given when the visitor names none. */
const X_DEMO_CREATOR = "0x000000000000000000000000000000000051a7ed";
const simAddr = (text: string) => `0x51a7ed${createHash("sha256").update(text).digest("hex").slice(0, 34)}`;

interface XQuote {
  id: string;
  token: string;
  side: TradeSide;
  input: bigint;
  expectedOut: bigint;
  minOut: bigint;
  impactPpm: number | null;
  tax: bigint;
  slippageBps: number;
  fetchedAtMs: number;
  expiresAtMs: number;
  result: Record<string, unknown> | null;
}

/** The demo's X Layer market: one simulated curve per token, a simulated wallet, and what the tax has done. In memory only. */
export class DemoXState {
  walletOkb = 50n * OKB;
  readonly pools = new Map<string, { okb: bigint; tokens: bigint }>();
  /** The curve after each trade made in the demo, oldest first: where the simulated tape's price steps. */
  readonly steps = new Map<string, Array<{ atMs: number; okb: bigint; tokens: bigint }>>();
  readonly done = new Map<string, { tax: bigint; burnedTokens: bigint; liquidityOkb: bigint; bigDamOkb: bigint }>();
  readonly holdings = new Map<string, bigint>();
  readonly trades = new Map<string, SimTrade[]>();
  readonly quotes = new Map<string, XQuote>();
  readonly rewards = new Map<string, RewardBook>();
  readonly attestations = new Map<string, Attestation>();
  readonly nonces = new NonceBook();
  readonly shield = testKey("local-demo-xlayer", "2026-01-01T00:00:00.000Z");
  private queue: Promise<unknown> = Promise.resolve();

  serial<T>(work: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }
  pool(token: string) {
    const key = token.toLowerCase();
    // A fresh curve: 800 million tokens against 30 OKB of virtual depth.
    if (!this.pools.has(key)) this.pools.set(key, { okb: 30n * OKB, tokens: CURVE_TOKENS });
    return this.pools.get(key)!;
  }
  totals(token: string) {
    const key = token.toLowerCase();
    if (!this.done.has(key)) this.done.set(key, { tax: 0n, burnedTokens: 0n, liquidityOkb: 0n, bigDamOkb: 0n });
    return this.done.get(key)!;
  }
  /** What a simulated token's contracts would answer, from the simulated trades so far. Flap's own fee is not known here and is not made up. */
  facts(token: XLayerToken, bigDam: string): TokenFacts {
    const t = this.totals(token.address);
    const pool = this.pool(token.address);
    return { supply: SUPPLY - t.burnedTokens, dead: t.burnedTokens, state: pool.tokens === 0n ? "TAX_ENFORCED" : "BONDING_CURVE", taxRate: { buy: token.taxBuyBps, sell: token.taxSellBps }, processor: null, receiver: bigDam as Address, split: null, sentToReceiver: t.bigDamOkb, waitingForReceiver: 0n, liquidityQuote: t.liquidityOkb, liquidityTokens: null, waitingForLiquidity: 0n };
  }
  reset(): void {
    this.walletOkb = 50n * OKB;
    for (const map of [this.pools, this.steps, this.done, this.holdings, this.trades, this.quotes, this.rewards, this.attestations]) map.clear();
  }
}

class XError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const Addr = z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/) });
const Wei = z.string().regex(/^[0-9]{1,40}$/);
const iso = (ms: number) => new Date(ms).toISOString();
const str = (v: bigint | null) => (v === null ? null : v.toString());
const priceOf = (okb: bigint, tokens: bigint) => (tokens <= 0n ? 0n : (okb * E12) / tokens);

const NOT_CONNECTED = {
  holders: "Holders are not read on this deployment: it needs an index of the token's transfers, which is not built. The token's explorer page lists them.",
  rewards: "Rewards are off on this deployment. A reward pot needs its own funding source and a decision to turn it on.",
  shield: "This deployment has no Shield key, so nothing was signed. The comparison with the chain below does not need one.",
  dex: "This token has moved from Flap's curve to the exchange. The Portal no longer quotes or trades it; trade it on Flap.",
};

export function registerXLayerV2Routes(app: FastifyInstance, deps: { x: XLayerApi; chain: XChain | null; demo: DemoXState | null }): void {
  const { x, chain, demo } = deps;
  const guard =
    <T>(handler: (request: { params: unknown; query: unknown; body: unknown }) => Promise<T>) =>
    async (request: { params: unknown; query: unknown; body: unknown }, reply: { code(status: number): { send(body: unknown): unknown } }) => {
      try {
        return await handler(request);
      } catch (error) {
        if (error instanceof XError) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
        if (error instanceof Error && error.name === "LaunchError") return reply.code(400).send({ error: { code: "BAD_REQUEST", message: error.message } });
        throw error;
      }
    };
  const parse = <T extends z.ZodType>(schema: T, data: unknown): z.infer<T> => {
    const result = schema.safeParse(data);
    if (!result.success) throw new XError(400, "BAD_REQUEST", "Request validation failed.");
    return result.data;
  };
  const need = async (address: string): Promise<XLayerToken> => {
    const token = await x.store.get(address);
    if (!token) throw new XError(404, "NOT_FOUND", "No DAM launch with this address.");
    return token;
  };
  const sim = (): DemoXState => {
    if (!demo) throw new XError(404, "NOT_FOUND", "This is not the demo.");
    return demo;
  };
  const stamp = () => ({ asOf: iso(x.now()), network: demo ? "simulation" : "xlayer", simulated: demo !== null });
  const kept = new Map<string, { at: number; value: Promise<unknown> }>();
  const fresh = <T>(key: string, ttl: number, read: () => Promise<T>): Promise<T> => {
    const hit = kept.get(key);
    if (hit && x.now() - hit.at < ttl) return hit.value as Promise<T>;
    if (kept.size > 2_000) kept.clear();
    const value = read();
    kept.set(key, { at: x.now(), value });
    value.catch(() => kept.delete(key));
    return value;
  };
  const call = (to: string, data: Hex, from?: string) => chain!.call(to, data, from);
  const ethCall = (to: Address, data: Hex) => chain!.call(to, data);

  /* ─────────────── The simulated curve ─────────────── */

  const simFill = (pool: { okb: bigint; tokens: bigint }, token: XLayerToken, side: TradeSide, input: bigint) => {
    if (side === "BUY") {
      const tax = (input * BigInt(token.taxBuyBps)) / 10_000n;
      const net = input - tax;
      const out = (pool.tokens * net) / (pool.okb + net);
      return { out, tax, after: { okb: pool.okb + net, tokens: pool.tokens - out }, okb: input, tokens: out };
    }
    const gross = (pool.okb * input) / (pool.tokens + input);
    const tax = (gross * BigInt(token.taxSellBps)) / 10_000n;
    return { out: gross - tax, tax, after: { okb: pool.okb - gross, tokens: pool.tokens + input }, okb: gross - tax, tokens: input };
  };
  // The tape moves around the price of an untouched curve. A trade made in the demo moves the curve, and the tape after it moves with it.
  const START = { okb: 30n * OKB, tokens: CURVE_TOKENS };
  const seedOf = (token: XLayerToken): MarketSeed => ({ mint: token.address.toLowerCase(), createdAtMs: token.createdAtMs, venue: "CURVE", price: { quote: START.okb, base: START.tokens }, volatilityPpm: 12_000, sizeScale: 100_000_000n, anchored: true });
  const moved = (state: DemoXState, token: XLayerToken, atMs: number, priceE12: bigint): bigint => {
    const step = (state.steps.get(token.address.toLowerCase()) ?? []).findLast((s) => s.atMs <= atMs);
    return step ? (priceE12 * step.okb * START.tokens) / (step.tokens * START.okb) : priceE12;
  };
  const tapePrice = (state: DemoXState, token: XLayerToken, atMs: number, now: number): bigint => moved(state, token, atMs, priceAtE12(seedOf(token), atMs, now));
  const simTape = (state: DemoXState, token: XLayerToken, fromMs: number, toMs: number): SimTrade[] => {
    const own = (state.trades.get(token.address.toLowerCase()) ?? []).filter((t) => t.atMs >= fromMs && t.atMs <= toMs);
    const tape = simTrades(seedOf(token), fromMs, toMs, x.now()).map((t) => {
      const priceE12 = moved(state, token, t.atMs, t.priceE12);
      return { ...t, priceE12, base: priceE12 > 0n ? (t.quote * E12) / priceE12 : t.base, trader: simAddr(t.trader) };
    });
    return [...tape, ...own].sort((a, b) => a.atMs - b.atMs);
  };

  /* ─────────────── What the chain says: the curve, and the Portal's trades ─────────────── */

  const curveOf = (address: string): Promise<CurveState | null> => fresh(`curve:${address.toLowerCase()}`, 15_000, () => readCurve(ethCall, address));
  const portalLogs = () =>
    fresh("portal-logs", 20_000, async () => {
      const head = await chain!.blockNumber();
      return chain!.logs({ address: FLAP_XLAYER.portal, topics: [[...TRADE_TOPICS]], fromBlock: Math.max(head - LOG_BLOCKS, 0), toBlock: head });
    });
  const liveTrades = async (address: string): Promise<CurveTrade[] | null> => {
    try {
      return decodeTrades(await portalLogs(), address);
    } catch {
      return null;
    }
  };
  const asSim = (t: CurveTrade): SimTrade => ({ id: `${t.txHash ?? "tx"}:${t.logIndex ?? 0}`, atMs: t.atMs, side: t.side, quote: t.okb, base: t.tokens, priceE12: priceOf(t.okb, t.tokens), trader: t.trader, venue: "CURVE" });
  const liveQuote = async (side: TradeSide, address: string, input: bigint, from?: string): Promise<bigint> => {
    const request = quoteRequest(side, address, input);
    return decodeQuote(await call(request.to, request.data, from));
  };

  const tradeDto = (t: SimTrade, mine: string | null) => ({ id: t.id, at: iso(t.atMs), side: t.side, quote: t.quote.toString(), base: t.base.toString(), priceE12: t.priceE12.toString(), trader: t.trader, venue: t.venue, mine: mine !== null && t.trader.toLowerCase() === mine.toLowerCase(), simulated: demo !== null });

  /* ─────────────── Terminal ─────────────── */

  app.get(
    "/v1/x/tokens/:address/market",
    guard(async (request) => {
      const { address } = parse(Addr, request.params);
      const { interval } = parse(z.object({ interval: z.enum(["1m", "5m", "15m", "1h", "4h", "1d"]).default("5m") }), request.query);
      const token = await need(address);
      const now = x.now();
      const step = INTERVALS[interval as Interval];
      const from = Math.max(now - 240 * step, token.createdAtMs, now - 30 * 86_400_000);
      const head = { mint: token.address, available: true as const, interval, name: token.name, symbol: token.symbol, decimals: 18, quote: QUOTE, delayed: false };
      const changes = (last: bigint, at: (agoMs: number) => bigint | null) => {
        const one = (agoMs: number) => {
          const then = at(agoMs);
          return then === null || then === 0n ? null : Number(((last - then) * 1_000_000n) / then);
        };
        return { m5: one(300_000), h1: one(3_600_000), h4: one(14_400_000), h24: one(86_400_000) };
      };
      if (demo) {
        const pool = demo.pool(token.address);
        const totals = demo.totals(token.address);
        const trades = simTape(demo, token, from, now);
        const day = simTape(demo, token, now - 86_400_000, now);
        // The price is the curve's own: what the next small order pays, before tax.
        const last = priceOf(pool.okb, pool.tokens);
        const circulating = SUPPLY - pool.tokens - totals.burnedTokens;
        return {
          ...head,
          venue: "CURVE" as const,
          priceE12: last.toString(),
          changePpm: changes(last, (ago) => (now - ago < token.createdAtMs ? null : tapePrice(demo, token, now - ago, now))),
          volume24h: day.reduce((s, t) => s + t.quote, 0n).toString(),
          trades24h: day.length,
          liquidity: pool.okb.toString(),
          marketCap: ((last * circulating) / E12).toString(),
          fullyDiluted: ((last * (SUPPLY - totals.burnedTokens)) / E12).toString(),
          supply: { total: SUPPLY.toString(), burned: totals.burnedTokens.toString(), heldByDam: "0", circulating: circulating.toString() },
          migration: { progressBps: Number(((CURVE_TOKENS - pool.tokens) * 10_000n) / CURVE_TOKENS), migratedAt: null, venueAfter: "the exchange" },
          candles: toCandles(trades, step, from, now, tapePrice(demo, token, from, now)).map((c) => ({ t: iso(c.t), o: c.o.toString(), h: c.h.toString(), l: c.l.toString(), c: c.c.toString(), v: c.v.toString(), n: c.trades })),
          tax: { buyBps: token.taxBuyBps, sellBps: token.taxSellBps },
          note: "Simulated market tape and a simulated curve: generated so the terminal can be tried. It is not market data. The price is the curve's, before tax.",
          ...stamp(),
        };
      }
      const curve = await curveOf(address).catch(() => null);
      if (!curve) return { mint: token.address, available: false as const, reason: "X Layer did not answer, or Flap's Portal does not know this token, so the market could not be read. The token itself is not affected.", ...stamp() };
      const all = (await liveTrades(address)) ?? [];
      const trades = all.map(asSim).filter((t) => t.atMs >= from);
      // The price a small buy pays right now, from the Portal's own quote; the last trade's when no quote can be had.
      const probe = OKB / 100n;
      const quoted = curve.status === "TRADABLE" ? await liveQuote("BUY", address, probe).catch(() => null) : null;
      const last = quoted && quoted > 0n ? priceOf(probe, quoted) : (trades.at(-1)?.priceE12 ?? null);
      if (last === null) return { mint: token.address, available: false as const, reason: curve.status === "DEX" ? NOT_CONNECTED.dex : "No price could be read for this token: the Portal gave no quote and no trade was found in the blocks that are read.", ...stamp() };
      const facts = await x.facts(token).catch(() => null);
      const day = trades.filter((t) => t.atMs >= now - 86_400_000);
      const before = (ago: number) => [...trades].reverse().find((t) => t.atMs <= now - ago)?.priceE12 ?? null;
      const supply = facts?.supply ?? SUPPLY;
      return {
        ...head,
        venue: curve.status === "DEX" ? ("POOL" as const) : ("CURVE" as const),
        priceE12: last.toString(),
        changePpm: changes(last, before),
        volume24h: day.reduce((s, t) => s + t.quote, 0n).toString(),
        trades24h: day.length,
        liquidity: curve.status === "TRADABLE" ? curve.reserve.toString() : null,
        marketCap: ((last * curve.circulatingSupply) / E12).toString(),
        fullyDiluted: ((last * supply) / E12).toString(),
        supply: { total: supply.toString(), burned: (facts?.dead ?? 0n).toString(), heldByDam: "0", circulating: curve.circulatingSupply.toString() },
        migration: { progressBps: curve.progressBps ?? 0, migratedAt: null, venueAfter: "the exchange" },
        candles: trades.length ? toCandles(trades, step, Math.max(from, trades[0]!.atMs), now, trades[0]!.priceE12).map((c) => ({ t: iso(c.t), o: c.o.toString(), h: c.h.toString(), l: c.l.toString(), c: c.c.toString(), v: c.v.toString(), n: c.trades })) : [],
        tax: { buyBps: curve.buyTaxBps, sellBps: curve.sellTaxBps },
        note: `Read from Flap's Portal on X Layer. The price is what a 0.01 OKB buy pays per token, tax included. Trades, volume and changes cover the last ${LOG_BLOCKS.toLocaleString("en-US")} blocks only; a dash means there is no trade that far back.`,
        ...stamp(),
      };
    }),
  );

  app.get(
    "/v1/x/tokens/:address/trades",
    guard(async (request) => {
      const { address } = parse(Addr, request.params);
      const { limit, trader } = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), trader: Addr.shape.address.optional() }), request.query);
      const token = await need(address);
      const now = x.now();
      if (demo) return { mint: token.address, available: true, items: simTape(demo, token, now - 6 * 3_600_000, now).slice(-limit).reverse().map((t) => tradeDto(t, X_DEMO_WALLET)), ...stamp() };
      const trades = await liveTrades(address);
      if (trades === null) return { mint: token.address, available: false, reason: "The Portal's trade events could not be read from X Layer just now.", items: [], ...stamp() };
      return { mint: token.address, available: true, items: trades.slice(-limit).reverse().map((t) => tradeDto(asSim(t), trader ?? null)), ...stamp() };
    }),
  );

  const simHolderList = (state: DemoXState, token: XLayerToken) => {
    const pool = state.pool(token.address);
    const mine = state.holdings.get(token.address.toLowerCase()) ?? 0n;
    // The simulated holders share what has been sold and is not in the demo wallet, so the list still adds up to the supply.
    const all = simHolders({ mint: token.address.toLowerCase(), supply: SUPPLY - mine, burned: state.totals(token.address).burnedTokens, damHeld: 0n, poolBase: pool.tokens, pool: FLAP_XLAYER.portal, vault: null, creator: token.creator }).map((h) => (h.label === null ? { ...h, address: simAddr(h.address) } : h.label === "Burned" ? { ...h, address: DEAD_ADDRESS as string } : h));
    if (mine > 0n) all.push({ address: X_DEMO_WALLET, balance: mine, label: null, excluded: false });
    return all.sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : 0));
  };

  app.get(
    "/v1/x/tokens/:address/holders",
    guard(async (request) => {
      const { address } = parse(Addr, request.params);
      const token = await need(address);
      if (!demo) return { mint: token.address, available: false, reason: NOT_CONNECTED.holders, items: [], ...stamp() };
      const all = simHolderList(demo, token);
      const counted = all.filter((h) => !h.excluded);
      const total = counted.reduce((s, h) => s + h.balance, 0n);
      const share = (b: bigint) => (total === 0n ? 0 : Number((b * 10_000n) / total));
      const creator = all.find((h) => h.label === "Creator");
      return {
        mint: token.address,
        available: true,
        items: all.slice(0, 20).map((h) => ({ address: h.address, balance: h.balance.toString(), label: h.label === "Pool" ? "Flap's curve" : h.label, excluded: h.excluded, shareBps: h.excluded ? null : share(h.balance), you: h.address === X_DEMO_WALLET })),
        holders: all.length,
        top10ShareBps: share(counted.slice(0, 10).reduce((s, h) => s + h.balance, 0n)),
        creator: creator ? { address: creator.address, balance: creator.balance.toString(), shareBps: share(creator.balance) } : null,
        countedSupply: total.toString(),
        excluded: [
          { label: "Flap's curve", reason: "Tokens still on the curve have not been sold to anyone." },
          { label: "Burned", reason: "Burned tokens no longer exist for anyone." },
        ],
        rule: "Shares are of the supply that has been sold and not burned. No address is assumed to belong to anyone: only the creator's, which the launch transaction names, is labelled.",
        note: "Simulated holders: generated from the token's address. They are not holder data.",
        ...stamp(),
      };
    }),
  );

  const quoteDto = (q: XQuote, token: XLayerToken) => ({
    quoteId: q.id,
    mint: token.address,
    side: q.side,
    input: q.input.toString(),
    expectedOut: q.expectedOut.toString(),
    minOut: q.minOut.toString(),
    impactPpm: q.impactPpm,
    slippageBps: q.slippageBps,
    /** The token's tax on this order, already taken out of what is received. */
    tradeFee: q.tax.toString(),
    networkFee: null,
    taxBps: q.side === "BUY" ? token.taxBuyBps : token.taxSellBps,
    venue: "CURVE",
    fetchedAt: iso(q.fetchedAtMs),
    expiresAt: iso(q.expiresAtMs),
    simulated: demo !== null,
  });

  app.post(
    "/v1/x/tokens/:address/quote",
    guard(async (request) => {
      const { address } = parse(Addr, request.params);
      const body = parse(z.object({ side: z.enum(["BUY", "SELL"]), amount: Wei, slippageBps: z.coerce.number().int().min(1).max(5_000).default(100), from: Addr.shape.address.optional() }), request.body);
      const token = await need(address);
      const input = BigInt(body.amount);
      if (input <= 0n) throw new XError(400, "BAD_REQUEST", "The amount must be more than nothing.");
      const now = x.now();
      const base = { id: randomUUID(), token: token.address, side: body.side as TradeSide, input, slippageBps: body.slippageBps, fetchedAtMs: now, expiresAtMs: now + QUOTE_TTL_MS, result: null };
      if (demo) {
        const pool = demo.pool(token.address);
        if (body.side === "BUY" && pool.tokens === 0n) throw new XError(409, "NO_ROUTE", NOT_CONNECTED.dex);
        const fill = simFill(pool, token, body.side, input);
        const small = simFill(pool, token, body.side, input / 1_000n > 0n ? input / 1_000n : 1n);
        const smallIn = input / 1_000n > 0n ? input / 1_000n : 1n;
        const impact = small.out > 0n ? Number(1_000_000n - (fill.out * smallIn * 1_000_000n) / (small.out * input)) : null;
        const quote: XQuote = { ...base, expectedOut: fill.out, minOut: minOutput(fill.out, body.slippageBps), impactPpm: impact === null ? null : Math.max(impact, 0), tax: fill.tax };
        demo.quotes.set(quote.id, quote);
        return { ...quoteDto(quote, token), wallet: null };
      }
      // A real quote needs the trader's address: the Portal quotes as that sender, and a sell needs their allowance.
      if (!body.from) throw new XError(400, "NEED_WALLET", "Connect a wallet first: the Portal quotes an order for the address that will send it.");
      const curve = await curveOf(address).catch(() => null);
      if (!curve) throw new XError(502, "CHAIN_UNREADABLE", "X Layer did not answer, so no quote could be fetched. Nothing was sent.");
      if (curve.status !== "TRADABLE") throw new XError(409, "NO_ROUTE", curve.status === "DEX" ? NOT_CONNECTED.dex : "Flap's Portal is not trading this token right now.");
      if (!curve.quoteIsNative) throw new XError(409, "NO_ROUTE", "This token is not priced in OKB, and this page only trades OKB.");
      let expected: bigint;
      let reference: bigint | null = null;
      const smallIn = input / 100n;
      try {
        expected = await liveQuote(body.side, address, input, body.from);
        if (smallIn > 0n) reference = await liveQuote(body.side, address, smallIn, body.from).catch(() => null);
      } catch {
        throw new XError(409, "NO_QUOTE", "The Portal gave no quote for this order. It may be larger than the curve allows, or more than the wallet holds. Nothing was sent.");
      }
      const minOut = minOutput(expected, body.slippageBps);
      let allowance = 0n;
      if (body.side === "SELL") {
        const raw = await call(token.address, encodeFunctionData({ abi: ERC20_ABI, functionName: "allowance", args: [body.from as Address, FLAP_XLAYER.portal] })).catch(() => "0x" as Hex);
        allowance = raw === "0x" ? 0n : decodeFunctionResult({ abi: ERC20_ABI, functionName: "allowance", data: raw });
      }
      const txs = tradeTransactions({ side: body.side, token: address, inputAmount: input, minOutputAmount: minOut, allowance });
      const impact = reference && reference > 0n ? Number(1_000_000n - (expected * smallIn * 1_000_000n) / (reference * input)) : null;
      const quote: XQuote = { ...base, expectedOut: expected, minOut, impactPpm: impact === null ? null : Math.max(impact, 0), tax: 0n };
      const tx = (t: { to: string; data: string; value: bigint }) => ({ to: t.to, data: t.data, value: t.value.toString() });
      return { ...quoteDto({ ...quote }, { ...token, taxBuyBps: curve.buyTaxBps, taxSellBps: curve.sellTaxBps }), tradeFee: null, wallet: { chainId: XLAYER.id, approve: txs.approve ? tx(txs.approve) : null, swap: tx(txs.swap) } };
    }),
  );

  app.post(
    "/v1/x/demo/trade",
    guard(async (request) => {
      const { quoteId } = parse(z.object({ quoteId: z.string().uuid() }), request.body);
      const state = sim();
      return state.serial(async () => {
        const quote = state.quotes.get(quoteId);
        if (!quote) throw new XError(404, "UNKNOWN_QUOTE", "This quote is not known. Ask for a new one.");
        if (quote.result) return { ...quote.result, repeated: true };
        const now = x.now();
        if (now >= quote.expiresAtMs) throw new XError(409, "QUOTE_EXPIRED", "The quote has expired. Nothing was traded; ask for a fresh one.");
        const token = await need(quote.token);
        const key = token.address.toLowerCase();
        const pool = state.pool(key);
        const fill = simFill(pool, token, quote.side, quote.input);
        if (fill.out < quote.minOut) throw new XError(409, "PRICE_MOVED", "The price moved past your minimum since the quote. Nothing was traded.");
        const held = state.holdings.get(key) ?? 0n;
        if (quote.side === "BUY" && state.walletOkb < quote.input) throw new XError(409, "INSUFFICIENT_FUNDS", "The simulated wallet does not hold enough OKB for this order.");
        if (quote.side === "SELL" && held < quote.input) throw new XError(409, "INSUFFICIENT_FUNDS", "The simulated wallet does not hold that many tokens.");
        state.pools.set(key, fill.after);
        state.steps.set(key, [...(state.steps.get(key) ?? []), { atMs: now, ...fill.after }]);
        // The tax of this trade is divided the way the token's contracts would divide it: 40% burned, 40% to liquidity, 20% to The Big DAM.
        const parts = splitTax(fill.tax);
        const totals = state.totals(key);
        totals.tax += fill.tax;
        totals.bigDamOkb += parts.bigDam;
        totals.liquidityOkb += parts.liquidity;
        totals.burnedTokens += fill.after.okb > 0n ? (parts.burn * fill.after.tokens) / fill.after.okb : 0n;
        if (quote.side === "BUY") {
          state.walletOkb -= quote.input;
          state.holdings.set(key, held + fill.out);
        } else {
          state.walletOkb += fill.out;
          state.holdings.set(key, held - quote.input);
        }
        state.trades.set(key, [...(state.trades.get(key) ?? []), { id: `demo-trade-${quote.id}`, atMs: now, side: quote.side, quote: fill.okb, base: fill.tokens, priceE12: priceOf(fill.okb, fill.tokens), trader: X_DEMO_WALLET, venue: "CURVE" }]);
        quote.result = { status: "SIMULATED", tradeId: `demo-trade-${quote.id}`, mint: token.address, side: quote.side, input: quote.input.toString(), received: fill.out.toString(), minOut: quote.minOut.toString(), tax: fill.tax.toString(), at: iso(now), signature: null, note: "Simulated in the demo wallet. No transaction exists, so there is nothing to look up.", simulated: true };
        return { ...quote.result, repeated: false };
      });
    }),
  );

  app.get(
    "/v1/x/demo/wallet",
    guard(async () => {
      const state = sim();
      const tokens = await x.store.list();
      const holdings = [...state.holdings.entries()]
        .filter(([, balance]) => balance > 0n)
        .map(([address, balance]) => {
          const token = tokens.find((t) => t.address.toLowerCase() === address);
          const pool = state.pool(address);
          return { mint: token?.address ?? address, name: token?.name ?? null, symbol: token?.symbol ?? null, decimals: 18, balance: balance.toString(), valueQuote: pool.tokens > 0n ? ((balance * pool.okb) / pool.tokens).toString() : null };
        });
      const rewards = [...state.rewards.entries()].map(([address, book]) => ({ mint: tokens.find((t) => t.address.toLowerCase() === address)?.address ?? address, symbol: tokens.find((t) => t.address.toLowerCase() === address)?.symbol ?? null, ...Object.fromEntries(Object.entries(book.account(X_DEMO_WALLET)).map(([k, v]) => [k, v.toString()])) }));
      return { address: X_DEMO_WALLET, label: "Simulated wallet", sol: state.walletOkb.toString(), holdings, created: tokens.filter((t) => t.simulated && t.creator.toLowerCase() === X_DEMO_CREATOR).map((t) => ({ mint: t.address, name: t.name, symbol: t.symbol, stage: "ACTIVE" })), rewards, note: "A simulated wallet that exists only in this demo. It holds no key and can sign nothing.", ...stamp() };
    }),
  );

  /* ─────────────── Intelligence ─────────────── */

  const LADDER = [OKB / 100n, OKB / 10n, OKB / 2n, OKB, 5n * OKB];
  const REFERENCE = OKB / 2n;
  const HEALTH = { fullDepthOrders: 200, zeroImpactPpm: 100_000, minMeasurements: 1, windowMs: 3_600_000, weights: { depth: 50, impact: 50, stability: 0 } };

  app.get(
    "/v1/x/tokens/:address/intelligence",
    guard(async (request) => {
      const { address } = parse(Addr, request.params);
      const token = await need(address);
      const now = x.now();
      let reserve: bigint | null = null;
      let status: string | null = null;
      let progressBps: number | null = null;
      let buyOut: (size: bigint) => Promise<bigint | null>;
      if (demo) {
        const pool = demo.pool(token.address);
        reserve = pool.okb;
        status = "TRADABLE";
        progressBps = Number(((CURVE_TOKENS - pool.tokens) * 10_000n) / CURVE_TOKENS);
        buyOut = async (size) => simFill(pool, token, "BUY", size).out;
      } else {
        const curve = await curveOf(address).catch(() => null);
        reserve = curve?.reserve ?? null;
        status = curve?.status ?? null;
        progressBps = curve?.progressBps ?? null;
        buyOut = async (size) => (curve?.status === "TRADABLE" ? liveQuote("BUY", address, size).catch(() => null) : null);
      }
      const outs = await Promise.all(LADDER.map(buyOut));
      const smallest = outs[0] && outs[0] > 0n ? { size: LADDER[0]!, out: outs[0] } : null;
      const impactOf = (size: bigint, out: bigint | null) => (smallest && out && out > 0n ? Math.max(0, Number(1_000_000n - (out * smallest.size * 1_000_000n) / (smallest.out * size))) : null);
      const depth = LADDER.map((size, i) => ({ order: size.toString(), impactPpm: i === 0 ? (smallest ? 0 : null) : impactOf(size, outs[i] ?? null), expectedOut: str(outs[i] ?? null), tradeFee: null }));
      const referenceOut = await buyOut(REFERENCE);
      const referenceImpact = impactOf(REFERENCE, referenceOut);
      let health: HealthScore = { status: "INSUFFICIENT_DATA", score: null, parts: [], reason: status === "DEX" ? "The token has moved to the exchange, and its pool there is not read by this API." : "The curve could not be read, so there is nothing to score.", measurements: 0, newestAtMs: null };
      if (reserve !== null && referenceImpact !== null) {
        const reserves: PoolReserves = { quote: reserve, base: 1n, feeBps: 0, lpSupply: 1n };
        health = healthScore({ pool: { address: "curve", reserves }, observations: [{ atMs: now, pool: "curve", order: REFERENCE, impactPpm: referenceImpact, source: demo ? "simulated curve" : "Flap Portal quote" }], nowMs: now, referenceOrder: REFERENCE, params: HEALTH });
        health = { ...health, parts: health.parts.filter((p) => p.max > 0), reason: "From one reading of Flap's curve, taken now: its depth, and what a 0.5 OKB buy does to the price." };
      }
      const facts = await x.facts(token).catch(() => null);
      return {
        mint: token.address,
        health: { ...health, newestAt: health.newestAtMs === null ? null : iso(health.newestAtMs), ageSeconds: health.newestAtMs === null ? null : 0, stale: false, disclaimer: "The score describes liquidity as measured. It is not a statement about safety, and says nothing about price. Stability over time is not scored on X Layer: that needs stored measurements, which do not exist yet." },
        depth,
        depthSource: demo ? "The simulated curve as it stands now, against the price of a 0.01 OKB buy. Tax is inside every figure." : "Quotes from Flap's Portal, read now, against the price of a 0.01 OKB buy. Tax and the Portal's fee are inside every quote.",
        curve: { status, reserve: str(reserve), progressBps },
        tax: {
          buyBps: facts?.taxRate?.buy ?? token.taxBuyBps,
          sellBps: facts?.taxRate?.sell ?? token.taxSellBps,
          flapFeeBps: facts?.split?.flapFeeBps ?? null,
          paidToBigDam: str(facts?.sentToReceiver ?? null),
          addedAsLiquidity: str(facts?.liquidityQuote ?? null),
          burnedTokens: str(facts?.dead ?? null),
          receiverIsBigDam: facts?.receiver && x.bigDam ? facts.receiver.toLowerCase() === x.bigDam.toLowerCase() : null,
        },
        engine: "On X Layer there is no buyback engine of DAM's to explain: the tax is divided by the token's own contracts, on their own schedule, in the shares fixed at launch.",
        ...stamp(),
      };
    }),
  );

  app.post(
    "/v1/x/simulate",
    guard(async (request) => {
      const b = parse(z.object({ volume: Wei, taxBps: z.coerce.number().int().min(0).max(1_000), flapFeeBps: z.coerce.number().int().min(0).max(10_000).default(0) }), request.body);
      const r = simulateTax({ volume: BigInt(b.volume), taxBps: b.taxBps, flapFeeBps: b.flapFeeBps });
      return { tax: r.tax.toString(), flapFee: r.flapFee.toString(), burn: r.burn.toString(), liquidity: r.liquidity.toString(), bigDam: r.bigDam.toString(), reconciles: r.reconciles, split: DAM_SPLIT, note: "A calculation only. Flap's fee is Flap's to set: the figure used here is the one you entered.", simulated: true };
    }),
  );

  /* ─────────────── Explorer ─────────────── */

  app.get(
    "/v1/x/explorer",
    guard(async (request) => {
      const { q } = parse(z.object({ q: z.string().trim().max(120).optional() }), request.query);
      const needle = (q ?? "").toLowerCase();
      const all = (await x.store.list()).sort((a, b) => b.createdAtMs - a.createdAtMs);
      const items = needle ? all.filter((t) => t.address.toLowerCase() === needle || t.txHash.toLowerCase() === needle || t.creator.toLowerCase() === needle || t.name.toLowerCase().includes(needle) || t.symbol.toLowerCase() === needle.replace(/^\$/, "")) : all;
      const exact = needle ? (all.find((t) => t.address.toLowerCase() === needle) ? "TOKEN" : all.find((t) => t.txHash.toLowerCase() === needle) ? "TRANSACTION" : all.find((t) => t.creator.toLowerCase() === needle) ? "CREATOR" : items.length ? "NAME" : "NONE") : null;
      return { query: q ?? "", match: exact, items: items.slice(0, 100).map((t) => ({ kind: "LAUNCH", title: "Launched with the DAM split", address: t.address, name: t.name, symbol: t.symbol, creator: t.creator, txHash: t.simulated ? null : t.txHash, simRef: t.simulated ? t.txHash : null, at: iso(t.createdAtMs), taxBuyBps: t.taxBuyBps, taxSellBps: t.taxSellBps, firstBuyWei: t.firstBuyWei, simulated: t.simulated })), total: items.length, ...stamp() };
    }),
  );

  /* ─────────────── Shield ─────────────── */

  const termsOf = (token: XLayerToken): LaunchTerms => ({
    version: 1,
    purpose: "LAUNCH_TERMS",
    network: demo ? "simulation" : `xlayer-${XLAYER.id}`,
    programId: FLAP_XLAYER.portal,
    mint: token.address,
    creator: token.creator,
    recipients: [
      { role: "BIG_DAM", address: x.bigDam ?? "", shareBps: DAM_SPLIT.bigDamBps },
      { role: "BURN", address: DEAD_ADDRESS, shareBps: DAM_SPLIT.burnBps },
      { role: "LIQUIDITY", address: DEAD_ADDRESS, shareBps: DAM_SPLIT.liquidityBps },
    ],
    ruleVersion: RULE_VERSION,
    nonce: `launch:${token.address.toLowerCase()}`,
    issuedAt: iso(token.createdAtMs),
    expiresAt: iso(token.createdAtMs + 600_000),
  });

  app.get(
    "/v1/x/shield/:query",
    guard(async (request) => {
      const { query } = parse(z.object({ query: z.string().trim().regex(/^0x[0-9a-fA-F]{40}$|^0x[0-9a-fA-F]{64}$|^sim-[0-9a-f]{1,64}$/) }), request.params);
      const { tamper } = parse(z.object({ tamper: z.enum(["recipient", "split", "network"]).optional() }), request.query);
      const token = query.length === 42 ? await x.store.get(query) : await x.store.byHash(query.toLowerCase());
      if (!token) throw new XError(404, "NOT_FOUND", "No DAM launch with this address or transaction.");
      // What the token's own contracts say right now, set against what a DAM launch is. This needs no key.
      // A simulated token has no contracts to ask, so in the demo this answer is "unknown", never "yes".
      const facts = demo ? null : await x.facts(token).catch(() => null);
      const readable = facts !== null && !factsAreEmpty(facts);
      const receiverOk = readable && facts.receiver && x.bigDam ? facts.receiver.toLowerCase() === x.bigDam.toLowerCase() : null;
      const splitOk = readable && facts.split ? facts.split.bigDamBps === DAM_SPLIT.bigDamBps && facts.split.burnBps === DAM_SPLIT.burnBps && facts.split.liquidityBps === DAM_SPLIT.liquidityBps : null;
      const differences = [...(receiverOk === false ? [`The tax's receiver is now ${facts!.receiver}, not The Big DAM.`] : []), ...(splitOk === false ? ["The split in force is not the DAM split."] : [])];
      const chainMatches = receiverOk === false || splitOk === false ? false : receiverOk === true && splitOk === true ? true : null;
      const common = { mint: token.address, name: token.name, symbol: token.symbol, launchTx: token.simulated ? null : token.txHash, chain: { receiverIsBigDam: receiverOk, splitIsDam: splitOk, matches: chainMatches, differences }, enforcement: ENFORCEMENT, enforcementLabel: "Off-chain attestation", enforcementNote: "Nothing on the chain checks this signature. The split it describes is carried out by Flap's contracts, whatever the signature says.", ...stamp() };
      if (!demo) return { ...common, available: false as const, reason: NOT_CONNECTED.shield };
      let attestation = demo.attestations.get(token.address.toLowerCase());
      if (!attestation) {
        const terms = termsOf(token);
        attestation = attest(terms, demo.shield.secretKey, demo.shield.key.keyId);
        demo.attestations.set(token.address.toLowerCase(), attestation);
        demo.nonces.use(terms.nonce);
      }
      const shown: Attestation = structuredClone(attestation);
      if (tamper && shown.terms.purpose === "LAUNCH_TERMS") {
        if (tamper === "recipient") shown.terms.recipients.find((r) => r.role === "BIG_DAM")!.address = "0x00000000000000000000000000000000000bad01";
        if (tamper === "split") shown.terms.recipients = shown.terms.recipients.map((r) => ({ ...r, shareBps: r.role === "BIG_DAM" ? 6_000 : 2_000 }));
        if (tamper === "network") shown.terms.network = "xlayer-196";
      }
      const v = verify(shown, [demo.shield.key], { nowMs: x.now(), expect: { network: "simulation", programId: FLAP_XLAYER.portal, purpose: "LAUNCH_TERMS" }, isUsed: demo.nonces.isUsed });
      // The signed terms against a DAM launch as this site defines it.
      const signed = shown.terms.purpose === "LAUNCH_TERMS" ? shown.terms : null;
      const termsOk = signed !== null && signed.network === "simulation" && signed.recipients.find((r) => r.role === "BIG_DAM")?.address === x.bigDam && signed.recipients.find((r) => r.role === "BIG_DAM")?.shareBps === DAM_SPLIT.bigDamBps && signed.recipients.find((r) => r.role === "BURN")?.shareBps === DAM_SPLIT.burnBps;
      let text: string | null = null;
      try {
        text = canonical(shown.terms);
      } catch {
        text = null;
      }
      return {
        ...common,
        available: true as const,
        tampered: tamper ?? null,
        attestation: shown,
        signedText: text,
        key: { keyId: demo.shield.key.keyId, label: demo.shield.key.label, test: true, algorithm: ALGORITHM, standard: STANDARD, publicKey: demo.shield.key.publicKey },
        checks: { signatureValid: v.signatureValid, keyValidAtIssue: v.keyValidAtIssue, validAsRecord: v.validAsRecord, setupMatches: termsOk && chainMatches !== false, enforcedOnChain: false },
        expired: v.expired,
        usableForNewLaunch: v.acceptableForNewAction,
        problems: v.problems,
        differences: [...differences, ...(termsOk ? [] : ["The signed terms are not the ones this token was launched with: the receiver, a share or the network differs."])],
        note: "Signed with a test key in the local demo. It shows how the check works and proves nothing about a real launch.",
      };
    }),
  );

  /* ─────────────── Rewards (demo only) ─────────────── */

  const rewardDto = (book: RewardBook | null, token: XLayerToken) => {
    const view = book?.view();
    const account = book?.account(X_DEMO_WALLET);
    return {
      mint: token.address,
      available: true,
      enabled: view?.enabled ?? false,
      source: "A separate simulated reward pot, in OKB. No tax and no part of the DAM split pays into it.",
      funded: (view?.funded ?? 0n).toString(),
      paid: (view?.paid ?? 0n).toString(),
      balance: (view?.balance ?? 0n).toString(),
      periods: (view?.periods ?? []).map((p) => ({ id: p.id, pot: p.pot.toString(), start: iso(p.startMs), end: iso(p.endMs), snapshotAt: iso(p.snapshotAtMs), rule: p.rule, excluded: p.excluded, eligibleTotal: p.eligibleTotal.toString(), holders: p.entitlements.length, remainder: p.remainder.toString(), top: p.entitlements.slice(0, 5).map((e) => ({ holder: e.holder, balance: e.balance.toString(), amount: e.amount.toString() })), yours: p.entitlements.find((e) => e.holder === X_DEMO_WALLET)?.amount.toString() ?? null })),
      claims: (view?.claims ?? []).map((c) => ({ id: c.id, periodId: c.periodId, holder: c.holder, amount: c.amount.toString(), at: iso(c.atMs), simulated: true })),
      you: { address: X_DEMO_WALLET, earned: (account?.earned ?? 0n).toString(), paid: (account?.paid ?? 0n).toString(), available: (account?.available ?? 0n).toString() },
      ...stamp(),
    };
  };

  app.get(
    "/v1/x/tokens/:address/rewards",
    guard(async (request) => {
      const { address } = parse(Addr, request.params);
      const token = await need(address);
      if (!demo) return { mint: token.address, available: false, enabled: false, reason: NOT_CONNECTED.rewards, ...stamp() };
      return rewardDto(demo.rewards.get(token.address.toLowerCase()) ?? null, token);
    }),
  );

  app.post(
    "/v1/x/demo/tokens/:address/rewards/fund",
    guard(async (request) => {
      const { address } = parse(Addr, request.params);
      const { okb } = parse(z.object({ okb: z.coerce.number().int().min(1).max(1_000).default(1) }), request.body ?? {});
      const state = sim();
      const token = await need(address);
      const key = token.address.toLowerCase();
      const book = state.rewards.get(key) ?? new RewardBook(token.address, true);
      state.rewards.set(key, book);
      const pot = BigInt(okb) * OKB;
      await book.fund(pot);
      const holders = simHolderList(state, token);
      const now = x.now();
      await book.settle({ id: `period-${book.view().periods.length + 1}`, source: "Simulated reward pot", pot, startMs: now - 7 * 86_400_000, endMs: now, snapshotAtMs: now, holdings: holders.map((h) => ({ holder: h.address, balance: h.balance })), excluded: holders.filter((h) => h.excluded).map((h) => ({ address: h.address, reason: h.label === "Pool" ? "Flap's curve" : (h.label ?? "Excluded") })) });
      return rewardDto(book, token);
    }),
  );

  app.post(
    "/v1/x/demo/tokens/:address/rewards/claim",
    guard(async (request) => {
      const { address } = parse(Addr, request.params);
      const body = parse(z.object({ periodId: z.string().max(64), holder: z.string().max(64).optional(), recipient: z.string().max(64).optional() }), request.body);
      const state = sim();
      const token = await need(address);
      const book = state.rewards.get(token.address.toLowerCase());
      if (!book) throw new XError(409, "REWARDS_OFF", CLAIM_ERROR_TEXT.REWARDS_OFF);
      const holder = body.holder ?? X_DEMO_WALLET;
      const result = await book.claim({ periodId: body.periodId, holder, recipient: body.recipient ?? holder, recipientVerified: holder === X_DEMO_WALLET, atMs: x.now() });
      if (!result.ok) throw new XError(409, result.error, result.message);
      if (!result.receipt.repeated) state.walletOkb += result.receipt.amount;
      return { receipt: { id: result.receipt.id, periodId: result.receipt.periodId, holder: result.receipt.holder, amount: result.receipt.amount.toString(), at: iso(result.receipt.atMs), repeated: result.receipt.repeated, signature: null, simulated: true }, rewards: rewardDto(book, token) };
    }),
  );

  /* ─────────────── Connect ─────────────── */

  const EXAMPLES = [
    { id: "unlisted", label: "A token with the DAM split that is not listed yet", address: "0x51a7ed0000000000000000000000000000ee7777" },
    { id: "other-split", label: "A Flap token with another split", address: "0x51a7ed0000000000000000000000000000ff7777" },
    { id: "not-flap", label: "An address that is not a Flap tax token", address: "0x51a7ed0000000000000000000000000000000001" },
  ];
  const exampleFacts = (address: string): TokenFacts | null => {
    const base: TokenFacts = { supply: SUPPLY, dead: 0n, state: "BONDING_CURVE", taxRate: { buy: 300, sell: 300 }, processor: "0x51a7ed00000000000000000000000000000000aa" as Address, receiver: (x.bigDam ?? DEAD_ADDRESS) as Address, split: { bigDamBps: 2_000, burnBps: 4_000, liquidityBps: 4_000, dividendBps: 0, flapFeeBps: 0, paidInOkb: true }, sentToReceiver: 0n, waitingForReceiver: 0n, liquidityQuote: 0n, liquidityTokens: 0n, waitingForLiquidity: 0n };
    if (address === EXAMPLES[0]!.address) return base;
    if (address === EXAMPLES[1]!.address) return { ...base, receiver: "0x51a7ed00000000000000000000000000000000bb" as Address, split: { ...base.split!, bigDamBps: 10_000, burnBps: 0, liquidityBps: 0 } };
    return null;
  };

  app.get(
    "/v1/x/connect/examples",
    guard(async () => ({ items: demo ? EXAMPLES : [], ...stamp() })),
  );

  app.get(
    "/v1/x/connect/:address",
    guard(async (request) => {
      const { address } = parse(Addr, request.params);
      const listed = await x.store.get(address);
      const answer = (status: "LISTED" | "ELIGIBLE" | "READ_ONLY" | "UNSUPPORTED", label: string, reasons: string[], next: string | null, facts: TokenFacts | null) => ({ mint: address, status, label, reasons, next, token: { name: listed?.name ?? null, symbol: listed?.symbol ?? null, taxBuyBps: facts?.taxRate?.buy ?? listed?.taxBuyBps ?? null, taxSellBps: facts?.taxRate?.sell ?? listed?.taxSellBps ?? null, receiver: facts?.receiver ?? null, split: facts?.split ?? null }, consequences: ["Looking changes nothing. This page asks for no wallet.", "A token's tax, split and receiver are written in when Flap creates it. DAM.FUN cannot change them for any token, listed or not, and does not take over anyone's fees."], ...stamp() });
      if (listed) return answer("LISTED", "Listed", ["This token was launched with the DAM split and is listed here."], null, null);
      const facts = demo ? exampleFacts(address.toLowerCase()) : chain ? await readTokenFacts(ethCall, address).catch(() => null) : null;
      if (!facts || factsAreEmpty(facts) || !facts.processor) return answer("UNSUPPORTED", "Unsupported", ["Nothing at this address answered as a Flap tax token on X Layer. That could not be read is not taken as anything else."], null, facts);
      if (!facts.split || !facts.receiver) return answer("READ_ONLY", "Read only", ["A Flap tax token, but its split or its receiver could not be read. That is not treated as a match."], null, facts);
      const isDam = facts.split.bigDamBps === DAM_SPLIT.bigDamBps && facts.split.burnBps === DAM_SPLIT.burnBps && facts.split.liquidityBps === DAM_SPLIT.liquidityBps && !!x.bigDam && facts.receiver.toLowerCase() === x.bigDam.toLowerCase();
      if (isDam) return answer("ELIGIBLE", "Eligible", ["Its contracts report the DAM split, with The Big DAM as the receiver, but it is not listed here."], "Paste the transaction that created it below. The site reads that transaction from X Layer and lists the token if it is a DAM launch.", facts);
      return answer("READ_ONLY", "Read only", ["A Flap tax token with another split or another receiver than DAM's.", "The split is written into a token when it is created and cannot be changed, so it cannot become a DAM token. Only tokens launched with the DAM split are listed."], null, facts);
    }),
  );
}
