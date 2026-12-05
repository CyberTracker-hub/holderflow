import { assertNonNegative, minBig } from "./money";

export interface SpendableInput {
  /** Vault lamports confirmed at the commitment level the campaign trusts (finalized). */
  confirmedBalanceLamports: bigint;
  /** Fees set aside for transactions the round will send (swap + transfer batches). */
  reservedTransactionFeesLamports: bigint;
  /** Rent for token accounts the round will have to create. */
  accountCreationCostsLamports: bigint;
  /** Lamports already promised to in-flight transactions that have not settled. */
  pendingReservationsLamports: bigint;
  /** Floor that must always remain in the vault (rent exemption + operating reserve). */
  operationalReserveLamports: bigint;
}

export interface SpendableResult extends SpendableInput {
  spendableLamports: bigint;
}

/**
 * Spendable SOL = confirmed balance − reserved fees − account creation costs
 *                 − pending reservations − operational reserve, floored at zero.
 */
export function computeSpendable(input: SpendableInput): SpendableResult {
  for (const [key, value] of Object.entries(input)) assertNonNegative(value as bigint, key);
  const raw =
    input.confirmedBalanceLamports -
    input.reservedTransactionFeesLamports -
    input.accountCreationCostsLamports -
    input.pendingReservationsLamports -
    input.operationalReserveLamports;
  return { ...input, spendableLamports: raw > 0n ? raw : 0n };
}

export interface SpendLimits {
  maxRoundLamports: bigint;
  /** Rolling 24-hour limit set by the creator; null = no daily limit. */
  maxDailyLamports: bigint | null;
  spentTodayLamports: bigint;
  /** Operator-wide ceilings from the environment; they always win over campaign settings. */
  globalMaxRoundLamports: bigint;
  /** null = the deployment sets no daily ceiling. */
  globalMaxDailyLamports: bigint | null;
}

export type BudgetLimiter = "SPENDABLE" | "ROUND_LIMIT" | "DAILY_LIMIT" | "GLOBAL_ROUND_LIMIT" | "GLOBAL_DAILY_LIMIT";

export interface RoundBudget {
  budgetLamports: bigint;
  limitedBy: BudgetLimiter;
}

/** Applies per-round and rolling daily limits to the spendable balance. */
export function capRoundBudget(spendableLamports: bigint, limits: SpendLimits): RoundBudget {
  assertNonNegative(spendableLamports, "spendableLamports");
  const remaining = (max: bigint) => (max > limits.spentTodayLamports ? max - limits.spentTodayLamports : 0n);
  const candidates: Array<[BudgetLimiter, bigint]> = [
    ["SPENDABLE", spendableLamports],
    ["ROUND_LIMIT", limits.maxRoundLamports],
    ["GLOBAL_ROUND_LIMIT", limits.globalMaxRoundLamports],
  ];
  if (limits.maxDailyLamports !== null) candidates.push(["DAILY_LIMIT", remaining(limits.maxDailyLamports)]);
  if (limits.globalMaxDailyLamports !== null) candidates.push(["GLOBAL_DAILY_LIMIT", remaining(limits.globalMaxDailyLamports)]);
  const budget = minBig(candidates[0]![1], ...candidates.slice(1).map(([, v]) => v));
  const limitedBy = candidates.find(([, v]) => v === budget)![0];
  return { budgetLamports: budget, limitedBy };
}
