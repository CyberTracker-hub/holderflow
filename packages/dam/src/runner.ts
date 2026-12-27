import type { PoolReserves } from "./amm";
import { projectDeposit } from "./amm";
import { BUYBACK_DEFAULTS, WAIT_TEXT, checkOrder, planBuyback, type BuyQuote, type BuybackPolicy } from "./buyback";
import type { DamEvent, DamNetwork, FeesReceived, Proof } from "./events";
import { projectLedger, type DamLedger, type Reservation } from "./ledger";
import { burnDecision, classifyLock, planLpDeposit, verifyPool, type LockEvidence, type PoolIdentity } from "./liquidity";
import { REGIME_DEFAULTS, decideRegime, type ImpactObservation, type RegimeParams } from "./regime";
import { LEVEL2_DEFAULTS, LEVEL2_VERSION, allocateOwnShare, splitCreatorFees, type FeeSplit, type Level2Shares, type LiquidityRegime } from "./split";
import { GLOBAL_PAUSE_FLAG, type DamConfig, type DamJob, type DamStore, type JobData } from "./store";

/**
 * The cycle runner: fees -> cycle -> buyback orders and liquidity -> lock -> section.
 *
 * It advances one persisted step at a time. Each step reads the stored state, does one thing
 * and commits that thing's events together with a compare-and-swap of its job, so stopping at
 * any point leaves a state the next call continues from. The rules are the ones the existing
 * round runner follows:
 *   1. A per-token lease and versioned jobs: two workers cannot both advance one dam.
 *   2. A transaction's signature is stored before it is broadcast.
 *   3. Never resend on doubt: an unknown outcome is looked up by signature. Only a transaction
 *      that provably can no longer land is rebuilt.
 *   4. Books are written from what the landed transaction did, never from the quote.
 */

export type ChainIntent =
  | { kind: "BUY"; mint: string; order: bigint; minOut: bigint }
  | { kind: "BURN"; mint: string; amount: bigint }
  | { kind: "LP_SWAP"; mint: string; pool: string; quoteIn: bigint; minOut: bigint }
  | { kind: "LP_DEPOSIT"; mint: string; pool: string; lpOut: bigint; maxBaseIn: bigint; maxQuoteIn: bigint }
  | { kind: "LP_LOCK"; mint: string; pool: string; lpAmount: bigint };

export interface Effects {
  /** Signed changes of the dam's balances, not counting the network fee and rent. */
  quote: bigint;
  base: bigint;
  lp: bigint;
  networkFee: bigint;
  rent: bigint;
  program: string | null;
  /** For LP_LOCK: what the chain shows about the lock. */
  lock?: LockEvidence;
}

export type Outcome = { status: "FINALIZED"; atMs: number; effects: Effects } | { status: "PENDING" } | { status: "NOT_FOUND" } | { status: "FAILED"; atMs: number; networkFee: bigint; error: string };

export interface DamChain {
  readonly network: DamNetwork;
  readonly simulated: boolean;
  nowMs(): number;
  /** The token's verified AMM pool, or null while it trades on the bonding curve or has none. */
  pool(mint: string): Promise<{ identity: PoolIdentity; reserves: PoolReserves } | null>;
  /** A fresh quote on the token's current venue, or null when there is none. */
  quoteBuy(mint: string, order: bigint): Promise<BuyQuote | null>;
  /** Builds and signs; does not send. The same key always returns the same signature while it is still valid. */
  prepare(intent: ChainIntent, key: string): Promise<{ signature: string; expiresAtMs: number }>;
  broadcast(signature: string): Promise<void>;
  outcome(signature: string): Promise<Outcome>;
}

export interface DamPolicy {
  split: FeeSplit;
  level2: Record<LiquidityRegime, Level2Shares>;
  /** Names `level2`. Written into every cycle opened with it. */
  level2Version: string;
  regime: RegimeParams;
  buyback: BuybackPolicy;
  lp: { slippageBps: number; minBudget: bigint };
  /** Fees below this stay unallocated until more arrive. */
  minCycle: bigint;
  maxAttempts: number;
  lockTtlMs: number;
  expectedPool: { allowedPrograms: string[]; allowedTokenPrograms: string[] };
  /** Nothing is signed while this is false. Accounting still runs. */
  executionEnabled: boolean;
  /** Must be true, in addition, for anything to be signed on mainnet. This assignment never sets it. */
  mainnetExecution: boolean;
}

export const POLICY_DEFAULTS: DamPolicy = {
  split: { ownBps: 8_000, bigDamBps: 2_000 },
  level2: LEVEL2_DEFAULTS,
  level2Version: LEVEL2_VERSION,
  regime: REGIME_DEFAULTS,
  buyback: BUYBACK_DEFAULTS,
  lp: { slippageBps: 100, minBudget: 1_000_000_000n },
  minCycle: 10_000_000n,
  maxAttempts: 5,
  lockTtlMs: 120_000,
  expectedPool: { allowedPrograms: [], allowedTokenPrograms: [] },
  executionEnabled: false,
  mainnetExecution: false,
};

export interface RunnerCtx {
  store: DamStore;
  chain: DamChain;
  policy: DamPolicy;
  /** Identity of this worker, for the lease. */
  owner: string;
  /** Test hook: called after a signature is stored and before it is broadcast. Throwing simulates a crash. */
  beforeBroadcast?: (job: DamJob) => void;
  /** Test hook: called after a broadcast returned and before its outcome is read. */
  afterBroadcast?: (job: DamJob) => void;
}

export interface StepReport {
  progressed: boolean;
  did: string;
}

export interface AdvanceReport {
  mint: string;
  locked: boolean;
  steps: string[];
  /** Why nothing more happens right now, by subject. */
  waiting: Array<{ subject: "CYCLE" | "BUYBACK" | "LIQUIDITY" | "EXECUTION"; code: string; reason: string }>;
}

const proofOf = (chain: DamChain, signature: string | null, program: string | null): Proof => (chain.simulated ? { signature: null, program, simRef: signature } : { signature, program, simRef: null });

const reservations = (jobs: DamJob[]): Reservation[] =>
  jobs.filter((j) => j.reserved > 0n).map((j) => ({ budget: j.kind === "LP" ? ("LIQUIDITY" as const) : ("BUYBACK" as const), amount: j.reserved }));

async function load(store: DamStore, mint: string): Promise<{ config: DamConfig | null; events: DamEvent[]; jobs: DamJob[]; ledger: DamLedger }> {
  const [config, events, jobs] = await Promise.all([store.getConfig(mint), store.events(mint), store.jobs(mint)]);
  return { config, events, jobs, ledger: projectLedger(mint, events, reservations(jobs)) };
}

const ACTIVE_BUY = new Set(["PLANNED", "BUY_SUBMITTED", "BOUGHT", "BURN_SUBMITTED"]);
const ACTIVE_LP = new Set(["PLANNED", "SWAP_SUBMITTED", "SWAPPED", "DEPOSIT_SUBMITTED", "DEPOSITED", "LOCK_SUBMITTED"]);
const SUBMITTED = new Set(["BUY_SUBMITTED", "BURN_SUBMITTED", "SWAP_SUBMITTED", "DEPOSIT_SUBMITTED", "LOCK_SUBMITTED"]);

/* ─────────────── Recording what arrived ─────────────── */

/**
 * Books creator fees that reached a dam. `key` is the payout's identity (the transaction
 * signature, or the test data's id): the same payout reported twice is booked once.
 * A payout Pump has already divided is booked as it arrived and never divided again.
 */
export async function recordFees(
  ctx: Pick<RunnerCtx, "store" | "chain" | "policy">,
  input: { mint: string; key: string; amount: bigint; source: FeesReceived["source"]; atMs?: number; signature?: string | null; bigDamMint?: string | null },
): Promise<{ booked: boolean; own: bigint; bigDam: bigint }> {
  const config = await ctx.store.getConfig(input.mint);
  if (!config) throw new Error(`No dam for ${input.mint}`);
  const atMs = input.atMs ?? ctx.chain.nowMs();
  const base = { mint: input.mint, atMs, network: ctx.chain.network, simulated: ctx.chain.simulated, quoteMint: config.quoteMint, proof: proofOf(ctx.chain, input.signature ?? input.key, null) };
  const events: DamEvent[] = [];
  let own = input.amount;
  let bigDam = 0n;
  if (input.source === "UNDIVIDED" && !config.isBigDam) {
    // Only for fees that arrive whole. The split in force for this coin is the one its config shows, never a new one.
    const split = config.split.ownBps !== null && config.split.bigDamBps !== null && config.split.ownBps + config.split.bigDamBps === 10_000 ? { ownBps: config.split.ownBps, bigDamBps: config.split.bigDamBps } : ctx.policy.split;
    const parts = splitCreatorFees(input.amount, split);
    own = parts.own;
    bigDam = parts.bigDam;
  }
  events.push({ ...base, kind: "FEES_RECEIVED", key: `fee:${input.key}`, amount: input.amount, source: input.source, gross: input.amount, bigDam });
  if (bigDam > 0n && input.bigDamMint) {
    events.push({ ...base, mint: input.bigDamMint, kind: "BIG_DAM_SHARE", key: `big:${input.key}`, amount: bigDam, fromMint: input.mint });
  }
  const result = await ctx.store.commit({ events });
  return { booked: result.appended.includes(`fee:${input.key}`), own, bigDam };
}

export async function recordObservation(ctx: Pick<RunnerCtx, "store" | "chain">, input: { mint: string; pool: string; order: bigint; impactPpm: number | null; source: string; atMs?: number; volatilityPpm?: number | null }): Promise<void> {
  const config = await ctx.store.getConfig(input.mint);
  if (!config) throw new Error(`No dam for ${input.mint}`);
  const atMs = input.atMs ?? ctx.chain.nowMs();
  await ctx.store.commit({
    events: [{ kind: "IMPACT_OBSERVED", key: `obs:${input.mint}:${input.source}:${atMs}`, mint: input.mint, atMs, network: ctx.chain.network, simulated: ctx.chain.simulated, quoteMint: config.quoteMint, proof: { signature: null, program: null, simRef: null }, pool: input.pool, order: input.order, impactPpm: input.impactPpm, source: input.source, ...(input.volatilityPpm !== undefined ? { volatilityPpm: input.volatilityPpm } : {}) }],
  });
}

/* ─────────────── Advancing ─────────────── */

export async function advance(ctx: RunnerCtx, mint: string, maxSteps = 64): Promise<AdvanceReport> {
  const report: AdvanceReport = { mint, locked: false, steps: [], waiting: [] };
  const got = await ctx.store.acquireLock(mint, ctx.owner, ctx.policy.lockTtlMs, ctx.chain.nowMs());
  if (!got) return report;
  report.locked = true;
  try {
    for (let i = 0; i < maxSteps; i++) {
      report.waiting = [];
      const step = await stepOnce(ctx, mint, report);
      if (!step.progressed) break;
      report.steps.push(step.did);
    }
  } finally {
    await ctx.store.releaseLock(mint, ctx.owner);
  }
  return report;
}

const none: StepReport = { progressed: false, did: "" };

async function stepOnce(ctx: RunnerCtx, mint: string, report: AdvanceReport): Promise<StepReport> {
  const state = await load(ctx.store, mint);
  if (!state.config) throw new Error(`No dam for ${mint}`);
  if (state.config.engine !== "DAM") {
    report.waiting.push({ subject: "EXECUTION", code: "LEGACY_ENGINE", reason: "This vault is from before DAM and is run by the Igloo round runner. Nothing is advanced from here." });
    return none;
  }

  // 1. Anything in flight is settled first, paused or not: a sent transaction is a fact to book.
  const inFlight = state.jobs.filter((j) => SUBMITTED.has(j.state)).sort((a, b) => a.createdAtMs - b.createdAtMs)[0];
  if (inFlight) return settle(ctx, state.config, state.ledger, inFlight, report);

  // 2. Fees that are not in a cycle yet.
  const opened = await openCycle(ctx, state.config, state.events, state.ledger, report);
  if (opened.progressed) return opened;

  // 3. New spending needs the switches.
  const paused = state.config.paused || (await ctx.store.getFlag(GLOBAL_PAUSE_FLAG)) === "true";
  if (paused) {
    report.waiting.push({ subject: "EXECUTION", code: "PAUSED", reason: state.config.paused ? (state.config.pauseReason ?? "This dam is paused.") : "All dams are paused." });
    return none;
  }
  if (!ctx.policy.executionEnabled || (ctx.chain.network === "mainnet-beta" && !ctx.policy.mainnetExecution)) {
    report.waiting.push({ subject: "EXECUTION", code: "EXECUTION_DISABLED", reason: ctx.chain.network === "mainnet-beta" ? "Sending to mainnet is switched off." : "Execution is switched off." });
    return none;
  }
  if (state.config.stage !== "ACTIVE") {
    report.waiting.push({ subject: "EXECUTION", code: "NOT_ACTIVE", reason: "The dam is not active until its fee setup is final." });
    return none;
  }

  // Buybacks get the first turn, so a cycle's orders are planned against the pool as it was measured.
  // Whenever no order can move right now, liquidity gets its turn: a waiting buyback never holds a deposit back.
  const buy = await stepBuyback(ctx, state.config, state.jobs, state.events, state.ledger, report);
  if (buy.progressed) return buy;
  return stepLiquidity(ctx, state.config, state.jobs, state.ledger, report);
}

/* ─────────────── Cycles ─────────────── */

async function openCycle(ctx: RunnerCtx, config: DamConfig, events: DamEvent[], ledger: DamLedger, report: AdvanceReport): Promise<StepReport> {
  if (ledger.unallocated <= 0n) return none;
  if (ledger.unallocated < ctx.policy.minCycle) {
    report.waiting.push({ subject: "CYCLE", code: "BELOW_MINIMUM", reason: "The fees received so far are below the smallest amount a cycle allocates." });
    return none;
  }
  const allocated = new Set(events.flatMap((e) => (e.kind === "CYCLE_OPENED" ? e.deposits : [])));
  const pending = events.filter((e) => (e.kind === "FEES_RECEIVED" || e.kind === "BIG_DAM_SHARE") && !allocated.has(e.key));
  const pool = await ctx.chain.pool(config.mint);
  const observations: ImpactObservation[] = events.flatMap((e) => (e.kind === "IMPACT_OBSERVED" ? [{ atMs: e.atMs, pool: e.pool, order: e.order, impactPpm: e.impactPpm, source: e.source, ...(e.volatilityPpm !== undefined ? { volatilityPpm: e.volatilityPpm } : {}) }] : []));
  let regime: LiquidityRegime;
  let regimeReason: string;
  if (!pool) {
    // Before a pool exists there is nothing to measure. The cycle uses the last regime (NORMAL at first) and the liquidity budget waits for the pool.
    regime = ledger.regime ?? "NORMAL";
    regimeReason = "No pool yet: the liquidity budget waits for one.";
  } else {
    const decision = decideRegime({ previous: ledger.regime, pool: pool.identity.address, observations, nowMs: ctx.chain.nowMs(), params: ctx.policy.regime });
    if (!decision.regime) {
      report.waiting.push({ subject: "CYCLE", code: decision.wait ?? "REGIME", reason: decision.reason });
      return none;
    }
    regime = decision.regime;
    regimeReason = decision.reason;
  }
  const own = ledger.unallocated;
  const budgets = allocateOwnShare(own, regime, ctx.policy.level2);
  const number = ledger.cycles + 1;
  const event: DamEvent = {
    kind: "CYCLE_OPENED",
    key: `cycle:${config.mint}:${number}`,
    mint: config.mint,
    atMs: ctx.chain.nowMs(),
    network: ctx.chain.network,
    simulated: ctx.chain.simulated,
    quoteMint: config.quoteMint,
    proof: { signature: null, program: null, simRef: null },
    number,
    regime,
    regimeReason,
    policyVersion: ctx.policy.level2Version,
    deposits: pending.map((e) => e.key),
    own,
    buyback: budgets.buyback,
    liquidity: budgets.liquidity,
    reservoir: budgets.reservoir,
  };
  const result = await ctx.store.commit({ events: [event] });
  return result.appended.length > 0 ? { progressed: true, did: `cycle ${number} opened (${regime})` } : none;
}

/* ─────────────── Buybacks ─────────────── */

function newJob(ctx: RunnerCtx, input: { key: string; mint: string; kind: DamJob["kind"]; reserved: bigint; data: JobData }): DamJob {
  const now = ctx.chain.nowMs();
  return { ...input, state: "PLANNED", version: 1, signature: null, expiresAtMs: null, attempts: 0, waiting: null, waitCode: null, createdAtMs: now, updatedAtMs: now };
}

const next = (job: DamJob, patch: Partial<Omit<DamJob, "version" | "key" | "mint" | "kind">>, nowMs: number): Omit<DamJob, "version"> => {
  const { version: _version, ...rest } = job;
  return { ...rest, ...patch, data: { ...job.data, ...(patch.data ?? {}) }, updatedAtMs: nowMs };
};

/** Waits caused by a measurement are written down as events; waits that are only about timing are not. */
const MEASURED_WAITS = new Set(["IMPACT_TOO_HIGH", "PRICE_ABOVE_REFERENCE", "IMPACT_UNKNOWN", "SIMULATION_FAILED", "STALE_QUOTE", "ZERO_OUTPUT"]);

async function stepBuyback(ctx: RunnerCtx, config: DamConfig, jobs: DamJob[], events: DamEvent[], ledger: DamLedger, report: AdvanceReport): Promise<StepReport> {
  const policy = ctx.policy.buyback;
  const now = ctx.chain.nowMs();
  const active = jobs.filter((j) => j.kind === "BUYBACK_ORDER" && ACTIVE_BUY.has(j.state)).sort((a, b) => a.createdAtMs - b.createdAtMs || (a.data.index ?? 0) - (b.data.index ?? 0));
  const job = active[0];

  if (!job) {
    // Each order reserves its own two network fees (purchase and burn); the first purchase also opens the dam's token account.
    const perOrder = 2n * policy.fixedCostPerOrder;
    const accountCost = ledger.tokens.bought === 0n ? policy.accountCost : 0n;
    const budget = ledger.buyback.available - accountCost - perOrder * BigInt(policy.maxParts);
    if (budget <= 0n) {
      if (ledger.buyback.available > 0n) report.waiting.push({ subject: "BUYBACK", code: "ORDER_TOO_SMALL", reason: WAIT_TEXT.ORDER_TOO_SMALL });
      return none;
    }
    const probe = await ctx.chain.quoteBuy(config.mint, budget);
    const quotes = new Map<bigint, BuyQuote>();
    if (probe) quotes.set(budget, probe);
    // Quotes for every size the plan may consider, all against the same moment.
    if (probe) {
      for (let parts = 2; parts <= policy.maxParts; parts++) {
        const size = budget / BigInt(parts);
        if (size < policy.minOrder) break;
        const q = await ctx.chain.quoteBuy(config.mint, size);
        if (q) quotes.set(size, q);
      }
    }
    const spentInWindow = events.reduce((sum, e) => (e.kind === "BUYBACK_FILLED" && e.atMs > now - policy.windowMs ? sum + e.spent : sum), 0n);
    const plan = planBuyback({ budget, policy, spentInWindow, nowMs: now, quoteFor: probe ? (size) => quotes.get(size) ?? { ...probe, input: size, impactPpm: null } : null });
    if (plan.strategy === "WAIT") {
      report.waiting.push({ subject: "BUYBACK", code: plan.wait ?? "WAIT", reason: plan.reason });
      return none;
    }
    const planNo = jobs.filter((j) => j.kind === "BUYBACK_ORDER" && (j.data.index ?? 0) === 0).length + 1;
    const reference = probe!.mid;
    const createJobs = plan.orders.map((order, index) =>
      newJob(ctx, {
        key: `buy:${config.mint}:${planNo}:${index + 1}`,
        mint: config.mint,
        kind: "BUYBACK_ORDER",
        reserved: order + perOrder + (index === 0 ? accountCost : 0n),
        data: { order, index, parts: plan.orders.length, strategy: plan.strategy === "SINGLE" ? "SINGLE" : "SPLIT", reference: { quote: reference.quote.toString(), base: reference.base.toString() } },
      }),
    );
    const result = await ctx.store.commit({ createJobs });
    return result.ok ? { progressed: true, did: `buyback planned: ${plan.strategy}, ${plan.orders.length} order(s)` } : none;
  }

  if (job.state === "PLANNED") {
    if (job.attempts >= ctx.policy.maxAttempts) {
      report.waiting.push({ subject: "BUYBACK", code: "NEEDS_REVIEW", reason: "This order failed repeatedly and waits for review." });
      return none;
    }
    const order = job.data.order!;
    const quote = await ctx.chain.quoteBuy(config.mint, order);
    const lastFill = jobs.filter((j) => j.kind === "BUYBACK_ORDER" && j.key.split(":").slice(0, 3).join(":") === job.key.split(":").slice(0, 3).join(":") && j.state !== "PLANNED").sort((a, b) => b.updatedAtMs - a.updatedAtMs)[0];
    const check = checkOrder({
      order,
      quote,
      policy,
      nowMs: now,
      reference: job.data.reference ? { quote: BigInt(job.data.reference.quote), base: BigInt(job.data.reference.base) } : null,
      // The job's own reservation is the money it may use.
      available: job.reserved,
      lastOrderAtMs: lastFill ? lastFill.updatedAtMs : null,
    });
    if (!check.ok) {
      report.waiting.push({ subject: "BUYBACK", code: check.wait!, reason: check.reason });
      if (job.waitCode !== check.wait) {
        // The wait is written down once per reason, with the measurement that caused it.
        const waited: DamEvent | null = !MEASURED_WAITS.has(check.wait!) ? null : { kind: "BUYBACK_WAITED", key: `wait:${job.key}:${job.attempts}:${check.wait}:${now}`, mint: config.mint, atMs: now, network: ctx.chain.network, simulated: ctx.chain.simulated, quoteMint: config.quoteMint, proof: { signature: null, program: null, simRef: null }, code: check.wait!, reason: check.reason, impactPpm: quote?.impactPpm ?? null };
        await ctx.store.commit({ events: waited ? [waited] : [], job: { key: job.key, version: job.version, next: next(job, { waiting: check.reason, waitCode: check.wait }, now) } });
      }
      return none;
    }
    return submit(ctx, job, { kind: "BUY", mint: config.mint, order, minOut: check.minOut }, "BUY_SUBMITTED", { step: "BUY", minOut: check.minOut, impactPpm: quote!.impactPpm });
  }

  if (job.state === "BOUGHT") {
    const amount = job.data.plannedBurn ?? 0n;
    if (amount <= 0n) {
      const result = await ctx.store.commit({ job: { key: job.key, version: job.version, next: next(job, { state: "DONE", reserved: 0n, waiting: null, waitCode: null }, now) } });
      return result.ok ? { progressed: true, did: `${job.key}: nothing to burn` } : none;
    }
    if (job.attempts >= ctx.policy.maxAttempts) {
      report.waiting.push({ subject: "BUYBACK", code: "NEEDS_REVIEW", reason: "The burn failed repeatedly and waits for review." });
      return none;
    }
    return submit(ctx, job, { kind: "BURN", mint: config.mint, amount }, "BURN_SUBMITTED", { step: "BURN" });
  }
  return none;
}

async function submit(ctx: RunnerCtx, job: DamJob, intent: ChainIntent, state: DamJob["state"], data: JobData): Promise<StepReport> {
  const now = ctx.chain.nowMs();
  if (job.attempts >= ctx.policy.maxAttempts) return none;
  const prepared = await ctx.chain.prepare(intent, `${job.key}:${data.step}:${job.attempts}`);
  // Rule 2: the signature is stored, with the transition, before anything is sent.
  const result = await ctx.store.commit({ job: { key: job.key, version: job.version, next: next(job, { state, signature: prepared.signature, expiresAtMs: prepared.expiresAtMs, waiting: null, waitCode: null, data }, now) } });
  if (!result.ok) return none;
  const stored = { ...job, state, signature: prepared.signature };
  ctx.beforeBroadcast?.(stored);
  try {
    await ctx.chain.broadcast(prepared.signature);
  } catch {
    // Unknown outcome. Rule 3: the next step looks the signature up; nothing is sent again here.
  }
  ctx.afterBroadcast?.(stored);
  return { progressed: true, did: `${job.key}: ${intent.kind} sent` };
}

/* ─────────────── Liquidity ─────────────── */

async function stepLiquidity(ctx: RunnerCtx, config: DamConfig, jobs: DamJob[], ledger: DamLedger, report: AdvanceReport): Promise<StepReport> {
  const now = ctx.chain.nowMs();
  const job = jobs.filter((j) => j.kind === "LP" && ACTIVE_LP.has(j.state)).sort((a, b) => a.createdAtMs - b.createdAtMs)[0];

  if (!job) {
    if (ledger.liquidity.available <= 0n) return none;
    // What a deposit left over stays in the budget until it is worth a deposit of its own.
    if (ledger.liquidity.available < ctx.policy.lp.minBudget) {
      report.waiting.push({ subject: "LIQUIDITY", code: "LP_BUDGET_TOO_SMALL", reason: "The liquidity budget is below the smallest deposit. It is kept for the next cycle." });
      return none;
    }
    const number = jobs.filter((j) => j.kind === "LP").length + 1;
    const created = newJob(ctx, { key: `lp:${config.mint}:${number}`, mint: config.mint, kind: "LP", reserved: ledger.liquidity.available, data: { budget: ledger.liquidity.available, heldBase: ledger.liquidity.tokensHeld, heldQuote: ledger.liquidity.available } });
    const result = await ctx.store.commit({ createJobs: [created] });
    return result.ok ? { progressed: true, did: `liquidity job ${number} created` } : none;
  }

  const found = await ctx.chain.pool(config.mint);
  const wait = async (code: string, reason: string): Promise<StepReport> => {
    report.waiting.push({ subject: "LIQUIDITY", code, reason });
    if (job.waitCode !== code) await ctx.store.commit({ job: { key: job.key, version: job.version, next: next(job, { waiting: reason, waitCode: code }, now) } });
    return none;
  };

  if (job.state === "PLANNED") {
    // A waiting job takes in the liquidity budget of later cycles, so one deposit is made, not many small ones.
    if (ledger.liquidity.available > 0n) {
      const budget = job.data.budget! + ledger.liquidity.available;
      const result = await ctx.store.commit({ job: { key: job.key, version: job.version, next: next(job, { reserved: job.reserved + ledger.liquidity.available, data: { budget, heldQuote: budget } }, now) } });
      return result.ok ? { progressed: true, did: `${job.key}: budget raised` } : none;
    }
    if (!found) return wait("WAITING_FOR_POOL", "Waiting for pool: the token has no verified pool yet. The liquidity budget is kept until it does.");
    const verified = verifyPool(found.identity, { mint: config.mint, decimals: config.decimals, quoteMint: config.quoteMint, quoteDecimals: config.quoteDecimals, ...ctx.policy.expectedPool });
    if (!verified.ok) return wait("POOL_NOT_VERIFIED", `The pool found is not verified as this token's pool (${verified.problems.join(", ")}).`);
    if (job.data.budget! < ctx.policy.lp.minBudget) return wait("LP_BUDGET_TOO_SMALL", "The liquidity budget is below the smallest deposit.");
    if (job.attempts >= ctx.policy.maxAttempts) return wait("NEEDS_REVIEW", "The exchange for the deposit failed repeatedly and waits for review.");
    // Two network fees are kept back for the deposit and the lock.
    const usable = job.data.heldQuote! - 3n * ctx.policy.buyback.fixedCostPerOrder;
    const plan = planLpDeposit({ pool: found.reserves, budgetQuote: usable, heldBase: job.data.heldBase ?? 0n, slippageBps: ctx.policy.lp.slippageBps });
    if (plan.swapQuote <= 0n) {
      const result = await ctx.store.commit({ job: { key: job.key, version: job.version, next: next(job, { state: "SWAPPED", waiting: null, waitCode: null, data: { pool: found.identity.address } }, now) } });
      return result.ok ? { progressed: true, did: `${job.key}: no exchange needed` } : none;
    }
    return submit(ctx, job, { kind: "LP_SWAP", mint: config.mint, pool: found.identity.address, quoteIn: plan.swapQuote, minOut: plan.minBaseFromSwap }, "SWAP_SUBMITTED", { step: "SWAP", pool: found.identity.address });
  }

  if (job.state === "SWAPPED") {
    if (!found) return wait("WAITING_FOR_POOL", "Waiting for pool.");
    if (job.attempts >= ctx.policy.maxAttempts) return wait("NEEDS_REVIEW", "The deposit failed repeatedly and waits for review. The exchanged tokens are kept for it.");
    const usableQuote = job.data.heldQuote! - 2n * ctx.policy.buyback.fixedCostPerOrder;
    const deposit = projectDeposit(found.reserves, job.data.heldBase ?? 0n, usableQuote > 0n ? usableQuote : 0n);
    // Ask for slightly fewer LP tokens than projected so that a small move of the pool still fits inside both maximums.
    const lpOut = (deposit.lpOut * (10_000n - BigInt(ctx.policy.lp.slippageBps))) / 10_000n;
    if (lpOut <= 0n) return wait("LP_BUDGET_TOO_SMALL", "What is in hand is too little for a deposit.");
    return submit(ctx, job, { kind: "LP_DEPOSIT", mint: config.mint, pool: found.identity.address, lpOut, maxBaseIn: job.data.heldBase ?? 0n, maxQuoteIn: usableQuote }, "DEPOSIT_SUBMITTED", { step: "DEPOSIT", pool: found.identity.address });
  }

  if (job.state === "DEPOSITED") {
    if (job.waitCode === "LOCK_UNVERIFIED") {
      report.waiting.push({ subject: "LIQUIDITY", code: "LOCK_UNVERIFIED", reason: job.waiting ?? "Lock unverified." });
      return none;
    }
    if (job.attempts >= ctx.policy.maxAttempts) return wait("LOCK_PENDING", "Lock pending: locking failed repeatedly and waits for review. The deposit is confirmed; nothing counts as a permanent section yet.");
    return submit(ctx, job, { kind: "LP_LOCK", mint: config.mint, pool: job.data.pool!, lpAmount: job.data.lpReceived! }, "LOCK_SUBMITTED", { step: "LOCK" });
  }
  return none;
}

/* ─────────────── Settling a transaction that was sent ─────────────── */

const PREVIOUS: Record<string, DamJob["state"]> = { BUY_SUBMITTED: "PLANNED", BURN_SUBMITTED: "BOUGHT", SWAP_SUBMITTED: "PLANNED", DEPOSIT_SUBMITTED: "SWAPPED", LOCK_SUBMITTED: "DEPOSITED" };

async function settle(ctx: RunnerCtx, config: DamConfig, ledger: DamLedger, job: DamJob, report: AdvanceReport): Promise<StepReport> {
  const now = ctx.chain.nowMs();
  const subject = job.kind === "LP" ? "LIQUIDITY" : "BUYBACK";
  const outcome = await ctx.chain.outcome(job.signature!);
  const base = { mint: config.mint, network: ctx.chain.network, simulated: ctx.chain.simulated, quoteMint: config.quoteMint };

  if (outcome.status === "PENDING") {
    report.waiting.push({ subject, code: "CONFIRMING", reason: "A transaction is sent and not final yet." });
    return none;
  }
  if (outcome.status === "NOT_FOUND") {
    if (job.expiresAtMs !== null && now > job.expiresAtMs) {
      // Provably dead: it can no longer land, so the step may be built again.
      const result = await ctx.store.commit({ job: { key: job.key, version: job.version, next: next(job, { state: PREVIOUS[job.state]!, signature: null, expiresAtMs: null, attempts: job.attempts + 1 }, now) } });
      return result.ok ? { progressed: true, did: `${job.key}: transaction expired unseen, step reopened` } : none;
    }
    report.waiting.push({ subject, code: "OUTCOME_UNKNOWN", reason: "A transaction was sent and has not been seen yet. Nothing is sent again until it has landed or can no longer land." });
    return none;
  }
  if (outcome.status === "FAILED") {
    const events: DamEvent[] = [];
    if (job.state === "LOCK_SUBMITTED") {
      events.push({ ...base, kind: "LP_LOCK_FAILED", key: `lockfail:${job.signature}`, atMs: outcome.atMs, proof: proofOf(ctx.chain, job.signature, null), job: job.key, deposit: job.data.depositKey!, reason: outcome.error, networkFee: outcome.networkFee });
    } else if (outcome.networkFee > 0n) {
      events.push({ ...base, kind: "COST_BOOKED", key: `cost:${job.signature}`, atMs: outcome.atMs, proof: proofOf(ctx.chain, job.signature, null), budget: job.kind === "LP" ? "LIQUIDITY" : "BUYBACK", networkFee: outcome.networkFee, reason: outcome.error });
    }
    // The fee came out of the job's reservation where it has one.
    const reserved = job.reserved > outcome.networkFee ? job.reserved - outcome.networkFee : 0n;
    const lockFailed = job.state === "LOCK_SUBMITTED";
    const data: JobData = job.kind === "LP" && job.data.heldQuote !== undefined && job.state !== "LOCK_SUBMITTED" ? { heldQuote: job.data.heldQuote - outcome.networkFee } : {};
    const result = await ctx.store.commit({ events, job: { key: job.key, version: job.version, next: next(job, { state: PREVIOUS[job.state]!, signature: null, expiresAtMs: null, attempts: job.attempts + 1, reserved, waiting: lockFailed ? "Lock pending: the lock transaction failed. Only the lock is tried again." : null, waitCode: lockFailed ? "LOCK_PENDING" : null, data }, now) } });
    return result.ok ? { progressed: true, did: `${job.key}: transaction failed (${outcome.error}), step reopened` } : none;
  }

  const fx = outcome.effects;
  const proof = proofOf(ctx.chain, job.signature, fx.program);
  const at = outcome.atMs;

  if (job.state === "BUY_SUBMITTED") {
    const spent = -fx.quote;
    const tokens = fx.base;
    const d = burnDecision({ spent, bought: tokens, lockedBefore: ledger.tokens.locked, line: ledger.line });
    const event: DamEvent = { ...base, kind: "BUYBACK_FILLED", key: `fill:${job.key}`, atMs: at, proof, order: job.key, spent, tokens, networkFee: fx.networkFee, rent: fx.rent, impactPpm: job.data.impactPpm ?? null, strategy: job.data.strategy ?? "SINGLE", decision: d.decision, plannedBurn: d.burn };
    // What the order did not use goes back to the budget; one network fee stays reserved for the burn.
    const result = await ctx.store.commit({ events: [event], job: { key: job.key, version: job.version, next: next(job, { state: "BOUGHT", signature: null, expiresAtMs: null, attempts: 0, reserved: d.burn > 0n ? ctx.policy.buyback.fixedCostPerOrder : 0n, data: { spent, tokens, decision: d.decision, plannedBurn: d.burn } }, now) } });
    return result.ok ? { progressed: true, did: `${job.key}: bought ${tokens} for ${spent} (${d.decision})` } : none;
  }
  if (job.state === "BURN_SUBMITTED") {
    const event: DamEvent = { ...base, kind: "TOKENS_BURNED", key: `burn:${job.key}`, atMs: at, proof, order: job.key, amount: -fx.base, networkFee: fx.networkFee };
    const result = await ctx.store.commit({ events: [event], job: { key: job.key, version: job.version, next: next(job, { state: "DONE", signature: null, expiresAtMs: null, reserved: 0n }, now) } });
    return result.ok ? { progressed: true, did: `${job.key}: burned ${-fx.base}` } : none;
  }
  if (job.state === "SWAP_SUBMITTED") {
    const quoteIn = -fx.quote;
    const event: DamEvent = { ...base, kind: "LP_SWAPPED", key: `lpswap:${job.key}:${job.attempts}`, atMs: at, proof, job: job.key, quoteIn, baseOut: fx.base, networkFee: fx.networkFee, rent: fx.rent };
    const heldQuote = job.data.heldQuote! - quoteIn - fx.networkFee - fx.rent;
    const result = await ctx.store.commit({ events: [event], job: { key: job.key, version: job.version, next: next(job, { state: "SWAPPED", signature: null, expiresAtMs: null, attempts: 0, reserved: heldQuote, data: { heldBase: (job.data.heldBase ?? 0n) + fx.base, heldQuote } }, now) } });
    return result.ok ? { progressed: true, did: `${job.key}: exchanged ${quoteIn} for ${fx.base}` } : none;
  }
  if (job.state === "DEPOSIT_SUBMITTED") {
    const depositKey = `lpadd:${job.key}`;
    const event: DamEvent = { ...base, kind: "LIQUIDITY_ADDED", key: depositKey, atMs: at, proof, job: job.key, pool: job.data.pool!, baseIn: -fx.base, quoteIn: -fx.quote, lpReceived: fx.lp, networkFee: fx.networkFee, rent: fx.rent };
    // The quote the deposit did not take is released to the liquidity budget, except what the lock's network fee may need; unused tokens stay held for the next deposit.
    const left = job.data.heldQuote! + fx.quote - fx.networkFee - fx.rent;
    const lockReserve = 2n * ctx.policy.buyback.fixedCostPerOrder;
    const result = await ctx.store.commit({ events: [event], job: { key: job.key, version: job.version, next: next(job, { state: "DEPOSITED", signature: null, expiresAtMs: null, attempts: 0, reserved: left < lockReserve ? (left > 0n ? left : 0n) : lockReserve, data: { depositKey, lpReceived: fx.lp, heldBase: (job.data.heldBase ?? 0n) + fx.base, heldQuote: 0n } }, now) } });
    return result.ok ? { progressed: true, did: `${job.key}: liquidity added, ${fx.lp} LP received` } : none;
  }
  if (job.state === "LOCK_SUBMITTED") {
    const verdict = classifyLock(fx.lock ?? null);
    if (verdict.status === "PERMANENT" || verdict.status === "TIMED") {
      const lpAmount = fx.lock!.lpAmount;
      const event: DamEvent = { ...base, kind: "LP_LOCKED", key: `lplock:${job.key}`, atMs: at, proof, job: job.key, deposit: job.data.depositKey!, pool: job.data.pool!, lpAmount, method: fx.lock!.method, status: verdict.status, unlocksAtMs: fx.lock!.unlocksAtMs, networkFee: fx.networkFee };
      const result = await ctx.store.commit({ events: [event], job: { key: job.key, version: job.version, next: next(job, { state: "LOCKED", signature: null, expiresAtMs: null, reserved: 0n, waiting: null, waitCode: null }, now) } });
      return result.ok ? { progressed: true, did: `${job.key}: ${verdict.label}` } : none;
    }
    // The transaction landed but proves nothing permanent: no section, and no automatic second try.
    const event: DamEvent = { ...base, kind: "LP_LOCK_FAILED", key: `lockfail:${job.signature}`, atMs: at, proof, job: job.key, deposit: job.data.depositKey!, reason: verdict.reason, networkFee: fx.networkFee };
    const result = await ctx.store.commit({ events: [event], job: { key: job.key, version: job.version, next: next(job, { state: "DEPOSITED", signature: null, expiresAtMs: null, waiting: `Lock unverified: ${verdict.reason}`, waitCode: "LOCK_UNVERIFIED" }, now) } });
    return result.ok ? { progressed: true, did: `${job.key}: lock unverified` } : none;
  }
  return none;
}
