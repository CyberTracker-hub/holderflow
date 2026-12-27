import type { BigDamDto, CalendarDayDto, DamDetailDto, DamSummaryDto, EventLineDto, LpStatusDto, RaceDto, ReceiptDto, ReceiptRowDto, SplitDto, WaitingDto } from "./dto";
import type { DamEvent } from "./events";
import { projectLedger, raceWeek, reconcile, type DamLedger, type Reservation } from "./ledger";
import { regimeLabel, splitFigures, type SplitView } from "./split";
import type { DamConfig, DamJob, DamStore } from "./store";
import { GLOBAL_PAUSE_FLAG } from "./store";

/** Read side: turns a dam's events and jobs into what the site shows. Nothing here writes. */

const iso = (ms: number) => new Date(ms).toISOString();

/** A receipt id is the event key without the mint, safe to put in a URL. */
export function receiptId(event: Pick<DamEvent, "key" | "mint">): string {
  return event.key.split(`:${event.mint}`).join("").replace(/[^A-Za-z0-9_-]+/g, "-");
}

export const splitDto = (view: SplitView): SplitDto => ({ status: view.status, label: view.label, figures: splitFigures(view), ownBps: view.ownBps, bigDamBps: view.bigDamBps, otherBps: view.otherBps, reason: view.reason });

const TITLES: Record<DamEvent["kind"], string> = {
  FEES_RECEIVED: "Creator fees received",
  BIG_DAM_SHARE: "Share received by The Big DAM",
  CYCLE_OPENED: "Cycle allocated",
  IMPACT_OBSERVED: "Liquidity measured",
  BUYBACK_FILLED: "Buyback",
  BUYBACK_WAITED: "Buyback waited",
  TOKENS_BURNED: "Tokens burned",
  LP_SWAPPED: "Exchange for liquidity",
  LIQUIDITY_ADDED: "Liquidity added",
  LP_LOCKED: "LP locked",
  LP_LOCK_FAILED: "Lock not completed",
  LEGACY_BLOCK: "Igloo block (before DAM)",
  COST_BOOKED: "Network fee of a failed transaction",
  LEGACY_COST: "Igloo vault cost (before DAM)",
};

const pctOfPpm = (ppm: number | null) => (ppm === null ? "unknown" : `${(ppm / 10_000).toFixed(2)}%`);

export function eventLine(event: DamEvent): EventLineDto {
  // A simulated event never carries a signature, so the site can never build a transaction link for it.
  const base = { id: receiptId(event), kind: event.kind, at: iso(event.atMs), simulated: event.simulated, signature: event.simulated ? null : event.proof.signature, simRef: event.simulated ? event.proof.simRef : null, cycle: event.kind === "CYCLE_OPENED" ? event.number : null };
  switch (event.kind) {
    case "FEES_RECEIVED":
      return { ...base, title: TITLES.FEES_RECEIVED, summary: `q:${event.amount - (event.source === "UNDIVIDED" ? event.bigDam : 0n)}`, tone: "FEE" };
    case "BIG_DAM_SHARE":
      return { ...base, title: TITLES.BIG_DAM_SHARE, summary: `q:${event.amount}`, tone: "FEE" };
    case "CYCLE_OPENED":
      return { ...base, title: `Cycle ${event.number} allocated`, summary: `q:${event.own}`, tone: "CYCLE" };
    case "IMPACT_OBSERVED":
      return { ...base, title: TITLES.IMPACT_OBSERVED, summary: `x:${pctOfPpm(event.impactPpm)} price impact`, tone: "CYCLE" };
    case "BUYBACK_FILLED":
      return { ...base, title: TITLES.BUYBACK_FILLED, summary: `q:${event.spent}`, tone: "BUY" };
    case "BUYBACK_WAITED":
      return { ...base, title: TITLES.BUYBACK_WAITED, summary: `x:${event.impactPpm === null ? event.reason : `${pctOfPpm(event.impactPpm)} price impact`}`, tone: "WAIT" };
    case "TOKENS_BURNED":
      return { ...base, title: TITLES.TOKENS_BURNED, summary: `t:${event.amount}`, tone: "BURN" };
    case "LP_SWAPPED":
      return { ...base, title: TITLES.LP_SWAPPED, summary: `q:${event.quoteIn}`, tone: "LIQUIDITY" };
    case "LIQUIDITY_ADDED":
      return { ...base, title: TITLES.LIQUIDITY_ADDED, summary: `q:${event.quoteIn}`, tone: "LIQUIDITY" };
    case "LP_LOCKED":
      return event.status === "PERMANENT"
        ? { ...base, title: "Section built: LP locked for good", summary: `l:${event.lpAmount}`, tone: "PERMANENT_SECTION" }
        : { ...base, title: `LP locked until ${event.unlocksAtMs ? iso(event.unlocksAtMs).slice(0, 10) : "a date"}`, summary: `l:${event.lpAmount}`, tone: "LOCK_TIMED" };
    case "LP_LOCK_FAILED":
      return { ...base, title: TITLES.LP_LOCK_FAILED, summary: `x:${event.reason}`, tone: "PROBLEM" };
    case "LEGACY_BLOCK":
      return { ...base, title: `Igloo block ${event.number} (before DAM)`, summary: `q:${event.spent}`, tone: "LEGACY" };
    case "COST_BOOKED":
      return { ...base, title: TITLES.COST_BOOKED, summary: `q:${event.networkFee}`, tone: "PROBLEM" };
    case "LEGACY_COST":
      return { ...base, title: TITLES.LEGACY_COST, summary: `q:${event.amount}`, tone: "LEGACY" };
  }
}

/** Events a visitor follows. Measurements and small vault costs are kept out of the activity list. */
const isActivity = (e: DamEvent) => e.kind !== "IMPACT_OBSERVED" && e.kind !== "LEGACY_COST";

const reservationsOf = (jobs: DamJob[]): Reservation[] => jobs.filter((j) => j.reserved > 0n).map((j) => ({ budget: j.kind === "LP" ? ("LIQUIDITY" as const) : ("BUYBACK" as const), amount: j.reserved }));

function lpStatus(ledger: DamLedger, jobs: DamJob[]): LpStatusDto {
  const job = jobs.filter((j) => j.kind === "LP" && j.state !== "LOCKED" && j.state !== "CANCELLED").sort((a, b) => b.createdAtMs - a.createdAtMs)[0];
  if (job) {
    if (job.waitCode === "WAITING_FOR_POOL") return "WAITING_FOR_POOL";
    if (job.waitCode === "LOCK_UNVERIFIED") return "LOCK_UNVERIFIED";
    if (job.state === "DEPOSITED" || job.state === "LOCK_SUBMITTED") return "LOCK_PENDING";
    return "IN_PROGRESS";
  }
  if (ledger.sections.length > 0 || ledger.lp.lockedTimed > 0n) return "LOCKED";
  if (ledger.lp.received > 0n) return "LIQUIDITY_ADDED";
  return "NONE";
}

export function summaryOf(config: DamConfig, events: DamEvent[], jobs: DamJob[]): DamSummaryDto {
  const ledger = projectLedger(config.mint, events, reservationsOf(jobs));
  const last = [...events].reverse().find(isActivity) ?? null;
  return {
    mint: config.mint,
    name: config.name,
    symbol: config.symbol,
    logoUri: config.logoUri,
    network: config.network,
    simulated: config.simulated,
    isBigDam: config.isBigDam,
    stage: config.stage,
    engine: config.engine,
    split: splitDto(config.split),
    decimals: config.decimals,
    quote: { mint: config.quoteMint, symbol: config.quoteSymbol, decimals: config.quoteDecimals },
    sections: ledger.sections.length,
    legacyBlocks: ledger.legacy.blocks,
    received: ledger.received.toString(),
    reservoir: ledger.reservoir.toString(),
    regime: ledger.regime,
    lpStatus: lpStatus(ledger, jobs),
    paused: config.paused,
    lastEvent: last ? eventLine(last) : null,
    createdAt: iso(config.createdAtMs),
    updatedAt: ledger.lastEventAtMs === null ? null : iso(ledger.lastEventAtMs),
  };
}

const budgetDto = (b: { allocated: bigint; spent: bigint; costs: bigint; reserved: bigint; available: bigint }) => ({ allocated: b.allocated.toString(), spent: b.spent.toString(), costs: b.costs.toString(), reserved: b.reserved.toString(), available: b.available.toString() });

export interface DetailOptions {
  globalPause: boolean;
  executionEnabled: boolean;
  /** When the worker advances this dam next, or null when nothing is scheduled. */
  nextEvaluationAtMs: number | null;
  /** Names of the tokens whose shares The Big DAM received. */
  names: Map<string, { name: string | null; symbol: string | null }>;
}

export function detailOf(config: DamConfig, events: DamEvent[], jobs: DamJob[], options: DetailOptions): DamDetailDto {
  const ledger = projectLedger(config.mint, events, reservationsOf(jobs));
  const rec = reconcile(ledger);
  const summary = summaryOf(config, events, jobs);
  const waiting: WaitingDto[] = [];
  const buyJobs = jobs.filter((j) => j.kind === "BUYBACK_ORDER").sort((a, b) => a.createdAtMs - b.createdAtMs || (a.data.index ?? 0) - (b.data.index ?? 0));
  const openBuys = buyJobs.filter((j) => j.state !== "DONE" && j.state !== "CANCELLED");
  const lpJob = jobs.filter((j) => j.kind === "LP" && j.state !== "LOCKED" && j.state !== "CANCELLED").sort((a, b) => b.createdAtMs - a.createdAtMs)[0] ?? null;
  for (const j of openBuys) if (j.waiting) waiting.push({ subject: "BUYBACK", code: j.waitCode ?? "WAIT", reason: j.waiting });
  if (lpJob?.waiting) waiting.push({ subject: "LIQUIDITY", code: lpJob.waitCode ?? "WAIT", reason: lpJob.waiting });

  let state: DamDetailDto["nextBuyback"]["state"] = "IDLE";
  let reason = "Nothing to buy with: the buyback budget is empty.";
  const paused = config.paused || options.globalPause;
  if (paused) {
    state = "PAUSED";
    reason = config.paused ? (config.pauseReason ?? "This dam is paused.") : "All dams are paused.";
  } else if (!options.executionEnabled) {
    state = "DISABLED";
    reason = "Execution is switched off in this environment. The books still update.";
  } else if (config.stage !== "ACTIVE") {
    reason = "The dam is not active until its fee setup is final.";
  } else if (openBuys.some((j) => j.state === "BUY_SUBMITTED" || j.state === "BURN_SUBMITTED")) {
    state = "CONFIRMING";
    reason = "A transaction is sent and not final yet.";
  } else if (openBuys.some((j) => j.waiting)) {
    state = "WAITING";
    reason = openBuys.find((j) => j.waiting)!.waiting!;
  } else if (openBuys.length > 0) {
    state = "PLANNED";
    reason = `${openBuys.length} order${openBuys.length === 1 ? "" : "s"} planned. Each is quoted again before it is sent.`;
  } else if (ledger.buyback.available > 0n) {
    state = "PLANNED";
    reason = "The budget is evaluated at the next look: one order, several, or wait.";
  }

  return {
    ...summary,
    creator: config.creator,
    vault: config.vault,
    pool: config.pool,
    supply: config.supply.toString(),
    ledger: {
      received: ledger.received.toString(),
      receivedBySource: { pumpDistributed: ledger.receivedBySource.pumpDistributed.toString(), undivided: ledger.receivedBySource.undivided.toString(), direct: ledger.receivedBySource.direct.toString() },
      owedToBigDam: ledger.owedToBigDam.toString(),
      bigDamReceived: ledger.bigDamReceived.toString(),
      unallocated: ledger.unallocated.toString(),
      cycles: ledger.cycles,
      buyback: budgetDto(ledger.buyback),
      liquidity: { ...budgetDto(ledger.liquidity), swappedQuote: ledger.liquidity.swappedQuote.toString(), depositedQuote: ledger.liquidity.depositedQuote.toString(), tokensBought: ledger.liquidity.tokensBought.toString(), tokensDeposited: ledger.liquidity.tokensDeposited.toString(), tokensHeld: ledger.liquidity.tokensHeld.toString() },
      reservoir: ledger.reservoir.toString(),
      tokens: { bought: ledger.tokens.bought.toString(), burned: ledger.tokens.burned.toString(), locked: ledger.tokens.locked.toString() },
      lp: { received: ledger.lp.received.toString(), lockedPermanent: ledger.lp.lockedPermanent.toString(), lockedTimed: ledger.lp.lockedTimed.toString(), unlocked: ledger.lp.unlocked.toString() },
      legacy: { blocks: ledger.legacy.blocks, spent: ledger.legacy.spent.toString(), tokens: ledger.legacy.tokens.toString(), burned: ledger.legacy.burned.toString(), costs: ledger.legacy.costs.toString() },
    },
    reconciliation: { ok: rec.ok, difference: rec.difference.toString(), overdrawn: rec.overdrawn, expected: { quote: rec.expected.quote.toString(), tokens: rec.expected.tokens.toString(), lp: rec.expected.lp.toString() } },
    sectionList: ledger.sections.map((s) => ({ id: receiptId({ key: s.key, mint: config.mint }), lpAmount: s.lpAmount.toString(), lockedSharePpm: s.lockedSharePpm, valueQuote: s.valueQuote.toString(), at: iso(s.atMs), method: s.method, simulated: s.simulated })),
    waiting,
    nextBuyback: {
      state,
      reason,
      available: ledger.buyback.available.toString(),
      orders: openBuys.map((j) => ({ id: j.key.split(`:${config.mint}`).join("").replace(/[^A-Za-z0-9_-]+/g, "-"), size: (j.data.order ?? 0n).toString(), state: j.state, waiting: j.waiting })),
      nextEvaluationAt: options.nextEvaluationAtMs === null ? null : iso(options.nextEvaluationAtMs),
    },
    liquidityJob: lpJob ? { state: lpJob.state, waiting: lpJob.waiting, budget: (lpJob.data.budget ?? 0n).toString(), heldBase: (lpJob.data.heldBase ?? 0n).toString(), heldQuote: (lpJob.data.heldQuote ?? 0n).toString() } : null,
    contributors: [...ledger.bigDamByMint.entries()].map(([mint, amount]) => ({ mint, name: options.names.get(mint)?.name ?? null, symbol: options.names.get(mint)?.symbol ?? null, amount: amount.toString() })).sort((a, b) => (BigInt(b.amount) > BigInt(a.amount) ? 1 : -1)),
  };
}

/* ─────────────── Receipts ─────────────── */

const q = (label: string, value: bigint): ReceiptRowDto => ({ label, value: value.toString(), unit: "QUOTE" });
const t = (label: string, value: bigint): ReceiptRowDto => ({ label, value: value.toString(), unit: "TOKEN" });
const lp = (label: string, value: bigint): ReceiptRowDto => ({ label, value: value.toString(), unit: "LP" });
const text = (label: string, value: string): ReceiptRowDto => ({ label, value, unit: "TEXT" });

function rowsOf(e: DamEvent): { rows: ReceiptRowDto[]; note: string | null } {
  switch (e.kind) {
    case "FEES_RECEIVED":
      return e.source === "UNDIVIDED"
        ? { rows: [q("Creator fees in", e.gross), q("To this token's dam", e.amount - e.bigDam), q("To The Big DAM", e.bigDam)], note: "These fees arrived whole in the test data and were divided here once. On a live token Pump pays each receiver directly and nothing is divided again." }
        : e.source === "PUMP_DISTRIBUTED"
          ? { rows: [q("Received by this dam", e.amount), text("Divided by", "Pump, before it arrived")], note: "Pump paid each receiver its share. This is the dam's part; it is not divided again." }
          : { rows: [q("Received by this dam", e.amount), text("Kind", "Direct deposit, not a creator fee")], note: null };
    case "BIG_DAM_SHARE":
      return { rows: [q("Received by The Big DAM", e.amount), text("From token", e.fromMint)], note: null };
    case "CYCLE_OPENED":
      return {
        rows: [q("Allocated in this cycle", e.own), text("Market condition, frozen for the cycle", regimeLabel(e.regime)), ...(e.policyVersion ? [text("Table of shares", `version ${e.policyVersion}`)] : []), q("Buyback budget", e.buyback), q("Liquidity budget", e.liquidity), q("Reservoir", e.reservoir), text("Why this level", e.regimeReason)],
        note: "Budgets are before execution costs. Costs and anything unused stay in the books of the budget they belong to.",
      };
    case "BUYBACK_FILLED":
      return {
        rows: [q("Spent", e.spent), t("Tokens bought", e.tokens), text("Price impact measured before sending", pctOfPpm(e.impactPpm)), q("Network fee", e.networkFee), ...(e.rent > 0n ? [q("Account rent", e.rent)] : []), text("Strategy", e.strategy === "SPLIT" ? "One of several smaller orders" : e.strategy === "LEGACY" ? "Igloo round" : "One order"), text("Decision", e.decision === "SEAL" ? "Seal: burn everything the dam holds" : "Fracture: burn half of this purchase, lock the rest"), t("Burn planned", e.plannedBurn)],
        note: "Bought, locked and burned are separate facts with separate receipts. Tokens bought for liquidity are never counted here.",
      };
    case "BUYBACK_WAITED":
      return { rows: [text("Decision", "Wait"), text("Price impact measured", pctOfPpm(e.impactPpm)), text("Reason", e.reason)], note: "Nothing was spent." };
    case "TOKENS_BURNED":
      return { rows: [t("Burned", e.amount), q("Network fee", e.networkFee)], note: null };
    case "LP_SWAPPED":
      return { rows: [q("Exchanged for the token", e.quoteIn), t("Tokens received for the deposit", e.baseOut), q("Network fee", e.networkFee)], note: "This exchange prepares a liquidity deposit. It is not a buyback and nothing from it is burned." };
    case "LIQUIDITY_ADDED":
      return { rows: [q("Deposited", e.quoteIn), t("Tokens deposited", e.baseIn), lp("LP tokens received", e.lpReceived), text("Pool", e.pool), q("Network fee", e.networkFee)], note: "Liquidity added is not yet a permanent section. That takes separate proof of a permanent lock." };
    case "LP_LOCKED":
      return {
        rows: [lp("LP tokens locked", e.lpAmount), text("Method", e.method === "LP_BURN" ? "LP tokens burned" : e.method === "LOCK_PROGRAM_PERMANENT" ? "Lock program, no authority, no end date" : "Lock program with an end date"), text("Pool", e.pool), ...(e.unlocksAtMs ? [text("Unlocks", iso(e.unlocksAtMs).slice(0, 10))] : []), q("Network fee", e.networkFee)],
        note: e.status === "PERMANENT" ? "A lock applies to these LP tokens only. It does not guarantee any value in the pool or any price for the token." : "A time lock ends, so it is not a permanent section.",
      };
    case "LP_LOCK_FAILED":
      return { rows: [text("Result", "No permanent section"), text("Reason", e.reason), q("Network fee", e.networkFee)], note: "The deposit stays confirmed. Only the lock step is tried again." };
    case "LEGACY_BLOCK":
      return { rows: [q("Spent", e.spent), t("Tokens bought", e.tokens), t("Burned", e.burned), text("Decision", e.decision === "SEAL" ? "Seal" : e.decision === "FRACTURE" ? "Fracture" : "Not recorded")], note: "Built by Igloo before DAM. Kept as history; it is not a DAM section." };
    case "COST_BOOKED":
      return { rows: [q("Network fee", e.networkFee), text("Budget charged", e.budget === "BUYBACK" ? "Buyback" : "Liquidity"), text("What failed", e.reason)], note: null };
    case "LEGACY_COST":
      return { rows: [q("Paid by the vault", e.amount), text("For", e.reason)], note: "Paid by the Igloo vault before DAM, outside any round." };
    case "IMPACT_OBSERVED":
      return { rows: [q("Reference order", e.order), text("Price impact", pctOfPpm(e.impactPpm)), text("Pool", e.pool), text("Source", e.source)], note: null };
  }
}

/** The receipts that explain one event: what paid for it and what came of it. */
function trailOf(event: DamEvent, events: DamEvent[]): DamEvent[] {
  const by = new Map(events.map((e) => [e.key, e]));
  const cycles = events.filter((e) => e.kind === "CYCLE_OPENED");
  const cycleBefore = (atMs: number) => [...cycles].reverse().find((c) => c.atMs <= atMs) ?? null;
  const out = new Map<string, DamEvent>();
  const add = (e: DamEvent | null | undefined) => e && out.set(e.key, e);
  const addCycle = (atMs: number) => {
    const cycle = cycleBefore(atMs);
    if (cycle && cycle.kind === "CYCLE_OPENED") {
      for (const key of cycle.deposits) add(by.get(key));
      add(cycle);
    }
  };
  if (event.kind === "CYCLE_OPENED") {
    for (const key of event.deposits) add(by.get(key));
    add(event);
  } else if (event.kind === "FEES_RECEIVED" || event.kind === "BIG_DAM_SHARE") {
    add(event);
    add(cycles.find((c) => c.kind === "CYCLE_OPENED" && c.deposits.includes(event.key)));
  } else if (event.kind === "BUYBACK_FILLED" || event.kind === "TOKENS_BURNED" || event.kind === "BUYBACK_WAITED") {
    addCycle(event.atMs);
    const order = event.kind === "BUYBACK_WAITED" ? null : event.kind === "BUYBACK_FILLED" ? event.order : event.order;
    for (const e of events) if (order && ((e.kind === "BUYBACK_FILLED" && e.order === order) || (e.kind === "TOKENS_BURNED" && e.order === order))) add(e);
    add(event);
  } else if (event.kind === "LP_SWAPPED" || event.kind === "LIQUIDITY_ADDED" || event.kind === "LP_LOCKED" || event.kind === "LP_LOCK_FAILED") {
    const job = event.job;
    const first = events.find((e) => (e.kind === "LP_SWAPPED" || e.kind === "LIQUIDITY_ADDED") && e.job === job);
    addCycle(first ? first.atMs : event.atMs);
    for (const e of events) if ((e.kind === "LP_SWAPPED" || e.kind === "LIQUIDITY_ADDED" || e.kind === "LP_LOCKED" || e.kind === "LP_LOCK_FAILED") && e.job === job) add(e);
  } else add(event);
  return [...out.values()].sort((a, b) => a.atMs - b.atMs);
}

export function receiptOf(config: DamConfig, events: DamEvent[], id: string, bigDamMint: string | null): ReceiptDto | null {
  const event = events.find((e) => receiptId(e) === id);
  if (!event) return null;
  const { rows, note } = rowsOf(event);
  const line = eventLine(event);
  const paidBigDam = event.kind === "FEES_RECEIVED" && event.source === "UNDIVIDED" && event.bigDam > 0n && bigDamMint;
  return {
    id,
    mint: config.mint,
    name: config.name,
    symbol: config.symbol,
    decimals: config.decimals,
    quote: { mint: config.quoteMint, symbol: config.quoteSymbol, decimals: config.quoteDecimals },
    kind: event.kind,
    title: line.title,
    at: iso(event.atMs),
    status: event.simulated ? "SIMULATED" : "CONFIRMED",
    network: event.network,
    program: event.proof.program,
    // A simulated event never carries a signature, so the site can never build a transaction link for it.
    signature: event.simulated ? null : event.proof.signature,
    simRef: event.simulated ? event.proof.simRef : null,
    rows,
    note,
    trail: trailOf(event, events).map(eventLine),
    bigDam: paidBigDam ? { mint: bigDamMint, receiptId: receiptId({ key: event.key.replace(/^fee:/, "big:"), mint: bigDamMint }) } : null,
  };
}

export function calendarOf(events: DamEvent[]): CalendarDayDto[] {
  const days = new Map<string, CalendarDayDto>();
  const day = (atMs: number) => {
    const key = iso(atMs).slice(0, 10);
    let d = days.get(key);
    if (!d) {
      d = { day: key, buybacks: 0, burns: 0, deposits: 0, locks: 0, legacyBlocks: 0, burned: "0" };
      days.set(key, d);
    }
    return d;
  };
  for (const e of events) {
    if (e.kind === "BUYBACK_FILLED") day(e.atMs).buybacks += 1;
    else if (e.kind === "TOKENS_BURNED") {
      const d = day(e.atMs);
      d.burns += 1;
      d.burned = (BigInt(d.burned) + e.amount).toString();
    } else if (e.kind === "LIQUIDITY_ADDED") day(e.atMs).deposits += 1;
    else if (e.kind === "LP_LOCKED") day(e.atMs).locks += 1;
    else if (e.kind === "LEGACY_BLOCK") {
      const d = day(e.atMs);
      d.legacyBlocks += 1;
      if (e.burned > 0n) {
        d.burns += 1;
        d.burned = (BigInt(d.burned) + e.burned).toString();
      }
    }
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/* ─────────────── Whole-site reads ─────────────── */

export interface DamReader {
  list(): Promise<DamSummaryDto[]>;
  detail(mint: string): Promise<DamDetailDto | null>;
  activity(mint: string): Promise<EventLineDto[] | null>;
  receipt(mint: string, id: string): Promise<ReceiptDto | null>;
  calendar(mint: string): Promise<CalendarDayDto[] | null>;
  race(atMs: number): Promise<RaceDto>;
  bigDam(): Promise<BigDamDto>;
}

export function createReader(store: DamStore, options: { executionEnabled: boolean; nextEvaluationAtMs?: () => number | null }): DamReader {
  const names = async () => new Map((await store.listConfigs()).map((c) => [c.mint, { name: c.name, symbol: c.symbol }]));
  const detailOptions = async () => ({ globalPause: (await store.getFlag(GLOBAL_PAUSE_FLAG)) === "true", executionEnabled: options.executionEnabled, nextEvaluationAtMs: options.nextEvaluationAtMs?.() ?? null, names: await names() });
  const one = async (mint: string) => {
    const config = await store.getConfig(mint);
    if (!config) return null;
    const [events, jobs] = await Promise.all([store.events(mint), store.jobs(mint)]);
    return { config, events, jobs };
  };
  const reader: DamReader = {
    async list() {
      const configs = (await store.listConfigs()).filter((c) => c.listed);
      const rows = await Promise.all(configs.map(async (c) => summaryOf(c, await store.events(c.mint), await store.jobs(c.mint))));
      return rows.sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt));
    },
    async detail(mint) {
      const d = await one(mint);
      return d ? detailOf(d.config, d.events, d.jobs, await detailOptions()) : null;
    },
    async activity(mint) {
      const d = await one(mint);
      return d ? d.events.filter(isActivity).map(eventLine).reverse() : null;
    },
    async receipt(mint, id) {
      const d = await one(mint);
      if (!d) return null;
      const big = (await store.listConfigs()).find((c) => c.isBigDam && c.network === d.config.network) ?? null;
      return receiptOf(d.config, d.events, id, big && big.mint !== mint ? big.mint : null);
    },
    async calendar(mint) {
      const d = await one(mint);
      return d ? calendarOf(d.events) : null;
    },
    async race(atMs) {
      const configs = (await store.listConfigs()).filter((c) => c.listed);
      const byMint = new Map(configs.map((c) => [c.mint, c]));
      const sections = await Promise.all(configs.map(async (c) => ({ mint: c.mint, sections: projectLedger(c.mint, await store.events(c.mint)).sections })));
      const week = raceWeek(sections, atMs);
      return {
        from: iso(week.fromMs),
        to: iso(week.toMs),
        boards: week.boards.map((board) => {
          const any = configs.find((c) => c.quoteMint === board.quoteMint);
          return {
            quote: { mint: board.quoteMint, symbol: any?.quoteSymbol ?? "?", decimals: any?.quoteDecimals ?? 9 },
            rows: board.rows.map((row) => ({ rank: row.rank, mint: row.mint, name: byMint.get(row.mint)?.name ?? null, symbol: byMint.get(row.mint)?.symbol ?? null, valueQuote: row.valueQuote.toString(), sections: row.sections, simulated: byMint.get(row.mint)?.simulated ?? false })),
          };
        }),
        rule: "Ranked by the value, at deposit, of LP that was verifiably locked for good this week (Monday 00:00 UTC to Monday 00:00 UTC). One deposit split over many transactions scores the same as one. Amounts in different currencies are ranked on separate boards.",
      };
    },
    async bigDam() {
      const configs = await store.listConfigs();
      const big = configs.find((c) => c.isBigDam) ?? null;
      if (!big) return { dam: null, contributors: [], note: "The Big DAM is the main token's own dam. It is not set up in this environment." };
      const dam = await reader.detail(big.mint);
      const byMint = new Map(configs.map((c) => [c.mint, c]));
      return {
        dam,
        contributors: (dam?.contributors ?? []).map((c) => ({ ...c, split: splitDto(byMint.get(c.mint)?.split ?? { status: "UNVERIFIED", label: "Unverified", ownBps: null, bigDamBps: null, otherBps: null, reason: "Unknown token." }) })),
        note: "The Big DAM is the main token's own dam. What it receives from other tokens is used the way any dam's fees are: buybacks of the main token, its liquidity and its Reservoir. The figures below are its own ledger.",
      };
    },
  };
  return reader;
}
