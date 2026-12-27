import { projectBuy, projectSequence, type PoolReserves } from "./amm";
import { REGIME_DEFAULTS, decideRegime, type ImpactObservation, type RegimeParams } from "./regime";
import { LEVEL2_DEFAULTS, allocateOwnShare, splitCreatorFees, type FeeSplit, type Level2Shares, type LiquidityRegime } from "./split";

/**
 * DAM Intelligence: the figures behind a decision, computed so that anyone can redo them.
 *
 * Everything here is a pure function of what it is given. Amounts are integers in base units.
 * Prices are integers too: quote base units per one base unit of the token, times 10^12
 * (`E12`), so no price is ever rounded through a float. Nothing here reads a chain or a clock.
 */

export const PRICE_SCALE = 1_000_000_000_000n;
const PPM = 1_000_000n;
const BPS = 10_000n;

/** Price of one base unit of the token in quote base units, times 10^12. */
export const priceE12 = (quote: bigint, base: bigint): bigint => (base <= 0n ? 0n : (quote * PRICE_SCALE) / base);

/* ─────────────── Market depth ─────────────── */

export interface DepthPoint {
  order: bigint;
  /** Null when the order cannot be priced in this pool. */
  impactPpm: number | null;
  expectedOut: bigint | null;
  tradeFee: bigint | null;
}

/** What orders of several sizes would do to the pool as it stands: each priced on its own, none executed. */
export function depthLadder(pool: PoolReserves | null, orders: bigint[]): DepthPoint[] {
  return orders.map((order) => {
    if (!pool || order <= 0n || pool.base <= 0n || pool.quote <= 0n) return { order, impactPpm: null, expectedOut: null, tradeFee: null };
    const fill = projectBuy(pool, order);
    return { order, impactPpm: fill.impactPpm, expectedOut: fill.out, tradeFee: fill.tradeFee };
  });
}

/* ─────────────── Liquidity Health Score ─────────────── */

export interface HealthParams {
  /** Quote depth that earns every depth point, as a multiple of the reference order. */
  fullDepthOrders: number;
  /** Price impact of the reference order at which the impact part reaches zero, parts per million. */
  zeroImpactPpm: number;
  /** Fewest valid measurements a score may rest on. */
  minMeasurements: number;
  /** Measurements older than this are not used. */
  windowMs: number;
  weights: { depth: number; impact: number; stability: number };
}

/** Starting values for the test environment. The three weights add up to 100. */
export const HEALTH_DEFAULTS: HealthParams = { fullDepthOrders: 2_500, zeroImpactPpm: 5_000, minMeasurements: 3, windowMs: 30 * 60_000, weights: { depth: 40, impact: 40, stability: 20 } };

export interface HealthPart {
  name: "Depth" | "Price impact" | "Stability";
  points: number;
  max: number;
  /** The measured figure and the rule that turned it into points. */
  explanation: string;
}

export interface HealthScore {
  status: "OK" | "INSUFFICIENT_DATA";
  /** 0 to 100, or null when there is not enough data. Describes liquidity only: it is not a statement about safety. */
  score: number | null;
  parts: HealthPart[];
  reason: string;
  measurements: number;
  newestAtMs: number | null;
}

const pctPpm = (ppm: number) => `${(ppm / 10_000).toFixed(2)}%`;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * 0 to 100 from three measured things: how deep the pool is, what the reference order costs,
 * and how much that cost moved between measurements. The formula is the whole of this function.
 */
export function healthScore(input: { pool: { address: string; reserves: PoolReserves } | null; observations: ImpactObservation[]; nowMs: number; referenceOrder?: bigint; params?: HealthParams }): HealthScore {
  const p = input.params ?? HEALTH_DEFAULTS;
  const order = input.referenceOrder ?? REGIME_DEFAULTS.referenceOrder;
  const none = (reason: string, measurements = 0, newestAtMs: number | null = null): HealthScore => ({ status: "INSUFFICIENT_DATA", score: null, parts: [], reason, measurements, newestAtMs });
  if (!input.pool) return none("There is no verified pool to measure yet.");
  const valid = input.observations
    .filter((o) => o.pool === input.pool!.address && o.order === order && o.impactPpm !== null && o.impactPpm >= 0 && o.atMs <= input.nowMs && input.nowMs - o.atMs <= p.windowMs)
    .sort((a, b) => b.atMs - a.atMs);
  const newest = valid[0]?.atMs ?? null;
  if (valid.length < p.minMeasurements) return none(`Only ${valid.length} of the ${p.minMeasurements} fresh measurements a score needs exist.`, valid.length, newest);

  const impacts = valid.map((o) => o.impactPpm as number);
  const latest = impacts[0]!;
  const mean = impacts.reduce((a, b) => a + b, 0) / impacts.length;
  const spread = mean === 0 ? 0 : (Math.max(...impacts) - Math.min(...impacts)) / mean;
  const fullDepth = order * BigInt(p.fullDepthOrders);
  const depthShare = clamp01(Number((input.pool.reserves.quote * PPM) / fullDepth) / 1_000_000);
  const parts: HealthPart[] = [
    { name: "Depth", max: p.weights.depth, points: round1(p.weights.depth * depthShare), explanation: `The pool holds ${Math.round(depthShare * 100)}% of the depth that earns full marks (${p.fullDepthOrders.toLocaleString("en-US")} reference orders).` },
    { name: "Price impact", max: p.weights.impact, points: round1(p.weights.impact * clamp01(1 - latest / p.zeroImpactPpm)), explanation: `The reference order moves the price ${pctPpm(latest)}. No points at ${pctPpm(p.zeroImpactPpm)} or more, all of them at 0%.` },
    { name: "Stability", max: p.weights.stability, points: round1(p.weights.stability * clamp01(1 - spread)), explanation: `The last ${impacts.length} measurements range over ${Math.round(spread * 100)}% of their average. No points when the range is as large as the average.` },
  ];
  const score = Math.round(parts.reduce((sum, part) => sum + part.points, 0));
  return { status: "OK", score, parts, reason: `From ${impacts.length} measurements of the reference order in the token's own pool.`, measurements: impacts.length, newestAtMs: newest };
}

/* ─────────────── TWAP and execution analytics ─────────────── */

export interface PricePoint {
  atMs: number;
  priceE12: bigint;
}

/**
 * Time-weighted average price over [fromMs, toMs): each price counts for as long as it stood,
 * until the next one. Null when no price is known at or before the window opens and none falls
 * inside it.
 */
export function twapE12(points: PricePoint[], fromMs: number, toMs: number): bigint | null {
  if (toMs <= fromMs) return null;
  const sorted = [...points].sort((a, b) => a.atMs - b.atMs);
  let current: bigint | null = null;
  let at = fromMs;
  let weighted = 0n;
  let covered = 0n;
  for (const point of sorted) {
    if (point.atMs <= fromMs) {
      current = point.priceE12;
      continue;
    }
    if (point.atMs >= toMs) break;
    if (current !== null) {
      weighted += current * BigInt(point.atMs - at);
      covered += BigInt(point.atMs - at);
    }
    current = point.priceE12;
    at = point.atMs;
  }
  if (current !== null) {
    weighted += current * BigInt(toMs - at);
    covered += BigInt(toMs - at);
  }
  return covered === 0n ? null : weighted / covered;
}

export interface Fill {
  atMs: number;
  /** Quote spent on the order, trading fee included. */
  spent: bigint;
  tokens: bigint;
  networkFee: bigint;
  rent: bigint;
}

export interface ExecutionAnalytics {
  orders: number;
  spent: bigint;
  /** Network fees and rent: costs a quote does not include. */
  otherCosts: bigint;
  tokens: bigint;
  /** Everything paid, per base unit of token received, times 10^12. Null when nothing was received. */
  costPerTokenE12: bigint | null;
  /** The reference price fixed before the first order (the pool's price when the cycle opened). */
  referenceE12: bigint | null;
  twapE12: bigint | null;
  /** Positive: paid more than the comparison. Null when either side is missing. */
  vsReferenceBps: number | null;
  vsTwapBps: number | null;
  durationMs: number;
  /** Share of the budget that was executed, basis points. */
  executedBps: number;
  budget: bigint;
  /** True when the total cost per token ended above the reference price by more than the trading fee alone explains. Shown as it is. */
  worseThanReference: boolean | null;
}

const bps = (value: bigint, base: bigint): number => Number(((value - base) * BPS * 100n) / base) / 100;

/** What a cycle's buybacks actually cost, set against a price fixed beforehand and the TWAP of the same period. */
export function executionAnalytics(input: { budget: bigint; fills: Fill[]; referenceE12: bigint | null; prices: PricePoint[]; startedMs: number }): ExecutionAnalytics {
  const fills = [...input.fills].sort((a, b) => a.atMs - b.atMs);
  const spent = fills.reduce((s, f) => s + f.spent, 0n);
  const otherCosts = fills.reduce((s, f) => s + f.networkFee + f.rent, 0n);
  const tokens = fills.reduce((s, f) => s + f.tokens, 0n);
  const endMs = fills.at(-1)?.atMs ?? input.startedMs;
  const cost = tokens > 0n ? ((spent + otherCosts) * PRICE_SCALE) / tokens : null;
  const twap = fills.length > 0 ? twapE12(input.prices, input.startedMs, Math.max(endMs, input.startedMs + 1)) : null;
  const vsReference = cost !== null && input.referenceE12 && input.referenceE12 > 0n ? bps(cost, input.referenceE12) : null;
  return {
    orders: fills.length,
    spent,
    otherCosts,
    tokens,
    costPerTokenE12: cost,
    referenceE12: input.referenceE12,
    twapE12: twap,
    vsReferenceBps: vsReference,
    vsTwapBps: cost !== null && twap !== null && twap > 0n ? bps(cost, twap) : null,
    durationMs: endMs - input.startedMs,
    executedBps: input.budget > 0n ? Number((spent * BPS) / input.budget) : 0,
    budget: input.budget,
    worseThanReference: vsReference === null ? null : vsReference > 0,
  };
}

/* ─────────────── Market Simulator ─────────────── */

export interface MarketSimInput {
  /** Trading volume in the period, quote base units. */
  volume: bigint;
  /** Creator fee as a share of volume, basis points. An assumption unless the caller read it from the venue. */
  creatorFeeBps: number;
  /** Quote side of the pool. Null: the token has no pool yet. */
  poolQuote: bigint | null;
  /** Volatility over the measurement window, parts per million. Null: not measured. */
  volatilityPpm: number | null;
  /** Trading fee of the pool, basis points. */
  tradeFeeBps: number;
  /** Network fee per order, quote base units. */
  networkFee: bigint;
  /** Price before any order: quote per base, as a fraction. */
  price: { quote: bigint; base: bigint };
  /** Largest price impact one buyback order may have, parts per million. */
  maxImpactPpm: number;
  maxParts: number;
  split?: FeeSplit;
  level2?: Record<LiquidityRegime, Level2Shares>;
  regime?: RegimeParams;
  /** Skip the measurement and use this market condition. */
  forceRegime?: LiquidityRegime;
}

export interface MarketSimResult {
  /** volume × creator fee: the amount the 80/20 split applies to. */
  creatorFees: bigint;
  own: bigint;
  bigDam: bigint;
  regime: LiquidityRegime | null;
  regimeReason: string;
  buyback: bigint;
  liquidity: bigint;
  reservoir: bigint;
  /** Price impact of the reference order in the simulated pool, or null without a pool. */
  referenceImpactPpm: number | null;
  plan: { decision: "SINGLE" | "SPLIT" | "WAIT"; orders: bigint[]; tokens: bigint; tradeFees: bigint; networkFees: bigint; unused: bigint; reason: string };
  liquidityStatus: "WAITING_FOR_POOL" | "READY" | "NOTHING_TO_ADD";
  /** own + bigDam === creatorFees and buyback + liquidity + reservoir === own. Always true; shown so it can be checked. */
  reconciles: boolean;
}

/**
 * From trading volume to creator fees to the two levels of the split, and what the buyback
 * budget would buy in a pool of the given depth. A simulation in a pool of its own: it reads no
 * balance and places no order.
 */
export function simulateMarket(input: MarketSimInput): MarketSimResult {
  if (input.volume < 0n) throw new Error("Volume must not be negative");
  if (!Number.isInteger(input.creatorFeeBps) || input.creatorFeeBps < 0 || input.creatorFeeBps > 10_000) throw new Error("The creator fee must be between 0 and 10,000 basis points");
  const params = input.regime ?? REGIME_DEFAULTS;
  const table = input.level2 ?? LEVEL2_DEFAULTS;
  const creatorFees = (input.volume * BigInt(input.creatorFeeBps)) / BPS;
  const level1 = splitCreatorFees(creatorFees, input.split);
  const pool: PoolReserves | null = input.poolQuote && input.poolQuote > 0n ? { quote: input.poolQuote, base: (input.poolQuote * input.price.base) / input.price.quote, feeBps: input.tradeFeeBps, lpSupply: 1n } : null;
  const referenceImpactPpm = pool ? projectBuy({ ...pool, feeBps: 0 }, params.referenceOrder).impactPpm : null;

  let regime: LiquidityRegime | null;
  let regimeReason: string;
  if (input.forceRegime) {
    regime = input.forceRegime;
    regimeReason = "Chosen by hand for this simulation.";
  } else if (!pool) {
    regime = "NORMAL";
    regimeReason = "No pool yet: nothing can be measured, the cycle uses the normal table and the liquidity budget waits for a pool.";
  } else {
    const observations: ImpactObservation[] = Array.from({ length: params.confirmations }, (_, i) => ({ atMs: (i + 1) * params.minSpacingMs, pool: "sim", order: params.referenceOrder, impactPpm: referenceImpactPpm, source: "simulator", volatilityPpm: input.volatilityPpm }));
    const decision = decideRegime({ previous: null, pool: "sim", observations, nowMs: params.confirmations * params.minSpacingMs, params });
    regime = decision.regime;
    regimeReason = decision.reason;
  }
  const budgets = regime ? allocateOwnShare(level1.own, regime, table) : { buyback: 0n, liquidity: 0n, reservoir: 0n, remainderToReservoir: 0n };

  // The buyback budget: one order if its impact is inside the limit, otherwise the fewest equal parts that are, otherwise wait.
  let plan: MarketSimResult["plan"] = { decision: "WAIT", orders: [], tokens: 0n, tradeFees: 0n, networkFees: 0n, unused: budgets.buyback, reason: regime ? "There is no pool to buy in." : regimeReason };
  if (pool && regime && budgets.buyback > 0n) {
    plan = { ...plan, reason: `Even ${input.maxParts} equal orders would each move the price more than ${pctPpm(input.maxImpactPpm)}.` };
    for (let parts = 1; parts <= Math.max(1, input.maxParts); parts++) {
      const size = budgets.buyback / BigInt(parts);
      if (size <= 0n) break;
      // Each part is priced on the pool restored to its starting price, as the engine prices a fresh quote before every order.
      if (projectBuy(pool, size).impactPpm > input.maxImpactPpm) continue;
      const orders = Array.from({ length: parts }, () => size);
      const run = parts === 1 ? projectSequence(pool, orders) : { out: projectBuy(pool, size).out * BigInt(parts), tradeFees: projectBuy(pool, size).tradeFee * BigInt(parts) };
      plan = { decision: parts === 1 ? "SINGLE" : "SPLIT", orders, tokens: run.out, tradeFees: run.tradeFees, networkFees: input.networkFee * BigInt(parts), unused: budgets.buyback - size * BigInt(parts), reason: parts === 1 ? `One order moves the price ${pctPpm(projectBuy(pool, size).impactPpm)}, inside the ${pctPpm(input.maxImpactPpm)} limit.` : `${parts} equal orders, each inside the ${pctPpm(input.maxImpactPpm)} limit, re-quoted before each one.` };
      break;
    }
  } else if (regime && budgets.buyback === 0n) {
    plan = { ...plan, reason: "There is no buyback budget." };
  }
  return {
    creatorFees,
    own: level1.own,
    bigDam: level1.bigDam,
    regime,
    regimeReason,
    buyback: budgets.buyback,
    liquidity: budgets.liquidity,
    reservoir: budgets.reservoir,
    referenceImpactPpm,
    plan,
    liquidityStatus: budgets.liquidity === 0n ? "NOTHING_TO_ADD" : pool ? "READY" : "WAITING_FOR_POOL",
    reconciles: level1.own + level1.bigDam === creatorFees && budgets.buyback + budgets.liquidity + budgets.reservoir === (regime ? level1.own : 0n),
  };
}
