import { ratioBps } from "@holderflow/core";

export const RETENTION_WINDOWS = {
  "1h": 3_600_000,
  "24h": 86_400_000,
  "7d": 7 * 86_400_000,
  "30d": 30 * 86_400_000,
} as const;

export type RetentionWindow = keyof typeof RETENTION_WINDOWS;

export interface RecipientObservation {
  wallet: string;
  distributedAt: Date;
  /**
   * Balance snapshots taken after the distribution. Retention at a window uses the
   * first snapshot at or after `distributedAt + window`.
   */
  snapshots: ReadonlyArray<{ observedAt: Date; balance: bigint }>;
}

export interface RetentionResult {
  window: RetentionWindow;
  /** Recipients whose window has elapsed AND for whom a qualifying snapshot exists. */
  observed: number;
  retained: number;
  /** Recipients whose window has not elapsed yet. */
  notYetDue: number;
  /** Window elapsed but no snapshot was captured — excluded from the rate, never guessed. */
  unobserved: number;
  /** retained / observed in basis points; null when nothing has been observed. */
  rateBps: bigint | null;
}

/**
 * Retention = recipients that still hold a positive balance at the observation time,
 * divided by recipients actually observed. It says nothing about intent, engagement
 * or causation, and incomplete observations are reported instead of being assumed.
 */
export function computeRetention(recipients: readonly RecipientObservation[], window: RetentionWindow, now: Date): RetentionResult {
  const windowMs = RETENTION_WINDOWS[window];
  let observed = 0;
  let retained = 0;
  let notYetDue = 0;
  let unobserved = 0;

  for (const r of recipients) {
    const due = r.distributedAt.getTime() + windowMs;
    if (due > now.getTime()) {
      notYetDue++;
      continue;
    }
    const snapshot = r.snapshots
      .filter((s) => s.observedAt.getTime() >= due)
      .sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime())[0];
    if (!snapshot) {
      unobserved++;
      continue;
    }
    observed++;
    if (snapshot.balance > 0n) retained++;
  }

  return { window, observed, retained, notYetDue, unobserved, rateBps: ratioBps(BigInt(retained), BigInt(observed)) };
}

/** Total campaign expenditure / confirmed unique recipients, in lamports. Null when undefined. */
export function costPerRecipient(totalExpenditureLamports: bigint, confirmedUniqueRecipients: number): bigint | null {
  return confirmedUniqueRecipients > 0 ? totalExpenditureLamports / BigInt(confirmedUniqueRecipients) : null;
}

/** Total campaign expenditure / observed retained recipients, in lamports. Null when undefined. */
export function costPerRetainedRecipient(totalExpenditureLamports: bigint, observedRetained: number): bigint | null {
  return observedRetained > 0 ? totalExpenditureLamports / BigInt(observedRetained) : null;
}

export function completionRateBps(confirmed: number, planned: number): bigint | null {
  return ratioBps(BigInt(confirmed), BigInt(planned));
}

export function failureRateBps(failedTransactions: number, totalTransactions: number): bigint | null {
  return ratioBps(BigInt(failedTransactions), BigInt(totalTransactions));
}

export interface PricePoint {
  observedAt: Date;
  /** USD per SOL in micro-dollars (1e-6 USD), integer. */
  solUsdMicros: bigint;
}

/**
 * Values a historical lamport amount using the price observation closest to — and no
 * later than `maxSkewMs` from — the time of the event. Returns null rather than
 * falling back to today's price.
 */
export function historicalUsdMicros(lamports: bigint, at: Date, prices: readonly PricePoint[], maxSkewMs = 3_600_000): bigint | null {
  let best: PricePoint | null = null;
  let bestSkew = Number.POSITIVE_INFINITY;
  for (const p of prices) {
    const skew = Math.abs(p.observedAt.getTime() - at.getTime());
    if (skew < bestSkew) {
      best = p;
      bestSkew = skew;
    }
  }
  if (!best || bestSkew > maxSkewMs) return null;
  return (lamports * best.solUsdMicros) / 1_000_000_000n;
}

export const METRIC_DEFINITIONS: Record<string, string> = {
  walletsReached: "Unique wallets with a confirmed distribution transfer from this campaign. Not the same as holders.",
  retainedRecipients: "Reached wallets that still held a positive balance at the most recent observation.",
  retentionRate: "Retained recipients ÷ observed recipients. Does not establish purchasing intent, engagement or causation.",
  costPerRecipient: "Total campaign expenditure ÷ confirmed unique recipients.",
  costPerRetainedRecipient: "Total campaign expenditure ÷ observed retained recipients.",
  distributionValue: "Value of distributed tokens at the time of each round, from timestamped price observations.",
  solReceived: "Finalized inbound SOL recorded for the campaign vault, by source classification.",
  solSpent: "SOL that left the vault for purchases, account rent and network fees.",
  completionRate: "Confirmed transfers ÷ planned transfers across completed rounds.",
};
