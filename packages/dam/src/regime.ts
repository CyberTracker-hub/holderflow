import type { LiquidityRegime } from "./split";

/**
 * Which level-2 table a cycle uses: NORMAL or LOW liquidity.
 *
 * Measured, never guessed: the price impact of one fixed reference order in the token's own
 * pool, in parts per million. The regime changes only after several fresh, valid observations
 * agree, and entering LOW uses a higher threshold than leaving it, so a pool hovering around one
 * line does not flip the split back and forth. A cycle freezes the regime it was opened with.
 * With missing or contradictory measurements the answer is to wait, with the reason.
 */

export const PPM = 1_000_000n;

export interface RegimeParams {
  /** The fixed order every measurement prices, in quote base units (lamports for SOL pools). */
  referenceOrder: bigint;
  /** Enter LOW when the impact is at or above this. */
  enterLowPpm: number;
  /** Leave LOW when the impact is at or below this. Must be below `enterLowPpm`. */
  exitLowPpm: number;
  /** How many of the most recent observations must agree before the regime changes. */
  confirmations: number;
  /** Observations older than this are ignored. */
  windowMs: number;
  /** Least time between two observations that both count. */
  minSpacingMs: number;
  /** Two sources measuring at the same moment may differ by at most this before they are called contradictory. */
  maxDisagreementPpm: number;
}

/**
 * Test-environment starting values: a 4 SOL reference order (the order size of the worked
 * example), enter LOW at 0.25%, leave at 0.15%, three observations at least a minute apart
 * within 30 minutes. Production values are configuration and are not set by this file.
 */
export const REGIME_DEFAULTS: RegimeParams = {
  referenceOrder: 4_000_000_000n,
  enterLowPpm: 2_500,
  exitLowPpm: 1_500,
  confirmations: 3,
  windowMs: 30 * 60_000,
  minSpacingMs: 60_000,
  maxDisagreementPpm: 1_000,
};

export interface ImpactObservation {
  atMs: number;
  /** The pool the measurement was taken in. A measurement from any other pool is ignored. */
  pool: string;
  /** Size of the order that was priced. Must equal the reference order. */
  order: bigint;
  /** Price impact in parts per million, or null when the source could not measure. */
  impactPpm: number | null;
  source: string;
}

export type RegimeWait = "NO_POOL" | "TOO_FEW_OBSERVATIONS" | "CONTRADICTORY" | "STALE";

export interface RegimeDecision {
  /** The regime to use, or null when the engine must wait. */
  regime: LiquidityRegime | null;
  changed: boolean;
  wait: RegimeWait | null;
  reason: string;
  /** The observations the decision rests on, newest first. */
  used: ImpactObservation[];
}

export function assertRegimeParams(p: RegimeParams): void {
  if (p.exitLowPpm >= p.enterLowPpm) throw new Error("exitLowPpm must be below enterLowPpm");
  if (p.confirmations < 1 || !Number.isInteger(p.confirmations)) throw new Error("confirmations must be a positive whole number");
}

const pct = (ppm: number) => `${(ppm / 10_000).toFixed(2)}%`;

export function decideRegime(input: { previous: LiquidityRegime | null; pool: string | null; observations: ImpactObservation[]; nowMs: number; params?: RegimeParams }): RegimeDecision {
  const p = input.params ?? REGIME_DEFAULTS;
  assertRegimeParams(p);
  const none = (wait: RegimeWait, reason: string, used: ImpactObservation[] = []): RegimeDecision => ({ regime: null, changed: false, wait, reason, used });
  if (!input.pool) return none("NO_POOL", "There is no verified pool to measure yet.");

  const valid = input.observations
    .filter((o) => o.pool === input.pool && o.order === p.referenceOrder && o.impactPpm !== null && o.impactPpm >= 0 && o.atMs <= input.nowMs)
    .sort((a, b) => b.atMs - a.atMs);
  if (valid.length === 0) return none("TOO_FEW_OBSERVATIONS", "No valid measurement of the reference order exists for this pool.");
  if (input.nowMs - valid[0]!.atMs > p.windowMs) return none("STALE", `The newest measurement is older than ${Math.round(p.windowMs / 60_000)} minutes.`, [valid[0]!]);

  // Observations taken at the same moment by different sources must agree with each other.
  const fresh = valid.filter((o) => input.nowMs - o.atMs <= p.windowMs);
  for (const a of fresh) {
    for (const b of fresh) {
      if (a.source !== b.source && Math.abs(a.atMs - b.atMs) < p.minSpacingMs && Math.abs(a.impactPpm! - b.impactPpm!) > p.maxDisagreementPpm) {
        return none("CONTRADICTORY", `Two sources measured ${pct(a.impactPpm!)} and ${pct(b.impactPpm!)} at the same time.`, [a, b]);
      }
    }
  }

  // Spaced observations, newest first: one per `minSpacingMs`.
  const spaced: ImpactObservation[] = [];
  for (const o of fresh) {
    const last = spaced[spaced.length - 1];
    if (!last || last.atMs - o.atMs >= p.minSpacingMs) spaced.push(o);
  }
  const recent = spaced.slice(0, p.confirmations);
  if (recent.length < p.confirmations) {
    if (input.previous) return { regime: input.previous, changed: false, wait: null, reason: `Only ${recent.length} of ${p.confirmations} fresh measurements; the regime stays ${input.previous}.`, used: recent };
    return none("TOO_FEW_OBSERVATIONS", `Only ${recent.length} of ${p.confirmations} fresh measurements exist.`, recent);
  }

  const allLow = recent.every((o) => o.impactPpm! >= p.enterLowPpm);
  const allNormal = recent.every((o) => o.impactPpm! <= p.exitLowPpm);
  const summary = recent.map((o) => pct(o.impactPpm!)).join(", ");

  if (input.previous === "LOW") {
    if (allNormal) return { regime: "NORMAL", changed: true, wait: null, reason: `Last ${p.confirmations} measurements (${summary}) are at or below ${pct(p.exitLowPpm)}.`, used: recent };
    return { regime: "LOW", changed: false, wait: null, reason: `Not every recent measurement (${summary}) is at or below ${pct(p.exitLowPpm)}; liquidity stays LOW.`, used: recent };
  }
  if (input.previous === "NORMAL") {
    if (allLow) return { regime: "LOW", changed: true, wait: null, reason: `Last ${p.confirmations} measurements (${summary}) are at or above ${pct(p.enterLowPpm)}.`, used: recent };
    return { regime: "NORMAL", changed: false, wait: null, reason: `Not every recent measurement (${summary}) is at or above ${pct(p.enterLowPpm)}; liquidity stays NORMAL.`, used: recent };
  }
  // No earlier regime: only a unanimous reading decides. Anything between the two lines is contradictory.
  if (allLow) return { regime: "LOW", changed: true, wait: null, reason: `First reading: ${summary}, all at or above ${pct(p.enterLowPpm)}.`, used: recent };
  if (recent.every((o) => o.impactPpm! < p.enterLowPpm)) return { regime: "NORMAL", changed: true, wait: null, reason: `First reading: ${summary}, all below ${pct(p.enterLowPpm)}.`, used: recent };
  return none("CONTRADICTORY", `First reading is split across the ${pct(p.enterLowPpm)} line (${summary}).`, recent);
}
