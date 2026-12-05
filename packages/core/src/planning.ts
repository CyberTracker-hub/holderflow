import { BPS_DENOMINATOR, assertNonNegative, minBig } from "./money";

export type DeferReason =
  | "BELOW_MINIMUM_BALANCE"
  | "NO_ELIGIBLE_RECIPIENTS"
  | "FEES_EXCEED_BUDGET"
  | "COST_EXCEEDS_VALUE";

export interface RoundPlanInput {
  /** Budget for this round after spendable-balance and limit calculations. */
  budgetLamports: bigint;
  /** Campaign threshold: do nothing until at least this much is available. */
  minRoundLamports: bigint;
  eligibleCount: number;
  maxRecipients: number;
  /** Each recipient must receive tokens bought with at least this many lamports. */
  minValuePerRecipientLamports: bigint;
  /** Delivery cost per recipient: token-account rent + amortised network and priority fees. */
  perRecipientCostLamports: bigint;
  /** Network + priority fees reserved for the purchase transaction itself. */
  swapFeeReserveLamports: bigint;
  /**
   * Delivery cost may be at most this fraction (bps) of the delivered value.
   * 10_000 means "never pay more to deliver a drop than the drop is worth".
   */
  maxCostToValueBps: bigint;
}

export type RoundPlan =
  | {
      kind: "EXECUTE";
      recipients: number;
      purchaseLamports: bigint;
      distributionReserveLamports: bigint;
      swapFeeReserveLamports: bigint;
      valuePerRecipientLamports: bigint;
      limitedBy: "ELIGIBLE" | "MAX_RECIPIENTS" | "MIN_VALUE" | "COST_RATIO";
    }
  | { kind: "DEFER"; reason: DeferReason; detail: string };

/**
 * Decides how many recipients a round can economically serve and how the budget is
 * split between buying tokens and paying to deliver them.
 *
 * With usable budget U, per-recipient cost c and minimum value v:
 *   value rule:  (U − n·c) / n ≥ v            ⇒ n ≤ U / (c + v)
 *   cost rule:   n·c ≤ r · (U − n·c)          ⇒ n ≤ r·U / (c · (1 + r)),  r = maxCostToValueBps / 10_000
 *
 * The round is deferred rather than executed with meaningless dust transfers.
 */
export function planRound(input: RoundPlanInput): RoundPlan {
  assertNonNegative(input.budgetLamports, "budgetLamports");
  assertNonNegative(input.perRecipientCostLamports, "perRecipientCostLamports");
  if (input.minValuePerRecipientLamports <= 0n) throw new Error("minValuePerRecipientLamports must be positive");
  if (input.maxCostToValueBps <= 0n) throw new Error("maxCostToValueBps must be positive");
  if (!Number.isInteger(input.eligibleCount) || input.eligibleCount < 0) throw new Error("eligibleCount invalid");
  if (!Number.isInteger(input.maxRecipients) || input.maxRecipients < 1) throw new Error("maxRecipients invalid");

  if (input.budgetLamports < input.minRoundLamports) {
    return { kind: "DEFER", reason: "BELOW_MINIMUM_BALANCE", detail: "Budget is below the campaign's minimum round size." };
  }
  if (input.eligibleCount === 0) {
    return { kind: "DEFER", reason: "NO_ELIGIBLE_RECIPIENTS", detail: "No enrolled wallet is currently eligible." };
  }
  const usable = input.budgetLamports - input.swapFeeReserveLamports;
  if (usable <= 0n) {
    return { kind: "DEFER", reason: "FEES_EXCEED_BUDGET", detail: "Purchase fees alone exceed the round budget." };
  }

  const c = input.perRecipientCostLamports;
  const v = input.minValuePerRecipientLamports;
  const r = input.maxCostToValueBps;

  const byValue = usable / (c + v);
  const byCost = c === 0n ? BigInt(Number.MAX_SAFE_INTEGER) : (r * usable) / (c * (BPS_DENOMINATOR + r));
  const eligible = BigInt(input.eligibleCount);
  const cap = BigInt(input.maxRecipients);
  const n = minBig(eligible, cap, byValue, byCost);

  if (n < 1n) {
    return {
      kind: "DEFER",
      reason: "COST_EXCEEDS_VALUE",
      detail: "Delivering even one distribution would cost more than the campaign's rules allow. Funds carry over.",
    };
  }

  const distributionReserve = n * c;
  const purchase = usable - distributionReserve;
  const limitedBy =
    n === byValue && n < eligible && n < cap
      ? "MIN_VALUE"
      : n === byCost && n < eligible && n < cap
        ? "COST_RATIO"
        : n === cap && n < eligible
          ? "MAX_RECIPIENTS"
          : "ELIGIBLE";

  return {
    kind: "EXECUTE",
    recipients: Number(n),
    purchaseLamports: purchase,
    distributionReserveLamports: distributionReserve,
    swapFeeReserveLamports: input.swapFeeReserveLamports,
    valuePerRecipientLamports: purchase / n,
    limitedBy,
  };
}

export interface Allocation {
  recipients: number;
  amountPerRecipient: bigint;
  totalAllocated: bigint;
  /** Tokens that stay in the vault and roll into the next round. */
  remainder: bigint;
}

/** Splits the tokens that actually arrived (never the quoted amount) equally across recipients. */
export function allocateTokens(tokensReceived: bigint, recipients: number): Allocation {
  if (tokensReceived <= 0n) throw new Error("tokensReceived must be positive");
  if (!Number.isInteger(recipients) || recipients < 1) throw new Error("recipients must be a positive integer");
  const n = BigInt(recipients);
  const amountPerRecipient = tokensReceived / n;
  if (amountPerRecipient === 0n) throw new Error("Token amount too small to split across recipients");
  const totalAllocated = amountPerRecipient * n;
  return { recipients, amountPerRecipient, totalAllocated, remainder: tokensReceived - totalAllocated };
}
