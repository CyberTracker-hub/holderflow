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
    return { kind: "DEFER", reason: "NO_ELIGIBLE_RECIPIENTS", detail: "No wallet is currently eligible to receive." };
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

export interface ProRataAllocation {
  /** One amount per weight, in the same order. A share that rounds down to zero is zero. */
  amounts: bigint[];
  totalAllocated: bigint;
  /** Tokens that stay in the vault and roll into the next round. */
  remainder: bigint;
}

/**
 * Splits the tokens that actually arrived in proportion to `weights` (holder balances).
 * Every share is rounded down, so the sum can never exceed what arrived; the rounding
 * remainder stays in the vault.
 */
export function allocateProRata(tokensReceived: bigint, weights: readonly bigint[]): ProRataAllocation {
  if (tokensReceived <= 0n) throw new Error("tokensReceived must be positive");
  if (weights.length === 0) throw new Error("weights must not be empty");
  let total = 0n;
  for (const weight of weights) {
    if (weight <= 0n) throw new Error("every weight must be positive");
    total += weight;
  }
  const amounts = weights.map((weight) => (tokensReceived * weight) / total);
  const totalAllocated = amounts.reduce((sum, amount) => sum + amount, 0n);
  return { amounts, totalAllocated, remainder: tokensReceived - totalAllocated };
}

export interface HolderCandidate {
  wallet: string;
  /** Tokens held when the snapshot was taken. */
  balance: bigint;
  /** What it costs the vault to deliver to this holder: its share of fees, plus rent if it has no token account yet. */
  deliveryCostLamports: bigint;
}

export interface HolderRoundInput {
  budgetLamports: bigint;
  minRoundLamports: bigint;
  holders: readonly HolderCandidate[];
  maxRecipients: number;
  swapFeeReserveLamports: bigint;
  /** A holder is paid only if delivery costs at most this fraction (bps) of what the holder receives. */
  maxCostToValueBps: bigint;
}

export type HolderRoundPlan =
  | {
      kind: "EXECUTE";
      /** The holders this round pays, largest first. */
      holders: HolderCandidate[];
      purchaseLamports: bigint;
      distributionReserveLamports: bigint;
      swapFeeReserveLamports: bigint;
      limitedBy: "ELIGIBLE" | "MAX_RECIPIENTS" | "COST_RATIO";
    }
  | { kind: "DEFER"; reason: DeferReason; detail: string };

const byBalanceDesc = (a: HolderCandidate, b: HolderCandidate): number => (a.balance === b.balance ? (a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : 0) : a.balance > b.balance ? -1 : 1);

/**
 * Plans a round that pays holders in proportion to what they hold.
 *
 * The largest `maxRecipients` holders are considered. A holder is dropped when its share of the
 * purchase would be worth less than the cost of delivering it (scaled by `maxCostToValueBps`),
 * so the vault never spends more on a transfer than the transfer carries. Dropping a holder
 * frees its delivery cost and raises every remaining share, so the check is repeated until
 * nobody else falls out; the result does not depend on the order of the input.
 */
export function planHolderRound(input: HolderRoundInput): HolderRoundPlan {
  assertNonNegative(input.budgetLamports, "budgetLamports");
  assertNonNegative(input.swapFeeReserveLamports, "swapFeeReserveLamports");
  if (input.maxCostToValueBps <= 0n) throw new Error("maxCostToValueBps must be positive");
  if (!Number.isInteger(input.maxRecipients) || input.maxRecipients < 1) throw new Error("maxRecipients invalid");
  for (const holder of input.holders) assertNonNegative(holder.deliveryCostLamports, "deliveryCostLamports");

  if (input.budgetLamports < input.minRoundLamports) {
    return { kind: "DEFER", reason: "BELOW_MINIMUM_BALANCE", detail: "Budget is below the campaign's minimum round size." };
  }
  const candidates = input.holders.filter((holder) => holder.balance > 0n).sort(byBalanceDesc);
  if (candidates.length === 0) {
    return { kind: "DEFER", reason: "NO_ELIGIBLE_RECIPIENTS", detail: "No wallet is currently eligible to receive." };
  }
  const usable = input.budgetLamports - input.swapFeeReserveLamports;
  if (usable <= 0n) {
    return { kind: "DEFER", reason: "FEES_EXCEED_BUDGET", detail: "Purchase fees alone exceed the round budget." };
  }

  let chosen = candidates.slice(0, input.maxRecipients);
  let dropped = false;
  for (;;) {
    const reserve = chosen.reduce((sum, holder) => sum + holder.deliveryCostLamports, 0n);
    const purchase = usable - reserve;
    const total = chosen.reduce((sum, holder) => sum + holder.balance, 0n);
    // value_i = purchase * balance_i / total; keep when cost_i * 10_000 <= value_i * maxCostToValueBps.
    const kept = purchase <= 0n ? [] : chosen.filter((holder) => holder.deliveryCostLamports * BPS_DENOMINATOR * total <= purchase * holder.balance * input.maxCostToValueBps);
    if (kept.length === chosen.length) {
      return {
        kind: "EXECUTE",
        holders: chosen,
        purchaseLamports: purchase,
        distributionReserveLamports: reserve,
        swapFeeReserveLamports: input.swapFeeReserveLamports,
        limitedBy: dropped ? "COST_RATIO" : candidates.length > input.maxRecipients ? "MAX_RECIPIENTS" : "ELIGIBLE",
      };
    }
    dropped = true;
    // When nobody clears the bar at once (the reserve for everyone eats the budget), shed the
    // smallest holder and try again instead of giving up on the round.
    chosen = kept.length > 0 ? kept : chosen.slice(0, -1);
    if (chosen.length === 0) {
      return { kind: "DEFER", reason: "COST_EXCEEDS_VALUE", detail: "Delivering even one distribution would cost more than the campaign's rules allow. Funds carry over." };
    }
  }
}
