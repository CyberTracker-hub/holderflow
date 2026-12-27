import type { LockMethod } from "./liquidity";
import type { LiquidityRegime } from "./split";

/**
 * A dam's books are an append-only list of confirmed events. Every figure the site shows is
 * computed from that list (see ledger.ts), so replaying the same events always gives the same
 * books, and an event that is delivered twice changes nothing: its key is unique.
 */

export type DamNetwork = "simulation" | "localnet" | "devnet" | "mainnet-beta";

export interface Proof {
  /** Transaction signature for a real, finalized event. Never set for a simulated one. */
  signature: string | null;
  /** Program the transaction ran in, when known. */
  program: string | null;
  /** Reference into the deterministic test data for a simulated event. */
  simRef: string | null;
}

interface Base {
  /** Stable unique identity. A second event with the same key is ignored. */
  key: string;
  mint: string;
  atMs: number;
  network: DamNetwork;
  /** True for events produced by the local simulation adapter. They never carry a signature. */
  simulated: boolean;
  /** The currency every quote amount of this event is in (wrapped SOL's mint for SOL). */
  quoteMint: string;
  proof: Proof;
}

export interface FeesReceived extends Base {
  kind: "FEES_RECEIVED";
  /** What reached this dam. */
  amount: bigint;
  /**
   * PUMP_DISTRIBUTED: Pump already paid each receiver its share; `amount` is this dam's part and
   * is never divided again. UNDIVIDED: the whole fee arrived here and `bigDam` was set aside from it.
   */
  source: "PUMP_DISTRIBUTED" | "UNDIVIDED" | "DIRECT_DEPOSIT";
  /** For UNDIVIDED: the gross amount and the part owed to The Big DAM. */
  gross: bigint;
  bigDam: bigint;
}

/** The Big DAM's side of another token's fees: booked on the main token's dam, with where it came from. */
export interface BigDamShare extends Base {
  kind: "BIG_DAM_SHARE";
  amount: bigint;
  fromMint: string;
}

export interface CycleOpened extends Base {
  kind: "CYCLE_OPENED";
  number: number;
  /** Frozen for this cycle. */
  regime: LiquidityRegime;
  regimeReason: string;
  /** Version of the level-2 table the budgets were computed with. Absent on cycles opened before the table was versioned. */
  policyVersion?: string;
  /** Keys of the FEES_RECEIVED events this cycle allocates. Each is allocated exactly once. */
  deposits: string[];
  own: bigint;
  buyback: bigint;
  liquidity: bigint;
  reservoir: bigint;
}

export interface ImpactObserved extends Base {
  kind: "IMPACT_OBSERVED";
  pool: string;
  order: bigint;
  impactPpm: number | null;
  source: string;
  /** Volatility measured with the same observation, in parts per million. Absent: the source does not measure it. Null: it could not. */
  volatilityPpm?: number | null;
}

export interface BuybackFilled extends Base {
  kind: "BUYBACK_FILLED";
  /** The order this fill belongs to. */
  order: string;
  /** Quote that left the dam for tokens, trading fee included. */
  spent: bigint;
  tokens: bigint;
  /** Costs outside the price: network and priority fee, and rent for an account opened by this order. */
  networkFee: bigint;
  rent: bigint;
  impactPpm: number | null;
  strategy: "SINGLE" | "SPLIT" | "LEGACY";
  decision: "SEAL" | "FRACTURE";
  plannedBurn: bigint;
}

export interface BuybackWaited extends Base {
  kind: "BUYBACK_WAITED";
  code: string;
  reason: string;
  impactPpm: number | null;
}

export interface TokensBurned extends Base {
  kind: "TOKENS_BURNED";
  order: string | null;
  amount: bigint;
  networkFee: bigint;
}

export interface LpSwapped extends Base {
  kind: "LP_SWAPPED";
  job: string;
  quoteIn: bigint;
  baseOut: bigint;
  networkFee: bigint;
  rent: bigint;
}

export interface LiquidityAdded extends Base {
  kind: "LIQUIDITY_ADDED";
  job: string;
  pool: string;
  baseIn: bigint;
  quoteIn: bigint;
  lpReceived: bigint;
  networkFee: bigint;
  rent: bigint;
}

export interface LpLocked extends Base {
  kind: "LP_LOCKED";
  job: string;
  /** Key of the LIQUIDITY_ADDED event whose LP tokens this lock covers. */
  deposit: string;
  pool: string;
  lpAmount: bigint;
  method: LockMethod;
  /** PERMANENT counts as a dam section. TIMED carries its end date and does not. */
  status: "PERMANENT" | "TIMED";
  unlocksAtMs: number | null;
  networkFee: bigint;
}

export interface LpLockFailed extends Base {
  kind: "LP_LOCK_FAILED";
  job: string;
  deposit: string;
  reason: string;
  networkFee: bigint;
}

/** A purchase made by the Igloo round runner before DAM, imported read-only. Never a new dam section. */
export interface LegacyBlock extends Base {
  kind: "LEGACY_BLOCK";
  number: number;
  spent: bigint;
  tokens: bigint;
  burned: bigint;
  decision: "SEAL" | "FRACTURE" | null;
  burnSignature: string | null;
  /** Network fees and rent the round paid. */
  costs: bigint;
}

/** A cost the Igloo vault paid outside any round (collecting fees, for example), imported read-only. */
export interface LegacyCost extends Base {
  kind: "LEGACY_COST";
  amount: bigint;
  reason: string;
}

/** A failed transaction still costs its network fee; the fee is booked to the budget that tried. */
export interface CostBooked extends Base {
  kind: "COST_BOOKED";
  budget: "BUYBACK" | "LIQUIDITY";
  networkFee: bigint;
  reason: string;
}

export type DamEvent = FeesReceived | BigDamShare | CycleOpened | ImpactObserved | BuybackFilled | BuybackWaited | TokensBurned | LpSwapped | LiquidityAdded | LpLocked | LpLockFailed | LegacyBlock | LegacyCost | CostBooked;
export type DamEventKind = DamEvent["kind"];

/** Wrapped SOL: the quote currency of SOL-paired pools. */
export const WSOL = "So11111111111111111111111111111111111111112";

const BIGINT_TAG = "n";

/** JSON with bigints as tagged strings ("123n"), for storage. */
export function encodeJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? `${v}${BIGINT_TAG}` : v));
}

export function decodeJson<T>(json: string): T {
  return JSON.parse(json, (_key, v: unknown) => (typeof v === "string" && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v)) as T;
}

export const encodeEvent = (event: DamEvent): string => encodeJson(event);
export const decodeEvent = (json: string): DamEvent => decodeJson<DamEvent>(json);
