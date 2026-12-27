/**
 * Cost-aware buybacks: buy the whole budget at once, split it, or wait.
 *
 * What is compared is tokens received per unit spent after every cost: the trading fee and the
 * price impact (both already inside a quote's `expectedOut`, so neither is subtracted again),
 * and the costs a quote does not contain (network fee, priority fee, account rent), which are
 * charged once per order. Nothing here promises a saving, a price or a return; it only refuses
 * to spend when the measured cost is above the configured limits.
 */

export interface BuyQuote {
  /** The pool the quote is for. */
  pool: string;
  /** Quote base units to spend. */
  input: bigint;
  /** Tokens expected, after the trading fee and the price impact. */
  expectedOut: bigint;
  /** Price impact in parts per million. Null when the venue could not say. */
  impactPpm: number | null;
  /** Trading fee inside `input`, for display only. */
  tradeFee: bigint;
  /** Pool price before the order, quote per base, as a fraction. */
  mid: { quote: bigint; base: bigint };
  fetchedAtMs: number;
  /** False when the venue's own simulation of the order failed. */
  simulationOk: boolean;
}

export interface BuybackPolicy {
  /** Per-order price impact limit. */
  maxImpactPpm: number;
  /** Slippage tolerance that sets the enforced minimum received. */
  maxSlippageBps: number;
  /** A quote older than this is not acted on. */
  maxQuoteAgeMs: number;
  /** The pool price may be at most this far above the cycle's reference price before an order. */
  maxPriceDeviationPpm: number;
  /** Costs outside the quote, per order: network fee and priority fee. */
  fixedCostPerOrder: bigint;
  /** One-off account cost (rent for the dam's token account) when it does not exist yet. */
  accountCost: bigint;
  /** Fixed costs may be at most this share of an order; smaller orders are not placed. */
  maxFixedCostPpm: number;
  /** No order below this size. */
  minOrder: bigint;
  /** Most parts one cycle's budget may be split into. */
  maxParts: number;
  /** Most a cycle may spend, and most all cycles may spend inside `windowMs`. Null: no cap. */
  maxSpendPerCycle: bigint | null;
  maxSpendPerWindow: bigint | null;
  windowMs: number;
  /** Least time between two orders of the same cycle. */
  minSpacingMs: number;
}

/** Test-environment starting values. */
export const BUYBACK_DEFAULTS: BuybackPolicy = {
  maxImpactPpm: 3_500,
  maxSlippageBps: 100,
  maxQuoteAgeMs: 15_000,
  maxPriceDeviationPpm: 5_000,
  fixedCostPerOrder: 15_000n,
  accountCost: 2_039_280n,
  maxFixedCostPpm: 2_000,
  minOrder: 50_000_000n,
  maxParts: 8,
  maxSpendPerCycle: null,
  maxSpendPerWindow: null,
  windowMs: 24 * 60 * 60_000,
  minSpacingMs: 60_000,
};

export type BuybackWait =
  | "NO_POOL"
  | "NO_BUDGET"
  | "ORDER_TOO_SMALL"
  | "FIXED_COSTS_DOMINATE"
  | "STALE_QUOTE"
  | "IMPACT_UNKNOWN"
  | "IMPACT_TOO_HIGH"
  | "PRICE_ABOVE_REFERENCE"
  | "SIMULATION_FAILED"
  | "ZERO_OUTPUT"
  | "SPEND_CAP_REACHED"
  | "INSUFFICIENT_BALANCE"
  | "SPACING"
  | "PAUSED";

export const WAIT_TEXT: Record<BuybackWait, string> = {
  NO_POOL: "There is no verified market to buy in yet.",
  NO_BUDGET: "The buyback budget is empty.",
  ORDER_TOO_SMALL: "What is left is below the smallest order.",
  FIXED_COSTS_DOMINATE: "Network costs would take too large a share of an order this small.",
  STALE_QUOTE: "The latest quote is too old to act on.",
  IMPACT_UNKNOWN: "The venue did not report a price impact.",
  IMPACT_TOO_HIGH: "The price impact of the smallest allowed order is above the limit.",
  PRICE_ABOVE_REFERENCE: "The pool price has not come back to the reference price after the last order.",
  SIMULATION_FAILED: "The order failed in simulation.",
  ZERO_OUTPUT: "The order would receive nothing.",
  SPEND_CAP_REACHED: "The spending limit for this period is reached.",
  INSUFFICIENT_BALANCE: "The dam does not hold enough unreserved funds.",
  SPACING: "The previous order of this cycle is too recent.",
  PAUSED: "Buybacks are paused.",
};

export interface PlanCandidate {
  parts: number;
  orderSize: bigint;
  /** Impact of one order of this size on the pool as quoted. */
  impactPpm: number | null;
  fixedCosts: bigint;
  /** True when every limit allows this candidate. */
  allowed: boolean;
  rejectedBy: BuybackWait | null;
}

export interface BuybackPlan {
  strategy: "SINGLE" | "SPLIT" | "WAIT";
  /** Order sizes in the order they are placed. Each is re-quoted and re-checked before it is sent. */
  orders: bigint[];
  wait: BuybackWait | null;
  reason: string;
  /** Budget this plan leaves for a later cycle. */
  unplanned: bigint;
  candidates: PlanCandidate[];
}

const PPM = 1_000_000n;
const BPS = 10_000n;

/** The spendable part of a budget under the per-cycle and per-window caps. */
export function cappedBudget(budget: bigint, policy: BuybackPolicy, spentInWindow: bigint): bigint {
  let cap = budget;
  if (policy.maxSpendPerCycle !== null && policy.maxSpendPerCycle < cap) cap = policy.maxSpendPerCycle;
  if (policy.maxSpendPerWindow !== null) {
    const room = policy.maxSpendPerWindow - spentInWindow;
    if (room < cap) cap = room < 0n ? 0n : room;
  }
  return cap;
}

const fixedShareOk = (order: bigint, policy: BuybackPolicy): boolean => order > 0n && (policy.fixedCostPerOrder * PPM) / order <= BigInt(policy.maxFixedCostPpm);

/**
 * Chooses the strategy from fresh quotes for the whole budget and for smaller sizes.
 * `quoteFor` must price each size against the same pool snapshot.
 */
export function planBuyback(input: { budget: bigint; policy?: BuybackPolicy; spentInWindow?: bigint; nowMs: number; quoteFor: ((size: bigint) => BuyQuote) | null }): BuybackPlan {
  const policy = input.policy ?? BUYBACK_DEFAULTS;
  const wait = (code: BuybackWait, candidates: PlanCandidate[] = [], unplanned = input.budget): BuybackPlan => ({ strategy: "WAIT", orders: [], wait: code, reason: WAIT_TEXT[code], unplanned, candidates });
  if (input.budget <= 0n) return wait("NO_BUDGET");
  if (!input.quoteFor) return wait("NO_POOL");
  const spendable = cappedBudget(input.budget, policy, input.spentInWindow ?? 0n);
  if (spendable <= 0n) return wait("SPEND_CAP_REACHED");
  if (spendable < policy.minOrder) return wait("ORDER_TOO_SMALL");

  const candidates: PlanCandidate[] = [];
  let chosen: PlanCandidate | null = null;
  for (let parts = 1; parts <= policy.maxParts; parts++) {
    const orderSize = spendable / BigInt(parts);
    const candidate: PlanCandidate = { parts, orderSize, impactPpm: null, fixedCosts: policy.fixedCostPerOrder * BigInt(parts), allowed: false, rejectedBy: null };
    if (orderSize < policy.minOrder) candidate.rejectedBy = "ORDER_TOO_SMALL";
    else if (!fixedShareOk(orderSize, policy)) candidate.rejectedBy = "FIXED_COSTS_DOMINATE";
    else {
      const quote = input.quoteFor(orderSize);
      candidate.impactPpm = quote.impactPpm;
      if (input.nowMs - quote.fetchedAtMs > policy.maxQuoteAgeMs) candidate.rejectedBy = "STALE_QUOTE";
      else if (!quote.simulationOk) candidate.rejectedBy = "SIMULATION_FAILED";
      else if (quote.expectedOut <= 0n) candidate.rejectedBy = "ZERO_OUTPUT";
      else if (quote.impactPpm === null) candidate.rejectedBy = "IMPACT_UNKNOWN";
      else if (quote.impactPpm > policy.maxImpactPpm) candidate.rejectedBy = "IMPACT_TOO_HIGH";
      else candidate.allowed = true;
    }
    candidates.push(candidate);
    // Fewest parts wins: every extra order adds a fixed cost and, without the pool recovering in between, buys nothing cheaper.
    if (candidate.allowed) {
      chosen = candidate;
      break;
    }
    // Smaller orders cannot fix these.
    if (candidate.rejectedBy === "STALE_QUOTE" || candidate.rejectedBy === "SIMULATION_FAILED" || candidate.rejectedBy === "IMPACT_UNKNOWN") break;
    if (candidate.rejectedBy === "ORDER_TOO_SMALL" || candidate.rejectedBy === "FIXED_COSTS_DOMINATE") break;
  }

  if (!chosen) {
    const last = candidates[candidates.length - 1]!;
    // "Too small" after "too much impact" means: even the smallest allowed order moves the price too far.
    const sawImpact = candidates.some((c) => c.rejectedBy === "IMPACT_TOO_HIGH");
    const code = sawImpact ? "IMPACT_TOO_HIGH" : (last.rejectedBy ?? "IMPACT_TOO_HIGH");
    return wait(code, candidates);
  }
  const orders: bigint[] = Array.from({ length: chosen.parts }, () => chosen.orderSize);
  const planned = chosen.orderSize * BigInt(chosen.parts);
  return {
    strategy: chosen.parts === 1 ? "SINGLE" : "SPLIT",
    orders,
    wait: null,
    reason:
      chosen.parts === 1
        ? "One order for the whole budget is inside every limit, so splitting would only add network costs."
        : `One order for the whole budget would move the price more than the limit. ${chosen.parts} orders of equal size are each inside it; every one is quoted again before it is sent and waits for the pool to recover.`,
    unplanned: input.budget - planned,
    candidates,
  };
}

export interface OrderCheck {
  ok: boolean;
  wait: BuybackWait | null;
  reason: string;
  /** The minimum the purchase must enforce on chain. */
  minOut: bigint;
}

/**
 * The checks made immediately before one order is signed, on a quote fetched for exactly that
 * order. `reference` is the cycle's reference price: an order is not placed while the pool is
 * still above it from an earlier order, so a split can never walk the price up step by step.
 */
export function checkOrder(input: {
  order: bigint;
  quote: BuyQuote | null;
  policy?: BuybackPolicy;
  nowMs: number;
  reference: { quote: bigint; base: bigint } | null;
  /** Unreserved funds the dam holds for this budget, after fixed costs. */
  available: bigint;
  lastOrderAtMs: number | null;
  paused?: boolean;
}): OrderCheck {
  const policy = input.policy ?? BUYBACK_DEFAULTS;
  const no = (code: BuybackWait): OrderCheck => ({ ok: false, wait: code, reason: WAIT_TEXT[code], minOut: 0n });
  if (input.paused) return no("PAUSED");
  if (!input.quote) return no("NO_POOL");
  const q = input.quote;
  if (q.input !== input.order) return no("STALE_QUOTE");
  if (input.order < policy.minOrder) return no("ORDER_TOO_SMALL");
  if (!fixedShareOk(input.order, policy)) return no("FIXED_COSTS_DOMINATE");
  if (input.available < input.order + policy.fixedCostPerOrder) return no("INSUFFICIENT_BALANCE");
  if (input.lastOrderAtMs !== null && input.nowMs - input.lastOrderAtMs < policy.minSpacingMs) return no("SPACING");
  if (input.nowMs - q.fetchedAtMs > policy.maxQuoteAgeMs) return no("STALE_QUOTE");
  if (!q.simulationOk) return no("SIMULATION_FAILED");
  if (q.expectedOut <= 0n) return no("ZERO_OUTPUT");
  if (q.impactPpm === null) return no("IMPACT_UNKNOWN");
  if (q.impactPpm > policy.maxImpactPpm) return no("IMPACT_TOO_HIGH");
  if (input.reference) {
    // q.mid / reference - 1, in ppm.
    const num = q.mid.quote * input.reference.base;
    const den = q.mid.base * input.reference.quote;
    if (den > 0n && ((num - den) * PPM) / den > BigInt(policy.maxPriceDeviationPpm)) return no("PRICE_ABOVE_REFERENCE");
  }
  const minOut = (q.expectedOut * (BPS - BigInt(policy.maxSlippageBps))) / BPS;
  if (minOut <= 0n) return no("ZERO_OUTPUT");
  return { ok: true, wait: null, reason: "Inside every limit.", minOut };
}

/* ─────────────── The deterministic example: a budget, fixed order size, a list of measurements ─────────────── */

export interface MeasuredOpportunity {
  index: number;
  impactPpm: number;
  decision: "BUY" | "WAIT";
  order: bigint;
  reason: string;
}

/**
 * Walks a list of impact measurements for one fixed order size and buys at each one that is
 * inside the limit, until the budget is used. With a 20 SOL budget, 4 SOL orders, a 0.35% limit
 * and measurements 0.29 / 0.42 / 0.27 / 0.33 / 0.46 / 0.31 / 0.28 %, five buys go through and
 * two measurements cause a wait.
 */
export function walkMeasurements(input: { budget: bigint; order: bigint; maxImpactPpm: number; measurementsPpm: number[] }): { steps: MeasuredOpportunity[]; bought: number; waited: number; spent: bigint; unused: bigint } {
  const steps: MeasuredOpportunity[] = [];
  let left = input.budget;
  let bought = 0;
  let waited = 0;
  input.measurementsPpm.forEach((impactPpm, index) => {
    if (left < input.order) return;
    if (impactPpm <= input.maxImpactPpm) {
      steps.push({ index, impactPpm, decision: "BUY", order: input.order, reason: "Inside the limit." });
      left -= input.order;
      bought += 1;
    } else {
      steps.push({ index, impactPpm, decision: "WAIT", order: 0n, reason: WAIT_TEXT.IMPACT_TOO_HIGH });
      waited += 1;
    }
  });
  return { steps, bought, waited, spent: input.budget - left, unused: left };
}
