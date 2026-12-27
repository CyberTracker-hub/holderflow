import type { CycleOpened, DamEvent, LiquidityAdded, LpLocked } from "./events";
import type { LiquidityRegime } from "./split";

/**
 * A dam's books, computed from its confirmed events. Budgets are before execution costs; each
 * budget then shows what it spent, what the spending cost, what is reserved by work in flight
 * and what is left. Costs, unused funds and rounding all stay visible: every unit that came in
 * is in exactly one place.
 */

export interface Budget {
  allocated: bigint;
  /** Quote that bought tokens (buyback) or entered the pool or was exchanged for it (liquidity). */
  spent: bigint;
  /** Network fees and rent paid by this budget. */
  costs: bigint;
  /** Held by jobs in flight. Not available for new work. */
  reserved: bigint;
  available: bigint;
}

export interface DamSection {
  /** The lock event's key: one section per lock, never two. */
  key: string;
  deposit: string;
  pool: string;
  lpAmount: bigint;
  /** Share of the deposit's LP tokens this lock covers, parts per million. */
  lockedSharePpm: number;
  /** Comparable value at deposit: both sides at the pool price when deposited (twice the quote side), for the locked share. */
  valueQuote: bigint;
  quoteMint: string;
  atMs: number;
  simulated: boolean;
  method: string;
}

export interface DamLedger {
  mint: string;
  /** Null until the first event names one. Events in another currency are rejected. */
  quoteMint: string | null;
  /** Creator fees that reached this dam. */
  received: bigint;
  /** Of `received`: creator fees Pump had already divided, and fees that arrived undivided, and plain deposits. */
  receivedBySource: { pumpDistributed: bigint; undivided: bigint; direct: bigint };
  /** Set aside for The Big DAM out of undivided fees. Zero when Pump paid The Big DAM directly. */
  owedToBigDam: bigint;
  /** Received from other tokens (only on The Big DAM's own ledger). */
  bigDamReceived: bigint;
  bigDamByMint: Map<string, bigint>;
  /** Received but not yet in a cycle. */
  unallocated: bigint;
  cycles: number;
  regime: LiquidityRegime | null;
  buyback: Budget;
  liquidity: Budget & {
    /** Quote exchanged for tokens for the deposit. Not a buyback. */
    swappedQuote: bigint;
    /** Quote that entered the pool. */
    depositedQuote: bigint;
    /** Tokens bought for the deposit, deposited, and still held for the next deposit. */
    tokensBought: bigint;
    tokensDeposited: bigint;
    tokensHeld: bigint;
  };
  reservoir: bigint;
  tokens: {
    /** Bought by buybacks. Tokens bought for liquidity are not in here. */
    bought: bigint;
    burned: bigint;
    /** Bought, not burned: locked in the dam until the next seal. */
    locked: bigint;
  };
  lp: {
    received: bigint;
    lockedPermanent: bigint;
    lockedTimed: bigint;
    /** Deposited, not locked yet. */
    unlocked: bigint;
  };
  sections: DamSection[];
  /** What the Igloo round runner did with this vault before DAM. Paid from fees that were never in a DAM cycle. */
  legacy: { blocks: number; spent: bigint; tokens: bigint; burned: bigint; costs: bigint };
  /** The latest purchase price, for the seal/fracture rule. */
  line: { spent: bigint; tokens: bigint } | null;
  lastEventAtMs: number | null;
}

export class LedgerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerError";
  }
}

export interface Reservation {
  budget: "BUYBACK" | "LIQUIDITY";
  amount: bigint;
}

const emptyBudget = (): Budget => ({ allocated: 0n, spent: 0n, costs: 0n, reserved: 0n, available: 0n });

export function projectLedger(mint: string, events: DamEvent[], reservations: Reservation[] = []): DamLedger {
  const l: DamLedger = {
    mint,
    quoteMint: null,
    received: 0n,
    receivedBySource: { pumpDistributed: 0n, undivided: 0n, direct: 0n },
    owedToBigDam: 0n,
    bigDamReceived: 0n,
    bigDamByMint: new Map(),
    unallocated: 0n,
    cycles: 0,
    regime: null,
    buyback: emptyBudget(),
    liquidity: { ...emptyBudget(), swappedQuote: 0n, depositedQuote: 0n, tokensBought: 0n, tokensDeposited: 0n, tokensHeld: 0n },
    reservoir: 0n,
    tokens: { bought: 0n, burned: 0n, locked: 0n },
    lp: { received: 0n, lockedPermanent: 0n, lockedTimed: 0n, unlocked: 0n },
    sections: [],
    legacy: { blocks: 0, spent: 0n, tokens: 0n, burned: 0n, costs: 0n },
    line: null,
    lastEventAtMs: null,
  };
  const seen = new Set<string>();
  const allocated = new Set<string>();
  const feeAmount = new Map<string, bigint>();
  const deposits = new Map<string, LiquidityAdded>();
  const lockedOf = new Map<string, bigint>();

  for (const e of events) {
    // One dam never books another dam's events, and a repeated key changes nothing.
    if (e.mint !== mint) throw new LedgerError(`Event ${e.key} belongs to ${e.mint}, not ${mint}`);
    if (seen.has(e.key)) continue;
    seen.add(e.key);
    if (e.kind !== "IMPACT_OBSERVED" && e.kind !== "BUYBACK_WAITED") {
      if (l.quoteMint === null) l.quoteMint = e.quoteMint;
      else if (e.quoteMint !== l.quoteMint) throw new LedgerError(`Event ${e.key} is in ${e.quoteMint}; this dam's books are in ${l.quoteMint}`);
    }
    l.lastEventAtMs = l.lastEventAtMs === null ? e.atMs : Math.max(l.lastEventAtMs, e.atMs);

    switch (e.kind) {
      case "FEES_RECEIVED": {
        const own = e.amount - (e.source === "UNDIVIDED" ? e.bigDam : 0n);
        if (own < 0n) throw new LedgerError(`Event ${e.key} sets aside more than it received`);
        l.received += own;
        l.owedToBigDam += e.source === "UNDIVIDED" ? e.bigDam : 0n;
        if (e.source === "PUMP_DISTRIBUTED") l.receivedBySource.pumpDistributed += own;
        else if (e.source === "UNDIVIDED") l.receivedBySource.undivided += own;
        else l.receivedBySource.direct += own;
        l.unallocated += own;
        feeAmount.set(e.key, own);
        break;
      }
      case "BIG_DAM_SHARE":
        l.bigDamReceived += e.amount;
        l.bigDamByMint.set(e.fromMint, (l.bigDamByMint.get(e.fromMint) ?? 0n) + e.amount);
        // The Big DAM is the main token's own dam: what it receives is its own income.
        l.received += e.amount;
        l.receivedBySource.pumpDistributed += e.amount;
        l.unallocated += e.amount;
        feeAmount.set(e.key, e.amount);
        break;
      case "CYCLE_OPENED": {
        applyCycle(l, e, allocated, feeAmount);
        break;
      }
      case "BUYBACK_FILLED":
        l.buyback.spent += e.spent;
        l.buyback.costs += e.networkFee + e.rent;
        l.tokens.bought += e.tokens;
        l.line = { spent: e.spent, tokens: e.tokens };
        break;
      case "TOKENS_BURNED":
        l.tokens.burned += e.amount;
        l.buyback.costs += e.networkFee;
        break;
      case "LP_SWAPPED":
        l.liquidity.swappedQuote += e.quoteIn;
        l.liquidity.spent += e.quoteIn;
        l.liquidity.costs += e.networkFee + e.rent;
        l.liquidity.tokensBought += e.baseOut;
        break;
      case "LIQUIDITY_ADDED":
        l.liquidity.depositedQuote += e.quoteIn;
        l.liquidity.spent += e.quoteIn;
        l.liquidity.costs += e.networkFee + e.rent;
        l.liquidity.tokensDeposited += e.baseIn;
        l.lp.received += e.lpReceived;
        deposits.set(e.key, e);
        break;
      case "LP_LOCKED":
        applyLock(l, e, deposits, lockedOf);
        break;
      case "LP_LOCK_FAILED":
        l.liquidity.costs += e.networkFee;
        break;
      case "COST_BOOKED":
        if (e.budget === "BUYBACK") l.buyback.costs += e.networkFee;
        else l.liquidity.costs += e.networkFee;
        break;
      case "LEGACY_BLOCK":
        l.legacy.blocks += 1;
        l.legacy.spent += e.spent;
        l.legacy.tokens += e.tokens;
        l.legacy.burned += e.burned;
        l.legacy.costs += e.costs;
        l.unallocated -= e.spent + e.costs;
        break;
      case "LEGACY_COST":
        l.legacy.costs += e.amount;
        l.unallocated -= e.amount;
        break;
      case "IMPACT_OBSERVED":
      case "BUYBACK_WAITED":
        break;
    }
  }

  for (const r of reservations) {
    if (r.amount < 0n) throw new LedgerError("A reservation cannot be negative");
    if (r.budget === "BUYBACK") l.buyback.reserved += r.amount;
    else l.liquidity.reserved += r.amount;
  }
  l.tokens.locked = l.tokens.bought - l.tokens.burned;
  l.liquidity.tokensHeld = l.liquidity.tokensBought - l.liquidity.tokensDeposited;
  l.lp.unlocked = l.lp.received - l.lp.lockedPermanent - l.lp.lockedTimed;
  l.buyback.available = l.buyback.allocated - l.buyback.spent - l.buyback.costs - l.buyback.reserved;
  l.liquidity.available = l.liquidity.allocated - l.liquidity.spent - l.liquidity.costs - l.liquidity.reserved;
  if (l.tokens.locked < 0n) throw new LedgerError("More tokens burned than buybacks bought");
  if (l.liquidity.tokensHeld < 0n) throw new LedgerError("More tokens deposited than were bought for liquidity");
  if (l.lp.unlocked < 0n) throw new LedgerError("More LP tokens locked than were received");
  return l;
}

function applyCycle(l: DamLedger, e: CycleOpened, allocated: Set<string>, feeAmount: Map<string, bigint>): void {
  let sum = 0n;
  for (const key of e.deposits) {
    // A payout is allocated once. A second cycle naming the same payout is a bug upstream, and is refused here.
    if (allocated.has(key)) throw new LedgerError(`Cycle ${e.key} allocates ${key}, which an earlier cycle already allocated`);
    const amount = feeAmount.get(key);
    if (amount === undefined) throw new LedgerError(`Cycle ${e.key} allocates ${key}, which this dam never received`);
    allocated.add(key);
    sum += amount;
  }
  if (sum !== e.own) throw new LedgerError(`Cycle ${e.key} allocates ${e.own} but its payouts add up to ${sum}`);
  if (e.buyback + e.liquidity + e.reservoir !== e.own) throw new LedgerError(`Cycle ${e.key}: budgets do not add up to the amount allocated`);
  l.unallocated -= e.own;
  l.buyback.allocated += e.buyback;
  l.liquidity.allocated += e.liquidity;
  l.reservoir += e.reservoir;
  l.cycles += 1;
  l.regime = e.regime;
}

function applyLock(l: DamLedger, e: LpLocked, deposits: Map<string, LiquidityAdded>, lockedOf: Map<string, bigint>): void {
  const deposit = deposits.get(e.deposit);
  if (!deposit) throw new LedgerError(`Lock ${e.key} names a deposit this dam never made`);
  const already = lockedOf.get(e.deposit) ?? 0n;
  // A lock can cover at most what its deposit received; nobody else's LP tokens and no migration liquidity count.
  if (already + e.lpAmount > deposit.lpReceived) throw new LedgerError(`Lock ${e.key} covers more LP tokens than its deposit received`);
  lockedOf.set(e.deposit, already + e.lpAmount);
  l.liquidity.costs += e.networkFee;
  if (e.status === "TIMED") {
    l.lp.lockedTimed += e.lpAmount;
    return;
  }
  l.lp.lockedPermanent += e.lpAmount;
  const lockedSharePpm = deposit.lpReceived === 0n ? 0 : Number((e.lpAmount * 1_000_000n) / deposit.lpReceived);
  l.sections.push({
    key: e.key,
    deposit: e.deposit,
    pool: e.pool,
    lpAmount: e.lpAmount,
    lockedSharePpm,
    valueQuote: deposit.lpReceived === 0n ? 0n : (2n * deposit.quoteIn * e.lpAmount) / deposit.lpReceived,
    quoteMint: e.quoteMint,
    atMs: e.atMs,
    simulated: e.simulated,
    method: e.method,
  });
}

export interface Reconciliation {
  /** True when every unit is accounted for and no budget has paid out more than it was given. */
  ok: boolean;
  /** A budget whose spending and costs exceed its allocation. New work stops until it is reviewed. */
  overdrawn: Array<"BUYBACK" | "LIQUIDITY">;
  /** Where every received unit is. The parts add up to `received`. */
  parts: { unallocated: bigint; legacySpent: bigint; legacyCosts: bigint; buybackSpent: bigint; buybackCosts: bigint; buybackLeft: bigint; liquiditySpent: bigint; liquidityCosts: bigint; liquidityLeft: bigint; reservoir: bigint };
  difference: bigint;
  /** What the dam's accounts should hold on chain according to the books. */
  expected: { quote: bigint; tokens: bigint; lp: bigint };
}

/** Checks that nothing has left the books, and says what the chain should show. */
export function reconcile(l: DamLedger): Reconciliation {
  const parts = {
    unallocated: l.unallocated,
    legacySpent: l.legacy.spent,
    legacyCosts: l.legacy.costs,
    buybackSpent: l.buyback.spent,
    buybackCosts: l.buyback.costs,
    buybackLeft: l.buyback.available + l.buyback.reserved,
    liquiditySpent: l.liquidity.spent,
    liquidityCosts: l.liquidity.costs,
    liquidityLeft: l.liquidity.available + l.liquidity.reserved,
    reservoir: l.reservoir,
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0n);
  const overdrawn: Array<"BUYBACK" | "LIQUIDITY"> = [];
  if (l.buyback.available < 0n) overdrawn.push("BUYBACK");
  if (l.liquidity.available < 0n) overdrawn.push("LIQUIDITY");
  return {
    ok: total === l.received && overdrawn.length === 0 && l.unallocated >= 0n,
    overdrawn,
    parts,
    difference: total - l.received,
    expected: {
      quote: l.unallocated + parts.buybackLeft + parts.liquidityLeft + l.reservoir + l.owedToBigDam,
      tokens: l.tokens.locked + l.liquidity.tokensHeld + (l.legacy.tokens - l.legacy.burned),
      lp: l.lp.unlocked,
    },
  };
}

/* ─────────────── The Race ─────────────── */

export const WEEK_MS = 7 * 24 * 60 * 60_000;

/** Monday 00:00 UTC of the week `atMs` falls in. */
export function weekStartUtc(atMs: number): number {
  const d = new Date(atMs);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}

export interface RaceRow {
  rank: number;
  mint: string;
  quoteMint: string;
  /** Sum of the comparable value at deposit of this week's permanent sections. */
  valueQuote: bigint;
  sections: number;
}

/**
 * This week's ranking by documented permanent LP contribution. The score is the value locked,
 * so one deposit split over many transactions scores exactly what it would have in one.
 * Rows in different quote currencies are ranked separately: without a reliable conversion they
 * are not comparable, and none is invented here.
 */
export function raceWeek(sectionsByMint: Array<{ mint: string; sections: DamSection[] }>, atMs: number): { fromMs: number; toMs: number; boards: Array<{ quoteMint: string; rows: RaceRow[] }> } {
  const fromMs = weekStartUtc(atMs);
  const toMs = fromMs + WEEK_MS;
  const byQuote = new Map<string, RaceRow[]>();
  for (const { mint, sections } of sectionsByMint) {
    const week = sections.filter((s) => s.atMs >= fromMs && s.atMs < toMs);
    const quotes = new Set(week.map((s) => s.quoteMint));
    for (const quoteMint of quotes) {
      const mine = week.filter((s) => s.quoteMint === quoteMint);
      const valueQuote = mine.reduce((sum, s) => sum + s.valueQuote, 0n);
      if (valueQuote <= 0n) continue;
      const rows = byQuote.get(quoteMint) ?? [];
      rows.push({ rank: 0, mint, quoteMint, valueQuote, sections: mine.length });
      byQuote.set(quoteMint, rows);
    }
  }
  const boards = [...byQuote.entries()].map(([quoteMint, rows]) => {
    rows.sort((a, b) => (a.valueQuote === b.valueQuote ? a.mint.localeCompare(b.mint) : a.valueQuote > b.valueQuote ? -1 : 1));
    rows.forEach((row, i) => (row.rank = i + 1));
    return { quoteMint, rows };
  });
  boards.sort((a, b) => a.quoteMint.localeCompare(b.quoteMint));
  return { fromMs, toMs, boards };
}
