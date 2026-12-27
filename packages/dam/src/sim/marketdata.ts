import { PRICE_SCALE } from "../intelligence";

/**
 * The simulated market tape of the local demo: trades, candles, holders and the figures a
 * terminal shows. It exists so the terminal can be built and tested without a trade indexer.
 *
 * Everything is a pure function of the token's mint and a time: the same minute always holds
 * the same trades with the same ids, whenever and however often it is asked for, so reloading
 * never duplicates a trade and two readers always agree. None of it is market data.
 */

const SLOT_MS = 60_000;
const PPM = 1_000_000;

/** FNV-1a over a string, then mixed with two integers. Good enough to scatter test data; not cryptography. */
function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
function mix(seed: number, a: number, b = 0): number {
  let h = (seed ^ Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

export interface MarketSeed {
  mint: string;
  createdAtMs: number;
  /** CURVE: still on the bonding curve. POOL: migrated. NONE: nowhere to trade. */
  venue: "CURVE" | "POOL" | "NONE";
  /** The price the tape moves around: quote per base, as a fraction. */
  price: { quote: bigint; base: bigint };
  volatilityPpm: number;
  /** Multiplies every trade's size. The sizes are made for a 9-decimal quote coin; an 18-decimal one needs larger numbers. */
  sizeScale?: bigint;
  /** The climb along the curve is over early in the token's life, and from then on the tape moves around `price`. For a curve whose own price is known, so the tape and the curve agree. */
  anchored?: boolean;
}

export interface SimTrade {
  /** Stable for a mint, a minute and a position in it. */
  id: string;
  atMs: number;
  side: "BUY" | "SELL";
  quote: bigint;
  base: bigint;
  priceE12: bigint;
  trader: string;
  venue: "CURVE" | "POOL";
}

export interface Candle {
  /** Start of the bucket, epoch milliseconds. */
  t: number;
  o: bigint;
  h: bigint;
  l: bigint;
  c: bigint;
  /** Quote volume in the bucket. */
  v: bigint;
  trades: number;
}

export interface Migration {
  /** When the token left the bonding curve. Null: it has not. */
  migratedAtMs: number | null;
  /** Progress along the curve toward migration, basis points. 10,000 once migrated. */
  progressBps: number;
}

export function migrationOf(seed: MarketSeed, nowMs: number): Migration {
  const s = seedOf(seed.mint);
  if (seed.venue === "POOL") {
    const age = Math.max(nowMs - seed.createdAtMs, SLOT_MS);
    const curve = Math.min(Math.floor(age / 3), 6 * 3_600_000);
    return { migratedAtMs: Math.floor((seed.createdAtMs + curve) / SLOT_MS) * SLOT_MS, progressBps: 10_000 };
  }
  return { migratedAtMs: null, progressBps: seed.venue === "CURVE" ? 3_500 + (mix(s, 77) % 5_500) : 0 };
}

/** Smooth noise in [-1e6, 1e6] at a slot: five octaves of interpolated lattice values. */
function noisePpm(s: number, slot: number): number {
  const periods = [1, 5, 30, 180, 720];
  const weights = [1, 2, 3, 4, 5];
  let total = 0;
  periods.forEach((period, octave) => {
    const node = Math.floor(slot / period);
    const frac = (slot - node * period) / period;
    const a = (mix(s, node, octave + 1) % (2 * PPM + 1)) - PPM;
    const b = (mix(s, node + 1, octave + 1) % (2 * PPM + 1)) - PPM;
    total += (a + (b - a) * frac) * weights[octave]!;
  });
  return Math.round(total / 15);
}

/** The tape's price in a given minute, times 10^12. */
export function priceAtE12(seed: MarketSeed, atMs: number, nowMs: number): bigint {
  const s = seedOf(seed.mint);
  const slot = Math.floor(atMs / SLOT_MS);
  const reference = (seed.price.quote * PRICE_SCALE) / seed.price.base;
  // The swing is one and a half times the measured volatility, and never less than half a percent.
  const amplitude = Math.max(5_000, Math.round(seed.volatilityPpm * 1.5));
  let factor = PPM + Math.round((noisePpm(s, slot) * amplitude) / PPM);
  // On the curve the price climbs toward the price it migrates at.
  const { migratedAtMs, progressBps } = migrationOf(seed.anchored ? { ...seed, venue: "POOL" } : seed, nowMs);
  const curveEnd = migratedAtMs ?? nowMs;
  if (atMs < curveEnd) {
    const span = Math.max(curveEnd - seed.createdAtMs, SLOT_MS);
    const done = Math.max(0, Math.min(1, (atMs - seed.createdAtMs) / span)) * (migratedAtMs ? 1 : progressBps / 10_000);
    factor = Math.round((factor * (300_000 + 700_000 * done)) / PPM);
  }
  return (reference * BigInt(Math.max(factor, 1))) / BigInt(PPM);
}

const TRADERS = 37;
/** The simulated address of one of the tape's traders. Starts with "Sim". */
export function simTrader(mint: string, index: number): string {
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const s = seedOf(`${mint}:trader:${index}`);
  let out = "Sim";
  for (let i = 0; i < 40; i++) out += B58[mix(s, i, 7) % 58];
  return out;
}

/** Every simulated trade in [fromMs, toMs), oldest first. Nothing before the token existed, nothing in the future. */
export function simTrades(seed: MarketSeed, fromMs: number, toMs: number, nowMs: number): SimTrade[] {
  if (seed.venue === "NONE") return [];
  const s = seedOf(seed.mint);
  const { migratedAtMs } = migrationOf(seed, nowMs);
  const first = Math.max(Math.ceil(fromMs / SLOT_MS), Math.ceil(seed.createdAtMs / SLOT_MS));
  const last = Math.floor((Math.min(toMs, nowMs) - 1) / SLOT_MS);
  const out: SimTrade[] = [];
  for (let slot = first; slot <= last; slot++) {
    const count = [0, 0, 1, 1, 1, 2][mix(s, slot, 11) % 6]!;
    if (count === 0) continue;
    const slotMs = slot * SLOT_MS;
    const price = priceAtE12(seed, slotMs, nowMs);
    const rising = noisePpm(s, slot + 1) >= noisePpm(s, slot);
    for (let n = 0; n < count; n++) {
      const h = mix(s, slot, 100 + n);
      const atMs = slotMs + 3_000 + (h % 50) * 1_000 + n * 2_000;
      if (atMs >= Math.min(toMs, nowMs) || atMs < fromMs) continue;
      // 0.02 to about 10 quote units, small orders far more common than large ones.
      const quote = (20_000_000n * BigInt(1 << (mix(s, slot, 200 + n) % 9)) + BigInt(h % 19_000_000)) * (seed.sizeScale ?? 1n);
      const side = (h >>> 8) % 100 < (rising ? 62 : 38) ? "BUY" : "SELL";
      out.push({ id: `sim-trade-${seed.mint.slice(3, 11)}-${slot}-${n}`, atMs, side, quote, base: (quote * PRICE_SCALE) / price, priceE12: price, trader: simTrader(seed.mint, (h >>> 4) % TRADERS), venue: migratedAtMs !== null && atMs >= migratedAtMs ? "POOL" : "CURVE" });
    }
  }
  return out;
}

export const INTERVALS = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 } as const;
export type Interval = keyof typeof INTERVALS;

/** Buckets trades into candles. A bucket with no trade repeats the last close and has no volume. */
export function toCandles(trades: SimTrade[], intervalMs: number, fromMs: number, toMs: number, openE12: bigint): Candle[] {
  const start = Math.floor(fromMs / intervalMs) * intervalMs;
  const out: Candle[] = [];
  let close = openE12;
  let i = 0;
  const sorted = [...trades].sort((a, b) => a.atMs - b.atMs);
  while (i < sorted.length && sorted[i]!.atMs < start) i++;
  for (let t = start; t < toMs; t += intervalMs) {
    const candle: Candle = { t, o: close, h: close, l: close, c: close, v: 0n, trades: 0 };
    while (i < sorted.length && sorted[i]!.atMs < t + intervalMs) {
      const trade = sorted[i++]!;
      if (candle.trades === 0) candle.o = trade.priceE12;
      if (trade.priceE12 > candle.h || candle.trades === 0) candle.h = candle.trades === 0 ? trade.priceE12 : trade.priceE12 > candle.h ? trade.priceE12 : candle.h;
      if (trade.priceE12 < candle.l || candle.trades === 0) candle.l = candle.trades === 0 ? trade.priceE12 : trade.priceE12 < candle.l ? trade.priceE12 : candle.l;
      candle.c = trade.priceE12;
      candle.v += trade.quote;
      candle.trades += 1;
    }
    close = candle.c;
    out.push(candle);
  }
  return out;
}

export interface SimHolder {
  address: string;
  balance: bigint;
  /** Why this address is what it is, when that is known. Never a guess about who owns a wallet. */
  label: "Pool" | "Burned" | "This token's dam" | "Creator" | null;
  /** True when the address is left out of the holder shares, with the reason in `label`. */
  excluded: boolean;
}

/**
 * A simulated holder list that adds up to the supply: the pool, what was burned, what the dam
 * holds, the creator's verifiable balance, and thirty other addresses sharing the rest.
 */
export function simHolders(input: { mint: string; supply: bigint; burned: bigint; damHeld: bigint; poolBase: bigint; pool: string | null; vault: string | null; creator: string }): SimHolder[] {
  const s = seedOf(input.mint);
  const fixed: SimHolder[] = [];
  if (input.pool && input.poolBase > 0n) fixed.push({ address: input.pool, balance: input.poolBase, label: "Pool", excluded: true });
  if (input.burned > 0n) fixed.push({ address: "1nc1nerator11111111111111111111111111111111", balance: input.burned, label: "Burned", excluded: true });
  if (input.vault && input.damHeld > 0n) fixed.push({ address: input.vault, balance: input.damHeld, label: "This token's dam", excluded: true });
  const taken = fixed.reduce((sum, h) => sum + h.balance, 0n);
  let rest = input.supply > taken ? input.supply - taken : 0n;
  const creator = (rest * BigInt(200 + (mix(s, 5) % 600))) / 10_000n;
  rest -= creator;
  const weights = Array.from({ length: 30 }, (_, i) => BigInt(Math.floor(1_000_000 / (i + 2)) + (mix(s, 300 + i) % 9_000)));
  const total = weights.reduce((a, b) => a + b, 0n);
  const others: SimHolder[] = weights.map((w, i) => ({ address: simTrader(input.mint, i), balance: (rest * w) / total, label: null, excluded: false }));
  // What rounding left over goes to the largest holder, so the list adds up to the supply exactly.
  const leftover = rest - others.reduce((sum, h) => sum + h.balance, 0n);
  others[0]!.balance += leftover;
  return [...fixed, { address: input.creator, balance: creator, label: "Creator" as const, excluded: false }, ...others].sort((a, b) => (b.balance > a.balance ? 1 : b.balance < a.balance ? -1 : 0));
}
