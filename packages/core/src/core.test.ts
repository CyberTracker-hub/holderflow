import { describe, expect, it } from "vitest";
import {
  InvalidTransitionError,
  CAMPAIGN_STATES,
  allocateProRata,
  allocateTokens,
  assertTransition,
  canTransition,
  capRoundBudget,
  checkQuote,
  classifyDeposit,
  computeSpendable,
  evaluateEligibility,
  formatUnits,
  lamportsToSol,
  mulBps,
  parseUnits,
  planHolderRound,
  planRound,
  ratioBps,
  ratioStringToBps,
  recoveryActionFor,
  selectRecipients,
  solToLamports,
  toBigInt,
  type Candidate,
  type NormalizedQuote,
} from "./index";

describe("lamport arithmetic", () => {
  it("parses and formats exactly", () => {
    expect(solToLamports("1")).toBe(1_000_000_000n);
    expect(solToLamports("0.000000001")).toBe(1n);
    expect(solToLamports("123456789.123456789")).toBe(123_456_789_123_456_789n);
    expect(lamportsToSol(1_500_000_000n)).toBe("1.5");
    expect(lamportsToSol(1n)).toBe("0.000000001");
    expect(formatUnits(-1_050_000n, 6)).toBe("-1.05");
  });

  it("does not lose precision where floating point would", () => {
    // 0.1 + 0.2 !== 0.3 in IEEE-754; the integer path is exact.
    expect(solToLamports("0.1") + solToLamports("0.2")).toBe(solToLamports("0.3"));
    expect(parseUnits("9007199254740993", 0)).toBe(9_007_199_254_740_993n);
  });

  it("rejects excess precision, negatives and garbage", () => {
    expect(() => solToLamports("0.0000000001")).toThrow();
    expect(() => solToLamports("-1")).toThrow();
    expect(() => solToLamports("1e9")).toThrow();
    expect(() => toBigInt(1.5)).toThrow();
    expect(() => toBigInt(2 ** 60)).toThrow();
  });

  it("computes basis points rounding down", () => {
    expect(mulBps(1_000_000_007n, 250)).toBe(25_000_000n);
    expect(ratioBps(1n, 3n)).toBe(3333n);
    expect(ratioBps(1n, 0n)).toBeNull();
    expect(ratioStringToBps("0.0123")).toBe(123n);
    expect(ratioStringToBps("0.00011")).toBe(2n); // rounds up: never understate impact
  });
});

describe("fee accounting: spendable balance", () => {
  const base = {
    confirmedBalanceLamports: solToLamports("1"),
    reservedTransactionFeesLamports: 100_000n,
    accountCreationCostsLamports: 2_039_280n * 10n,
    pendingReservationsLamports: solToLamports("0.2"),
    operationalReserveLamports: solToLamports("0.02"),
  };

  it("subtracts every reservation", () => {
    expect(computeSpendable(base).spendableLamports).toBe(1_000_000_000n - 100_000n - 20_392_800n - 200_000_000n - 20_000_000n);
  });

  it("never goes negative and never spends the reserve", () => {
    expect(computeSpendable({ ...base, confirmedBalanceLamports: 10_000_000n }).spendableLamports).toBe(0n);
  });

  it("rejects negative inputs", () => {
    expect(() => computeSpendable({ ...base, pendingReservationsLamports: -1n })).toThrow();
  });
});

describe("budget enforcement", () => {
  const limits = {
    maxRoundLamports: solToLamports("0.5"),
    maxDailyLamports: solToLamports("2"),
    spentTodayLamports: 0n,
    globalMaxRoundLamports: solToLamports("1"),
    globalMaxDailyLamports: solToLamports("5"),
  };

  it("caps at the round limit", () => {
    expect(capRoundBudget(solToLamports("3"), limits)).toEqual({ budgetLamports: solToLamports("0.5"), limitedBy: "ROUND_LIMIT" });
  });

  it("caps at what is left of the daily limit", () => {
    const r = capRoundBudget(solToLamports("3"), { ...limits, spentTodayLamports: solToLamports("1.9") });
    expect(r).toEqual({ budgetLamports: solToLamports("0.1"), limitedBy: "DAILY_LIMIT" });
  });

  it("returns zero once the daily limit is exhausted", () => {
    expect(capRoundBudget(solToLamports("3"), { ...limits, spentTodayLamports: solToLamports("2") }).budgetLamports).toBe(0n);
  });

  it("applies no daily cap when neither the campaign nor the operator sets one", () => {
    const open = { ...limits, maxDailyLamports: null, globalMaxDailyLamports: null, spentTodayLamports: solToLamports("500") };
    expect(capRoundBudget(solToLamports("3"), open)).toEqual({ budgetLamports: solToLamports("0.5"), limitedBy: "ROUND_LIMIT" });
    // An operator ceiling still binds a campaign that has none of its own.
    const r = capRoundBudget(solToLamports("3"), { ...open, globalMaxDailyLamports: solToLamports("500.2") });
    expect(r).toEqual({ budgetLamports: solToLamports("0.2"), limitedBy: "GLOBAL_DAILY_LIMIT" });
  });

  it("lets the operator ceiling override a looser campaign setting", () => {
    const r = capRoundBudget(solToLamports("3"), { ...limits, maxRoundLamports: solToLamports("9") });
    expect(r.limitedBy).toBe("GLOBAL_ROUND_LIMIT");
  });
});

describe("distribution planning", () => {
  const input = {
    budgetLamports: solToLamports("1"),
    minRoundLamports: solToLamports("0.05"),
    eligibleCount: 10_000,
    maxRecipients: 500,
    minValuePerRecipientLamports: solToLamports("0.002"),
    perRecipientCostLamports: 2_039_280n + 5_000n,
    swapFeeReserveLamports: 50_000n,
    maxCostToValueBps: 10_000n,
  };

  it("never plans more recipients than the value and cost rules allow", () => {
    const plan = planRound(input);
    if (plan.kind !== "EXECUTE") throw new Error("expected EXECUTE");
    expect(plan.valuePerRecipientLamports).toBeGreaterThanOrEqual(input.minValuePerRecipientLamports);
    expect(plan.distributionReserveLamports).toBeLessThanOrEqual(plan.purchaseLamports);
    expect(plan.purchaseLamports + plan.distributionReserveLamports + plan.swapFeeReserveLamports).toBe(input.budgetLamports);
    expect(plan.recipients).toBeLessThanOrEqual(input.maxRecipients);
  });

  it("does not inflate reach with meaningless transfers", () => {
    // A Snowball-style $0.001 drop next to ~0.002 SOL of rent fails the cost rule.
    const dust = planRound({ ...input, minValuePerRecipientLamports: 10_000n, maxCostToValueBps: 10_000n });
    if (dust.kind !== "EXECUTE") throw new Error("expected EXECUTE");
    expect(dust.limitedBy).toBe("COST_RATIO");
    expect(dust.valuePerRecipientLamports).toBeGreaterThanOrEqual(input.perRecipientCostLamports);
  });

  it("defers instead of executing an uneconomic round", () => {
    expect(planRound({ ...input, budgetLamports: solToLamports("0.01") })).toMatchObject({ kind: "DEFER", reason: "BELOW_MINIMUM_BALANCE" });
    expect(planRound({ ...input, eligibleCount: 0 })).toMatchObject({ kind: "DEFER", reason: "NO_ELIGIBLE_RECIPIENTS" });
    expect(planRound({ ...input, budgetLamports: solToLamports("0.05"), minValuePerRecipientLamports: solToLamports("1") })).toMatchObject({
      kind: "DEFER",
      reason: "COST_EXCEEDS_VALUE",
    });
    expect(planRound({ ...input, minRoundLamports: 0n, budgetLamports: 40_000n })).toMatchObject({ kind: "DEFER", reason: "FEES_EXCEED_BUDGET" });
  });

  it("allocates actual tokens equally and carries the remainder", () => {
    const a = allocateTokens(1_000_003n, 7);
    expect(a.amountPerRecipient).toBe(142_857n);
    expect(a.totalAllocated + a.remainder).toBe(1_000_003n);
    expect(() => allocateTokens(3n, 7)).toThrow();
  });
});

describe("paying holders in proportion to their balance", () => {
  it("splits what arrived by balance, rounds every share down and keeps the remainder", () => {
    const a = allocateProRata(1_000_003n, [1n, 3n, 6n]);
    expect(a.amounts).toEqual([100_000n, 300_000n, 600_001n]);
    expect(a.totalAllocated + a.remainder).toBe(1_000_003n);
    expect(a.remainder).toBe(2n);
    // Never hands out more than arrived, whatever the weights.
    const b = allocateProRata(10n, [7n, 7n, 7n]);
    expect(b.amounts).toEqual([3n, 3n, 3n]);
    expect(b.totalAllocated).toBeLessThanOrEqual(10n);
    // Works for balances far beyond what a JS number can hold.
    const huge = allocateProRata(10n ** 30n, [10n ** 28n, 3n * 10n ** 28n]);
    expect(huge.amounts).toEqual([25n * 10n ** 28n, 75n * 10n ** 28n]);
  });

  it("rejects an empty or non-positive input instead of guessing", () => {
    expect(() => allocateProRata(0n, [1n])).toThrow();
    expect(() => allocateProRata(10n, [])).toThrow();
    expect(() => allocateProRata(10n, [1n, 0n])).toThrow();
  });

  const base = { budgetLamports: 100_000_000n, minRoundLamports: 50_000_000n, maxRecipients: 100, swapFeeReserveLamports: 100_000n, maxCostToValueBps: 10_000n };
  const holder = (wallet: string, balance: bigint, deliveryCostLamports = 1_000n) => ({ wallet, balance, deliveryCostLamports });

  it("pays every holder whose share covers its delivery cost and reserves exactly those costs", () => {
    const plan = planHolderRound({ ...base, holders: [holder("a", 10n), holder("b", 30n), holder("c", 60n)] });
    expect(plan).toMatchObject({ kind: "EXECUTE", distributionReserveLamports: 3_000n, purchaseLamports: 100_000_000n - 100_000n - 3_000n, limitedBy: "ELIGIBLE" });
    expect(plan.kind === "EXECUTE" && plan.holders.map((h) => h.wallet)).toEqual(["c", "b", "a"]);
  });

  it("drops dust holders, and frees their delivery cost for the purchase", () => {
    const plan = planHolderRound({ ...base, holders: [holder("whale", 1_000_000_000n), holder("dust", 1n), holder("no-account", 1_000n, 2_000_000n)] });
    expect(plan.kind === "EXECUTE" && plan.holders.map((h) => h.wallet)).toEqual(["whale"]);
    expect(plan).toMatchObject({ distributionReserveLamports: 1_000n, purchaseLamports: 100_000_000n - 100_000n - 1_000n, limitedBy: "COST_RATIO" });
  });

  it("keeps the largest holders when there are more than the campaign pays per round, whatever the input order", () => {
    const holders = Array.from({ length: 10 }, (_, i) => holder(`w${i}`, BigInt(i + 1) * 1_000n));
    const forward = planHolderRound({ ...base, maxRecipients: 4, holders });
    const backward = planHolderRound({ ...base, maxRecipients: 4, holders: [...holders].reverse() });
    expect(forward).toEqual(backward);
    expect(forward.kind === "EXECUTE" && forward.holders.map((h) => h.wallet)).toEqual(["w9", "w8", "w7", "w6"]);
    expect(forward).toMatchObject({ limitedBy: "MAX_RECIPIENTS" });
  });

  it("defers instead of spending when nobody can be paid sensibly", () => {
    expect(planHolderRound({ ...base, holders: [] })).toMatchObject({ kind: "DEFER", reason: "NO_ELIGIBLE_RECIPIENTS" });
    expect(planHolderRound({ ...base, budgetLamports: 1n, holders: [holder("a", 1n)] })).toMatchObject({ kind: "DEFER", reason: "BELOW_MINIMUM_BALANCE" });
    expect(planHolderRound({ ...base, minRoundLamports: 0n, budgetLamports: 100_000n, holders: [holder("a", 1n)] })).toMatchObject({ kind: "DEFER", reason: "FEES_EXCEED_BUDGET" });
    // Delivery would cost more than the whole purchase.
    expect(planHolderRound({ ...base, holders: [holder("a", 1n, 80_000_000n)] })).toMatchObject({ kind: "DEFER", reason: "COST_EXCEEDS_VALUE" });
  });

  it("still pays the big holders when reserving for everyone at once would eat the budget", () => {
    const plan = planHolderRound({ ...base, holders: [holder("big", 1_000n, 1_000n), holder("x", 10n, 60_000_000n), holder("y", 9n, 60_000_000n)] });
    expect(plan.kind === "EXECUTE" && plan.holders.map((h) => h.wallet)).toEqual(["big"]);
  });
});

describe("campaign state machine", () => {
  it("allows the happy path", () => {
    const path = [
      "DRAFT", "VERIFYING", "AWAITING_FUNDS", "READY", "QUOTING", "PURCHASING", "PURCHASE_CONFIRMED",
      "SELECTING_RECIPIENTS", "DISTRIBUTING", "RECONCILING", "COMPLETED", "AWAITING_FUNDS",
    ] as const;
    for (let i = 1; i < path.length; i++) assertTransition(path[i - 1]!, path[i]!);
  });

  it("rejects skipping reconciliation and leaving CLOSED", () => {
    expect(() => assertTransition("DISTRIBUTING", "COMPLETED")).toThrow(InvalidTransitionError);
    expect(() => assertTransition("PURCHASING", "PAUSED")).toThrow(InvalidTransitionError);
    for (const s of CAMPAIGN_STATES) expect(canTransition("CLOSED", s)).toBe(false);
  });

  it("maps every in-flight state to a safe recovery action", () => {
    expect(recoveryActionFor("QUOTING")).toBe("RESTART_QUOTE");
    expect(recoveryActionFor("PURCHASING")).toBe("RECONCILE_PURCHASE");
    expect(recoveryActionFor("DISTRIBUTING")).toBe("RECONCILE_DISTRIBUTION");
    expect(recoveryActionFor("READY")).toBe("NONE");
  });
});

describe("eligibility", () => {
  const now = new Date("2026-11-28T00:00:00Z");
  const ok: Candidate = {
    wallet: "W1",
    enrolled: true,
    consentRevoked: false,
    enrollmentExpiresAt: new Date("2027-01-01T00:00:00Z"),
    tokenBalance: 0n,
    alreadyReceived: false,
    isVaultOrTreasury: false,
    isPlainWallet: true,
    denylisted: false,
    underReview: false,
    observedTransactionCount: 40,
    firstSeenAt: new Date("2026-01-01T00:00:00Z"),
    lastActiveAt: new Date("2026-11-20T00:00:00Z"),
  };
  const rules = { minTransactionCount: 5, minWalletAgeDays: 30, activeWithinDays: 90 };

  it("accepts an enrolled, non-holding, active wallet", () => {
    expect(evaluateEligibility(ok, rules, now)).toEqual({ wallet: "W1", eligible: true, reasons: [] });
  });

  it("reports every exclusion reason", () => {
    const d = evaluateEligibility(
      { ...ok, enrolled: false, tokenBalance: 5n, alreadyReceived: true, isPlainWallet: false, observedTransactionCount: 1 },
      rules,
      now,
    );
    expect(d.eligible).toBe(false);
    expect(d.reasons).toEqual(
      expect.arrayContaining(["NOT_ENROLLED", "ALREADY_HOLDS_TOKEN", "ALREADY_RECEIVED", "NOT_A_PLAIN_WALLET", "INSUFFICIENT_ACTIVITY"]),
    );
  });

  it("fails closed when the balance could not be read, consent is revoked or enrollment expired", () => {
    expect(evaluateEligibility({ ...ok, tokenBalance: null }, rules, now).reasons).toContain("BALANCE_UNVERIFIED");
    expect(evaluateEligibility({ ...ok, consentRevoked: true }, rules, now).reasons).toContain("CONSENT_REVOKED");
    expect(evaluateEligibility({ ...ok, enrollmentExpiresAt: new Date("2026-11-01T00:00:00Z") }, rules, now).reasons).toContain("ENROLLMENT_EXPIRED");
    expect(evaluateEligibility({ ...ok, firstSeenAt: new Date("2026-11-20T00:00:00Z") }, rules, now).reasons).toContain("WALLET_TOO_NEW");
  });
});

describe("recipient selection", () => {
  const wallets = Array.from({ length: 200 }, (_, i) => `wallet-${i}`);
  const base = { campaignId: "c1", roundId: "r1", entropy: "sig-abc", eligibleWallets: wallets, count: 20 };

  it("is deterministic and independent of input order", () => {
    const a = selectRecipients(base);
    const b = selectRecipients({ ...base, eligibleWallets: [...wallets].reverse() });
    expect(a.selected).toEqual(b.selected);
    expect(a.eligibleSetHash).toBe(b.eligibleSetHash);
    expect(new Set(a.selected).size).toBe(20);
  });

  it("changes with the entropy and never returns duplicates or more than available", () => {
    expect(selectRecipients({ ...base, entropy: "sig-xyz" }).selected).not.toEqual(selectRecipients(base).selected);
    const few = selectRecipients({ ...base, eligibleWallets: ["a", "a", "b"], count: 10 });
    expect(few.selected.sort()).toEqual(["a", "b"]);
  });
});

describe("quote validation", () => {
  const quote: NormalizedQuote = {
    adapter: "test",
    inputLamports: 1_000_000n,
    expectedOut: 1_000_000n,
    minOut: 990_000n,
    priceImpactBps: 40n,
    slippageBps: 100n,
    fetchedAtMs: 1_000,
  };
  const policy = { maxPriceImpactBps: 200n, maxSlippageBps: 100n, maxQuoteAgeMs: 5_000, requirePriceImpact: true };

  it("accepts a fresh quote inside policy", () => {
    expect(checkQuote(quote, policy, 1_000_000n, 2_000)).toEqual({ ok: true, rejections: [] });
  });

  it("rejects stale, high-impact, loose or mismatched quotes", () => {
    expect(checkQuote(quote, policy, 1_000_000n, 60_000).rejections).toContain("STALE_QUOTE");
    expect(checkQuote({ ...quote, priceImpactBps: 900n }, policy, 1_000_000n, 2_000).rejections).toContain("PRICE_IMPACT_TOO_HIGH");
    expect(checkQuote({ ...quote, priceImpactBps: null }, policy, 1_000_000n, 2_000).rejections).toContain("PRICE_IMPACT_UNKNOWN");
    expect(checkQuote({ ...quote, minOut: 900_000n }, policy, 1_000_000n, 2_000).rejections).toContain("MIN_OUT_BELOW_SLIPPAGE_FLOOR");
    expect(checkQuote({ ...quote, slippageBps: 500n }, policy, 1_000_000n, 2_000).rejections).toContain("SLIPPAGE_TOO_HIGH");
    expect(checkQuote(quote, policy, 2_000_000n, 2_000).rejections).toContain("INPUT_MISMATCH");
    expect(checkQuote({ ...quote, expectedOut: 0n, minOut: 0n }, policy, 1_000_000n, 2_000).rejections).toContain("ZERO_OUTPUT");
  });
});

describe("deposit classification", () => {
  const facts = { vaultLamportDelta: 5_000n, failed: false, hasCreatorFeeDistributionForMint: false, systemTransferSource: null, vaultIsSigner: false };

  it("separates verified creator fees from direct deposits", () => {
    expect(classifyDeposit({ ...facts, hasCreatorFeeDistributionForMint: true }).source).toBe("VERIFIED_CREATOR_FEE");
    expect(classifyDeposit({ ...facts, systemTransferSource: "Sender" })).toMatchObject({ source: "DIRECT_DEPOSIT", sourceWallet: "Sender" });
    expect(classifyDeposit(facts).source).toBe("UNCLASSIFIED");
  });

  it("ignores failed transactions, outflows and our own transactions", () => {
    expect(classifyDeposit({ ...facts, failed: true }).isDeposit).toBe(false);
    expect(classifyDeposit({ ...facts, vaultLamportDelta: -1n }).isDeposit).toBe(false);
    expect(classifyDeposit({ ...facts, vaultIsSigner: true }).isDeposit).toBe(false);
  });
});
