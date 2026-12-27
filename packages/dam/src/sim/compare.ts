import { projectBuy, type PoolReserves } from "../amm";
import { BUYBACK_DEFAULTS, checkOrder, planBuyback, type BuyQuote, type BuybackPolicy } from "../buyback";
import type { StrategyComparisonDto, StrategyRunDto } from "../dto";

/**
 * Today's Igloo strategy and the cost-aware one, run over identical data.
 *
 * The data is a script of pool depths, one per minute, at one reference price: between two
 * measurements the pool is taken to have been restored to that price by other traders, at the
 * depth the script gives. Both strategies start with the same budget, see the same script and
 * pay the same trading fee and the same network cost per order. The result is what happened on
 * this data, nothing more: no saving is promised for any other.
 */

const SOL = 1_000_000_000n;
const MIN = 60_000;
const REFERENCE = { quote: SOL, base: 1_000_000n * 1_000_000n };
const FEE_BPS = 25;
const FIXED = 15_000n;
/** Igloo's default per-purchase limit (`maxPriceImpactBps: 300`), in parts per million. */
const IGLOO_MAX_IMPACT_PPM = 30_000;

export interface Script {
  id: string;
  title: string;
  description: string;
  budget: bigint;
  /** Quote depth of the pool at each minute. */
  depths: bigint[];
}

const poolAt = (depth: bigint): PoolReserves => ({ quote: depth, base: (depth * REFERENCE.base) / REFERENCE.quote, feeBps: FEE_BPS, lpSupply: 1n });

const quoteOn = (pool: PoolReserves, size: bigint, atMs: number): BuyQuote => {
  const fill = projectBuy(pool, size);
  return { pool: "script", input: size, expectedOut: fill.out, impactPpm: fill.impactPpm, tradeFee: fill.tradeFee, mid: { quote: pool.quote, base: pool.base }, fetchedAtMs: atMs, simulationOk: true };
};

interface Tally {
  orders: number;
  spent: bigint;
  tradeFees: bigint;
  tokens: bigint;
  lastFillTick: number | null;
}

const run = (strategy: StrategyRunDto["strategy"], label: string, script: Script, t: Tally, decision: StrategyRunDto["decision"]): StrategyRunDto => {
  const fixedCosts = FIXED * BigInt(t.orders);
  const paid = t.spent + fixedCosts;
  return {
    strategy,
    label,
    orders: t.orders,
    spent: t.spent.toString(),
    tradeFees: t.tradeFees.toString(),
    fixedCosts: fixedCosts.toString(),
    tokens: t.tokens.toString(),
    tokensPerQuote: paid === 0n ? "0" : ((t.tokens * SOL) / paid).toString(),
    waitedMs: t.lastFillTick === null ? script.depths.length * MIN : t.lastFillTick * MIN,
    unused: (script.budget - t.spent - fixedCosts).toString(),
    decision,
  };
};

/** Today: the whole spendable amount in one order, as soon as its price impact is inside the campaign's limit. */
function igloo(script: Script): StrategyRunDto {
  const t: Tally = { orders: 0, spent: 0n, tradeFees: 0n, tokens: 0n, lastFillTick: null };
  const order = script.budget - FIXED;
  for (let tick = 0; tick < script.depths.length; tick++) {
    const fill = projectBuy(poolAt(script.depths[tick]!), order);
    if (fill.impactPpm <= IGLOO_MAX_IMPACT_PPM) {
      t.orders = 1;
      t.spent = order;
      t.tradeFees = fill.tradeFee;
      t.tokens = fill.out;
      t.lastFillTick = tick;
      break;
    }
  }
  return run("IGLOO_SINGLE", "Igloo today: one order", script, t, t.orders ? "SINGLE" : "WAIT");
}

function dam(script: Script, policy: BuybackPolicy, forceParts: number | null): StrategyRunDto {
  const t: Tally = { orders: 0, spent: 0n, tradeFees: 0n, tokens: 0n, lastFillTick: null };
  let orders: bigint[] | null = null;
  let decision: StrategyRunDto["decision"] = "WAIT";
  let lastOrderAtMs: number | null = null;
  for (let tick = 0; tick < script.depths.length; tick++) {
    const atMs = tick * MIN;
    const pool = poolAt(script.depths[tick]!);
    if (!orders) {
      if (forceParts) {
        const budget = script.budget - FIXED * BigInt(forceParts);
        orders = Array.from({ length: forceParts }, () => budget / BigInt(forceParts));
        decision = "SPLIT";
      } else {
        // One order keeps back one network fee; a split keeps back one per part it may need.
        const single = planBuyback({ budget: script.budget - FIXED, policy, nowMs: atMs, quoteFor: (size) => quoteOn(pool, size, atMs) });
        const plan = single.strategy === "SINGLE" ? single : planBuyback({ budget: script.budget - FIXED * BigInt(policy.maxParts), policy, nowMs: atMs, quoteFor: (size) => quoteOn(pool, size, atMs) });
        if (plan.strategy === "WAIT") continue;
        orders = [...plan.orders];
        decision = plan.strategy;
      }
    }
    const order = orders[0];
    if (order === undefined) break;
    const quote = quoteOn(pool, order, atMs);
    const check = forceParts ? { ok: true } : checkOrder({ order, quote, policy, nowMs: atMs, reference: REFERENCE, available: order + policy.fixedCostPerOrder, lastOrderAtMs });
    if (!check.ok) continue;
    const fill = projectBuy(pool, order);
    orders.shift();
    t.orders += 1;
    t.spent += order;
    t.tradeFees += fill.tradeFee;
    t.tokens += fill.out;
    t.lastFillTick = tick;
    lastOrderAtMs = atMs;
    if (orders.length === 0) break;
  }
  return forceParts ? run("SPLIT_FOR_COMPARISON", `For comparison: ${forceParts} orders`, script, t, "SPLIT") : run("DAM_COST_AWARE", "DAM: cost-aware", script, t, t.orders === 0 ? "WAIT" : decision);
}

const fmtTokens = (units: bigint) => (Number(units / 10_000n) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });

export const SCRIPTS: Script[] = [
  { id: "deep", title: "Small budget, deep pool", description: "13,000 SOL of depth throughout. Budget 0.6 SOL.", budget: (6n * SOL) / 10n, depths: Array.from({ length: 8 }, () => 13_000n * SOL) },
  { id: "shallow", title: "Shallow pool that is restored between measurements", description: "About 1,375 SOL of depth, varying a little each minute. Budget 20 SOL.", budget: 20n * SOL, depths: [1_375n, 950n, 1_480n, 1_210n, 870n, 1_290n, 1_425n, 1_375n].map((d) => d * SOL) },
  { id: "thin", title: "Thin pool", description: "300 SOL of depth throughout. Budget 20 SOL.", budget: 20n * SOL, depths: Array.from({ length: 8 }, () => 300n * SOL) },
  { id: "edge", title: "Between the two limits", description: "700 SOL of depth throughout. Budget 20 SOL.", budget: 20n * SOL, depths: Array.from({ length: 8 }, () => 700n * SOL) },
];

export function compareStrategies(script: Script, policy: BuybackPolicy = { ...BUYBACK_DEFAULTS, fixedCostPerOrder: FIXED }): StrategyComparisonDto {
  const a = igloo(script);
  const b = dam(script, policy, null);
  const runs = [a, b];
  let finding: string;
  const ta = BigInt(a.tokens);
  const tb = BigInt(b.tokens);
  if (a.orders === 0 && b.orders === 0) {
    finding = "Both strategies waited: every order size either strategy allows would have moved the price beyond its limit. Nothing was spent and the whole budget is still there.";
  } else if (b.orders === 0) {
    finding = `Igloo's one order went through inside its 3% limit and received ${fmtTokens(ta)} tokens. The cost-aware strategy waited: even its smallest allowed order was above the 0.35% limit, so it spent nothing on this data. Waiting is not a saving; the budget is simply unspent.`;
  } else if (b.decision === "SINGLE") {
    const forced = dam(script, policy, 5);
    runs.push(forced);
    finding = `One order was inside every limit, so both strategies placed the same single order. Splitting it into five would have received ${fmtTokens(tb - BigInt(forced.tokens))} fewer tokens here: four more network fees cost more than the lower price impact of smaller orders gave back.`;
  } else {
    finding =
      tb > ta
        ? `On this data ${b.orders} smaller orders received ${fmtTokens(tb - ta)} more tokens than one order for the same budget, after ${b.orders - 1} extra network fees, and took ${Math.round(b.waitedMs / MIN)} minutes instead of ${Math.round(a.waitedMs / MIN)}. That depends on the pool being restored between orders, which is measured before each one and never assumed.`
        : `On this data ${b.orders} smaller orders received ${fmtTokens(ta - tb)} fewer tokens than one order.`;
  }
  return { id: script.id, title: script.title, description: script.description, budget: script.budget.toString(), runs, finding };
}

export const compareAll = (): StrategyComparisonDto[] => SCRIPTS.map((s) => compareStrategies(s));
