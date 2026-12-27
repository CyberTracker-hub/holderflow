/**
 * Level 1 and level 2 of the DAM economy, in integers.
 *
 * Level 1 (fixed for new DAM launches): of the creator fees a DAM agreement covers, 8,000 bps
 * go to the token's own dam and 2,000 bps to The Big DAM. This is a share of creator fees, not
 * of trading volume and not of the whole trading fee.
 *
 * Level 2 (the own share only): a configurable budget split between buybacks, liquidity and the
 * Reservoir, chosen by the liquidity regime frozen for the cycle.
 *
 * Rounding: every part is rounded down, and the units left over are posted to one named part
 * (the own dam at level 1, the Reservoir at level 2). Nothing is ever dropped, so the parts
 * always add up to the amount that went in.
 */

export const BPS = 10_000n;
export const DAM_OWN_BPS = 8_000;
export const BIG_DAM_BPS = 2_000;

export class DamMathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DamMathError";
  }
}

const assertAmount = (amount: bigint, label: string): void => {
  if (amount < 0n) throw new DamMathError(`${label} must not be negative (got ${amount})`);
};

export interface FeeSplit {
  ownBps: number;
  bigDamBps: number;
}

export const DAM_SPLIT: FeeSplit = { ownBps: DAM_OWN_BPS, bigDamBps: BIG_DAM_BPS };

export function assertSplit(split: FeeSplit): void {
  if (!Number.isInteger(split.ownBps) || !Number.isInteger(split.bigDamBps) || split.ownBps < 0 || split.bigDamBps < 0 || split.ownBps + split.bigDamBps !== 10_000) {
    throw new DamMathError(`A fee split must be two whole basis-point shares adding up to 10,000 (got ${split.ownBps} + ${split.bigDamBps})`);
  }
}

export interface Level1Result {
  own: bigint;
  bigDam: bigint;
  /** Units the own dam received on top of its rounded-down share, because the split left a remainder. */
  remainderToOwn: bigint;
}

/**
 * Splits creator fees that arrived undivided. Use `alreadyDistributed` (below) for fees Pump has
 * already paid out to each shareholder: those must never be divided a second time.
 */
export function splitCreatorFees(amount: bigint, split: FeeSplit = DAM_SPLIT): Level1Result {
  assertAmount(amount, "creator fees");
  assertSplit(split);
  const bigDam = (amount * BigInt(split.bigDamBps)) / BPS;
  const ownFloor = (amount * BigInt(split.ownBps)) / BPS;
  const own = amount - bigDam;
  return { own, bigDam, remainderToOwn: own - ownFloor };
}

/** The level-1 view of a payout Pump has already divided: the dam books exactly what reached it. */
export function alreadyDistributed(received: bigint): Level1Result {
  assertAmount(received, "received amount");
  return { own: received, bigDam: 0n, remainderToOwn: 0n };
}

/* ─────────────── Level 2 ─────────────── */

/**
 * The four market conditions a cycle can be opened in. Three are liquidity levels, measured by
 * the price impact of one fixed reference order. The fourth, extreme volatility, overrides the
 * liquidity level whenever volatility was measured and is valid.
 */
export type LiquidityRegime = "LOW" | "NORMAL" | "HIGH" | "EXTREME_VOLATILITY";
export const REGIMES: readonly LiquidityRegime[] = ["LOW", "NORMAL", "HIGH", "EXTREME_VOLATILITY"];

export interface Level2Shares {
  buybackBps: number;
  liquidityBps: number;
  reservoirBps: number;
}

/** Names the table below. A cycle records the version it was opened with, so a later change never rewrites an earlier cycle. */
export const LEVEL2_VERSION = "test-2";

/** Starting values for the test environment. Production parameters are configuration, not code. */
export const LEVEL2_DEFAULTS: Record<LiquidityRegime, Level2Shares> = {
  LOW: { buybackBps: 2_500, liquidityBps: 6_500, reservoirBps: 1_000 },
  NORMAL: { buybackBps: 5_000, liquidityBps: 4_000, reservoirBps: 1_000 },
  HIGH: { buybackBps: 7_000, liquidityBps: 2_000, reservoirBps: 1_000 },
  EXTREME_VOLATILITY: { buybackBps: 1_500, liquidityBps: 1_500, reservoirBps: 7_000 },
};

const REGIME_LABELS: Record<LiquidityRegime, string> = { LOW: "Low liquidity", NORMAL: "Normal liquidity", HIGH: "High liquidity", EXTREME_VOLATILITY: "Extreme volatility" };
export const regimeLabel = (regime: LiquidityRegime): string => REGIME_LABELS[regime];

export function assertLevel2(shares: Level2Shares): void {
  const parts = [shares.buybackBps, shares.liquidityBps, shares.reservoirBps];
  if (parts.some((p) => !Number.isInteger(p) || p < 0) || parts.reduce((a, b) => a + b, 0) !== 10_000) {
    throw new DamMathError(`Level-2 shares must be whole basis points adding up to 10,000 (got ${parts.join(" + ")})`);
  }
}

export interface Level2Result {
  buyback: bigint;
  liquidity: bigint;
  reservoir: bigint;
  /** Units the Reservoir received on top of its rounded-down share. */
  remainderToReservoir: bigint;
}

/** Budgets before execution costs. Costs, unused funds and rounding stay in the books (see ledger.ts). */
export function allocateOwnShare(own: bigint, regime: LiquidityRegime, table: Record<LiquidityRegime, Level2Shares> = LEVEL2_DEFAULTS): Level2Result {
  assertAmount(own, "own share");
  const shares = table[regime];
  assertLevel2(shares);
  const buyback = (own * BigInt(shares.buybackBps)) / BPS;
  const liquidity = (own * BigInt(shares.liquidityBps)) / BPS;
  const reservoirFloor = (own * BigInt(shares.reservoirBps)) / BPS;
  const reservoir = own - buyback - liquidity;
  return { buyback, liquidity, reservoir, remainderToReservoir: reservoir - reservoirFloor };
}

/** Both levels for an undivided amount: the four figures the site shows as 100 -> 80 / 20 -> 40 / 32 / 8. */
export function fullAllocation(amount: bigint, regime: LiquidityRegime, split: FeeSplit = DAM_SPLIT, table: Record<LiquidityRegime, Level2Shares> = LEVEL2_DEFAULTS) {
  const level1 = splitCreatorFees(amount, split);
  const level2 = allocateOwnShare(level1.own, regime, table);
  return { ...level1, ...level2 };
}

/* ─────────────── What a coin's fee configuration is, as shown on the site ─────────────── */

export type SplitStatus =
  /** New DAM agreement, both receivers verified, split final. */
  | "LOCKED_80_20"
  /** A final split from before DAM (for example Igloo's 70/30). Kept as it is, shown with its real figures. */
  | "LEGACY_SPLIT"
  /** The coin exists but its fee configuration is not final yet. Can be resumed without a new mint. */
  | "INCOMPLETE"
  /** The configuration could not be read or does not match anything known. */
  | "UNVERIFIED";

export interface SplitEvidence {
  /** Receivers as read from the fee-sharing account, or null when it could not be read. */
  shareholders: Array<{ address: string; shareBps: number }> | null;
  /** True once the split can no longer be changed by the creator. */
  final: boolean;
  /** The token's own dam (vault) address. */
  ownVault: string | null;
  /** The Big DAM's address (the main token's vault). */
  bigDamVault: string | null;
  /** True for the main token, whose own dam is The Big DAM. */
  isMainToken: boolean;
}

export interface SplitView {
  status: SplitStatus;
  label: string;
  ownBps: number | null;
  bigDamBps: number | null;
  /** Shares paid to addresses that are neither the own dam nor The Big DAM. */
  otherBps: number | null;
  reason: string;
}

export function classifySplit(e: SplitEvidence): SplitView {
  if (!e.shareholders) return { status: "UNVERIFIED", label: "Unverified", ownBps: null, bigDamBps: null, otherBps: null, reason: "The fee configuration could not be read from the chain." };
  const total = e.shareholders.reduce((sum, s) => sum + s.shareBps, 0);
  if (e.shareholders.length === 0 || total !== 10_000) return { status: "UNVERIFIED", label: "Unverified", ownBps: null, bigDamBps: null, otherBps: null, reason: "The fee configuration does not add up to 100%." };
  const shareOf = (address: string | null) => (address ? e.shareholders!.filter((s) => s.address === address).reduce((sum, s) => sum + s.shareBps, 0) : 0);
  const ownBps = shareOf(e.ownVault);
  // The main token's own dam is The Big DAM, so its share is counted once, as its own.
  const bigDamBps = e.isMainToken || e.bigDamVault === e.ownVault ? 0 : shareOf(e.bigDamVault);
  const otherBps = 10_000 - ownBps - bigDamBps;
  const figures = { ownBps, bigDamBps, otherBps };
  if (!e.final) return { status: "INCOMPLETE", label: "Setup incomplete", ...figures, reason: "The fee split has not been made final. The creator can resume the setup; no new token is created." };
  if (!e.ownVault || ownBps === 0) return { status: "UNVERIFIED", label: "Unverified", ...figures, reason: "The final fee configuration does not pay this token's dam." };
  if (!e.isMainToken && ownBps === DAM_OWN_BPS && bigDamBps === BIG_DAM_BPS && otherBps === 0 && e.bigDamVault) {
    return { status: "LOCKED_80_20", label: "80/20 locked", ...figures, reason: "Both receivers were verified and the split is final." };
  }
  return { status: "LEGACY_SPLIT", label: "Legacy split", ...figures, reason: "This split was made final before DAM. It is kept as it is; no funds were moved or re-divided." };
}

/** "80/20", "70/30", "100/0": the real figures, own share first. */
export function splitFigures(view: Pick<SplitView, "ownBps" | "bigDamBps">): string | null {
  if (view.ownBps === null || view.bigDamBps === null) return null;
  const pct = (bps: number) => (bps % 100 === 0 ? String(bps / 100) : (bps / 100).toFixed(2).replace(/0+$/, ""));
  return `${pct(view.ownBps)}/${pct(view.bigDamBps)}`;
}
