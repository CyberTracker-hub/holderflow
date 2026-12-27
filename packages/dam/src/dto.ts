/**
 * What the API returns for dams. Plain JSON: every amount is an integer string in base units,
 * every time an ISO string. No imports, so the site can use these types directly.
 */

export type SplitStatusDto = "LOCKED_80_20" | "LEGACY_SPLIT" | "INCOMPLETE" | "UNVERIFIED";
export type StageDto = "TOKEN_CREATED" | "FEE_SETUP_INCOMPLETE" | "ACTIVE";
export type RegimeDto = "LOW" | "NORMAL" | "HIGH" | "EXTREME_VOLATILITY";
export type LpStatusDto = "NONE" | "WAITING_FOR_POOL" | "IN_PROGRESS" | "LIQUIDITY_ADDED" | "LOCK_PENDING" | "LOCK_UNVERIFIED" | "LOCKED";

export interface SplitDto {
  status: SplitStatusDto;
  label: string;
  /** "80/20", "70/30"… own share first. Null when unknown. */
  figures: string | null;
  ownBps: number | null;
  bigDamBps: number | null;
  otherBps: number | null;
  reason: string;
}

export interface EventLineDto {
  /** Receipt id, unique within the token. */
  id: string;
  kind: string;
  title: string;
  at: string;
  /** One short line: the amount that matters most for this event. */
  summary: string;
  simulated: boolean;
  /** PERMANENT_SECTION marks the events that added a section to the dam. */
  tone: "FEE" | "CYCLE" | "BUY" | "WAIT" | "BURN" | "LIQUIDITY" | "PERMANENT_SECTION" | "LOCK_TIMED" | "PROBLEM" | "LEGACY";
  /** The transaction, for an event that happened on a chain. Always null for simulated events. */
  signature: string | null;
  /** A simulated event's reference in the test data. Never a transaction. */
  simRef: string | null;
  /** The cycle's number, on the event that opened it. Null on every other event. */
  cycle: number | null;
}

export interface DamSummaryDto {
  mint: string;
  name: string | null;
  symbol: string | null;
  logoUri: string | null;
  network: string;
  simulated: boolean;
  isBigDam: boolean;
  stage: StageDto;
  /** IGLOO_LEGACY: a coin from before DAM, shown read-only. */
  engine: "DAM" | "IGLOO_LEGACY";
  split: SplitDto;
  decimals: number;
  quote: { mint: string; symbol: string; decimals: number };
  /** Permanent sections: verified, permanently locked LP deposits made by this dam. */
  sections: number;
  /** Purchases made by the Igloo round runner before DAM. Shown apart; never counted as sections. */
  legacyBlocks: number;
  received: string;
  reservoir: string;
  regime: RegimeDto | null;
  lpStatus: LpStatusDto;
  paused: boolean;
  lastEvent: EventLineDto | null;
  createdAt: string;
  updatedAt: string | null;
}

export interface BudgetDto {
  allocated: string;
  spent: string;
  costs: string;
  reserved: string;
  available: string;
}

export interface SectionDto {
  /** Receipt id of the lock that built this section. */
  id: string;
  lpAmount: string;
  lockedSharePpm: number;
  valueQuote: string;
  at: string;
  method: string;
  simulated: boolean;
}

export interface WaitingDto {
  subject: "CYCLE" | "BUYBACK" | "LIQUIDITY" | "EXECUTION";
  code: string;
  reason: string;
}

export interface DamDetailDto extends DamSummaryDto {
  creator: string;
  vault: string | null;
  pool: string | null;
  supply: string;
  ledger: {
    received: string;
    receivedBySource: { pumpDistributed: string; undivided: string; direct: string };
    owedToBigDam: string;
    bigDamReceived: string;
    unallocated: string;
    cycles: number;
    buyback: BudgetDto;
    liquidity: BudgetDto & { swappedQuote: string; depositedQuote: string; tokensBought: string; tokensDeposited: string; tokensHeld: string };
    reservoir: string;
    tokens: { bought: string; burned: string; locked: string };
    lp: { received: string; lockedPermanent: string; lockedTimed: string; unlocked: string };
    legacy: { blocks: number; spent: string; tokens: string; burned: string; costs: string };
  };
  reconciliation: { ok: boolean; difference: string; overdrawn: string[]; expected: { quote: string; tokens: string; lp: string } };
  sectionList: SectionDto[];
  waiting: WaitingDto[];
  nextBuyback: {
    state: "IDLE" | "PLANNED" | "WAITING" | "CONFIRMING" | "PAUSED" | "DISABLED";
    reason: string;
    available: string;
    orders: Array<{ id: string; size: string; state: string; waiting: string | null }>;
    /** When the worker looks again. Null when nothing is scheduled (the local demo advances on request). */
    nextEvaluationAt: string | null;
  };
  liquidityJob: { state: string; waiting: string | null; budget: string; heldBase: string; heldQuote: string } | null;
  /** Shares of other tokens' fees this dam received (only The Big DAM has any). */
  contributors: Array<{ mint: string; name: string | null; symbol: string | null; amount: string }>;
}

export interface ReceiptRowDto {
  label: string;
  /** Integer string in base units for QUOTE / TOKEN / LP; plain text otherwise. */
  value: string;
  unit: "QUOTE" | "TOKEN" | "LP" | "PPM" | "BPS" | "TEXT";
}

export interface ReceiptDto {
  id: string;
  mint: string;
  name: string | null;
  symbol: string | null;
  decimals: number;
  quote: { mint: string; symbol: string; decimals: number };
  kind: string;
  title: string;
  at: string;
  /** CONFIRMED: final on chain. SIMULATED: produced by the local test data; there is no transaction. */
  status: "CONFIRMED" | "SIMULATED";
  network: string;
  program: string | null;
  signature: string | null;
  simRef: string | null;
  rows: ReceiptRowDto[];
  note: string | null;
  /** How this event was funded and what followed, oldest first: each entry is another receipt of the same token. */
  trail: EventLineDto[];
  /** For a share paid to The Big DAM: where to follow it. */
  bigDam: { mint: string; receiptId: string } | null;
}

export interface CalendarDayDto {
  /** UTC date, YYYY-MM-DD. */
  day: string;
  buybacks: number;
  burns: number;
  deposits: number;
  locks: number;
  legacyBlocks: number;
  burned: string;
}

export interface RaceDto {
  from: string;
  to: string;
  /** One board per quote currency: values in different currencies are not added or compared. */
  boards: Array<{ quote: { mint: string; symbol: string; decimals: number }; rows: Array<{ rank: number; mint: string; name: string | null; symbol: string | null; valueQuote: string; sections: number; simulated: boolean }> }>;
  rule: string;
}

export interface BigDamDto {
  dam: DamDetailDto | null;
  contributors: Array<{ mint: string; name: string | null; symbol: string | null; amount: string; split: SplitDto }>;
  /** What the fees it received were used for, from its own ledger. */
  note: string;
}

export interface ReplayStepDto {
  index: number;
  event: EventLineDto;
  receipt: ReceiptDto;
  /** Books after this step. */
  after: { received: string; buybackSpent: string; liquidityDeposited: string; reservoir: string; sections: number; tokensBought: string; tokensBurned: string };
}

export interface ReplayDto {
  scenario: "NORMAL" | "LOW" | "HIGH" | "EXTREME" | "WAITING_FOR_POOL";
  title: string;
  /** Stated plainly on the page: what is fixed in this example. */
  assumptions: string[];
  allocation: { gross: string; bigDam: string; own: string; buyback: string; liquidity: string; reservoir: string };
  steps: ReplayStepDto[];
  /** Hash of the event list: identical on every replay. */
  fingerprint: string;
}

export interface StrategyRunDto {
  /** SPLIT_FOR_COMPARISON is not a strategy anyone runs: it shows what splitting would have cost where one order was chosen. */
  strategy: "IGLOO_SINGLE" | "DAM_COST_AWARE" | "SPLIT_FOR_COMPARISON";
  label: string;
  orders: number;
  spent: string;
  tradeFees: string;
  fixedCosts: string;
  tokens: string;
  /** Tokens per whole quote unit, for comparison. */
  tokensPerQuote: string;
  waitedMs: number;
  unused: string;
  decision: "SINGLE" | "SPLIT" | "WAIT";
}

export interface StrategyComparisonDto {
  id: string;
  title: string;
  description: string;
  budget: string;
  runs: StrategyRunDto[];
  /** What this data shows, with no claim beyond it. */
  finding: string;
}
