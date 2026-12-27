import type { LiquidityRegime } from "./split";

/**
 * Which level-2 table a cycle uses: LOW, NORMAL or HIGH liquidity, or EXTREME_VOLATILITY.
 *
 * Measured, never guessed: the price impact of one fixed reference order in the token's own
 * pool, in parts per million. The regime changes only after several fresh, valid observations
 * agree, and entering LOW uses a higher threshold than leaving it, so a pool hovering around one
 * line does not flip the split back and forth. A cycle freezes the regime it was opened with.
 * With missing or contradictory measurements the answer is to wait, with the reason.
 *
 * HIGH works the same way at the other end: entered when every recent measurement is at or below
 * one line, left when every one is at or above a higher line.
 *
 * Volatility is a second measurement a source may take with the same observation. Where it is
 * taken and valid, extreme volatility overrides the liquidity level: entered at one line, left at
 * a lower one. A source that tried and failed to measure it makes the engine wait. A deployment
 * whose sources do not measure volatility at all never enters EXTREME_VOLATILITY.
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
  /** Enter HIGH when the impact is at or below this. Leave both HIGH lines out and HIGH is never used. */
  enterHighPpm?: number;
  /** Leave HIGH when the impact is at or above this. Must be above `enterHighPpm` and at or below `exitLowPpm`. */
  exitHighPpm?: number;
  /** Enter EXTREME_VOLATILITY when the measured volatility is at or above this. Leave both out and it is never used. */
  enterExtremePpm?: number;
  /** Leave EXTREME_VOLATILITY when the volatility is at or below this. Must be below `enterExtremePpm`. */
  exitExtremePpm?: number;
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
  // HIGH: the 4 SOL order moves the price 0.01% or less; left again at 0.02%.
  enterHighPpm: 100,
  exitHighPpm: 200,
  // Extreme volatility: 5% or more over the source's window; left again at 3%.
  enterExtremePpm: 50_000,
  exitExtremePpm: 30_000,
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
  /** Volatility over the source's window, in parts per million. Undefined: this source does not measure it. Null: it tried and could not. */
  volatilityPpm?: number | null;
}

export type RegimeWait = "NO_POOL" | "TOO_FEW_OBSERVATIONS" | "CONTRADICTORY" | "STALE" | "VOLATILITY_UNKNOWN";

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
  if ((p.enterHighPpm === undefined) !== (p.exitHighPpm === undefined)) throw new Error("enterHighPpm and exitHighPpm are set together or not at all");
  if (p.enterHighPpm !== undefined && p.exitHighPpm !== undefined && !(p.enterHighPpm < p.exitHighPpm && p.exitHighPpm <= p.exitLowPpm)) throw new Error("the HIGH lines must satisfy enterHighPpm < exitHighPpm <= exitLowPpm");
  if ((p.enterExtremePpm === undefined) !== (p.exitExtremePpm === undefined)) throw new Error("enterExtremePpm and exitExtremePpm are set together or not at all");
  if (p.enterExtremePpm !== undefined && p.exitExtremePpm !== undefined && p.exitExtremePpm >= p.enterExtremePpm) throw new Error("exitExtremePpm must be below enterExtremePpm");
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
  const highOn = p.enterHighPpm !== undefined && p.exitHighPpm !== undefined;
  const allHigh = highOn && recent.every((o) => o.impactPpm! <= p.enterHighPpm!);
  const noneHigh = highOn && recent.every((o) => o.impactPpm! >= p.exitHighPpm!);
  const summary = recent.map((o) => pct(o.impactPpm!)).join(", ");
  const to = (regime: LiquidityRegime, reason: string): RegimeDecision => ({ regime, changed: regime !== input.previous, wait: null, reason, used: recent });

  // Volatility, where it is measured, is read before the liquidity level and overrides it.
  let leftExtreme = "";
  const extremeOn = p.enterExtremePpm !== undefined && p.exitExtremePpm !== undefined;
  const volatilityMeasured = recent.some((o) => o.volatilityPpm !== undefined);
  if (extremeOn && volatilityMeasured) {
    if (recent.some((o) => o.volatilityPpm === undefined || o.volatilityPpm === null || o.volatilityPpm < 0)) return none("VOLATILITY_UNKNOWN", "Volatility could not be measured in every recent observation.", recent);
    const vols = recent.map((o) => o.volatilityPpm as number);
    const volSummary = vols.map(pct).join(", ");
    if (input.previous === "EXTREME_VOLATILITY") {
      if (!vols.every((v) => v <= p.exitExtremePpm!)) return to("EXTREME_VOLATILITY", `Not every recent volatility reading (${volSummary}) is at or below ${pct(p.exitExtremePpm!)}; volatility stays extreme.`);
      leftExtreme = `Volatility is back at or below ${pct(p.exitExtremePpm!)} (${volSummary}). `;
    } else if (vols.every((v) => v >= p.enterExtremePpm!)) {
      return to("EXTREME_VOLATILITY", `Last ${p.confirmations} volatility readings (${volSummary}) are at or above ${pct(p.enterExtremePpm!)}. This overrides the liquidity level.`);
    }
  } else if (input.previous === "EXTREME_VOLATILITY") {
    return none("VOLATILITY_UNKNOWN", "The last cycle was opened in extreme volatility and volatility is no longer being measured.", recent);
  }

  if (input.previous === "EXTREME_VOLATILITY") {
    // Calm again: the liquidity level is read afresh from the same measurements.
    if (allLow) return to("LOW", `${leftExtreme}Price impact (${summary}) is at or above ${pct(p.enterLowPpm)}.`);
    if (allHigh) return to("HIGH", `${leftExtreme}Price impact (${summary}) is at or below ${pct(p.enterHighPpm!)}.`);
    return to("NORMAL", `${leftExtreme}Price impact (${summary}) is between the low and high lines.`);
  }
  if (input.previous === "LOW") {
    if (allHigh) return to("HIGH", `Last ${p.confirmations} measurements (${summary}) are at or below ${pct(p.enterHighPpm!)}.`);
    if (allNormal) return { regime: "NORMAL", changed: true, wait: null, reason: `Last ${p.confirmations} measurements (${summary}) are at or below ${pct(p.exitLowPpm)}.`, used: recent };
    return { regime: "LOW", changed: false, wait: null, reason: `Not every recent measurement (${summary}) is at or below ${pct(p.exitLowPpm)}; liquidity stays LOW.`, used: recent };
  }
  if (input.previous === "NORMAL") {
    if (allLow) return { regime: "LOW", changed: true, wait: null, reason: `Last ${p.confirmations} measurements (${summary}) are at or above ${pct(p.enterLowPpm)}.`, used: recent };
    if (allHigh) return to("HIGH", `Last ${p.confirmations} measurements (${summary}) are at or below ${pct(p.enterHighPpm!)}.`);
    return { regime: "NORMAL", changed: false, wait: null, reason: `Not every recent measurement (${summary}) is at or above ${pct(p.enterLowPpm)}; liquidity stays NORMAL.`, used: recent };
  }
  if (input.previous === "HIGH") {
    if (allLow) return to("LOW", `Last ${p.confirmations} measurements (${summary}) are at or above ${pct(p.enterLowPpm)}.`);
    if (noneHigh) return to("NORMAL", `Last ${p.confirmations} measurements (${summary}) are at or above ${pct(p.exitHighPpm!)}.`);
    return to("HIGH", `Not every recent measurement (${summary}) is at or above ${pct(p.exitHighPpm!)}; liquidity stays HIGH.`);
  }
  // No earlier regime: only a unanimous reading decides. Anything across the low line is contradictory.
  if (allLow) return { regime: "LOW", changed: true, wait: null, reason: `First reading: ${summary}, all at or above ${pct(p.enterLowPpm)}.`, used: recent };
  if (allHigh) return to("HIGH", `First reading: ${summary}, all at or below ${pct(p.enterHighPpm!)}.`);
  if (recent.every((o) => o.impactPpm! < p.enterLowPpm)) return { regime: "NORMAL", changed: true, wait: null, reason: `First reading: ${summary}, all below ${pct(p.enterLowPpm)}.`, used: recent };
  return none("CONTRADICTORY", `First reading is split across the ${pct(p.enterLowPpm)} line (${summary}).`, recent);
}
