import { describe, expect, it } from "vitest";
import { isqrt, projectBuy, projectDeposit, projectSequence, zapSwapAmount, type PoolReserves } from "./amm";
import { BUYBACK_DEFAULTS, checkOrder, planBuyback, walkMeasurements, type BuyQuote } from "./buyback";
import { burnDecision, classifyLock, flatHalves, planLpDeposit, verifyPool, type PoolIdentity } from "./liquidity";
import { REGIME_DEFAULTS, decideRegime, type ImpactObservation } from "./regime";
import { DAM_SPLIT, allocateOwnShare, alreadyDistributed, classifySplit, fullAllocation, splitCreatorFees, splitFigures } from "./split";

const SOL = 1_000_000_000n;

describe("level 1 and level 2", () => {
  it("divides 100 SOL into exactly 20 + 40 + 32 + 8 at normal liquidity", () => {
    const a = fullAllocation(100n * SOL, "NORMAL");
    expect([a.bigDam, a.buyback, a.liquidity, a.reservoir]).toEqual([20n * SOL, 40n * SOL, 32n * SOL, 8n * SOL]);
    expect(a.own).toBe(80n * SOL);
  });

  it("divides 100 SOL into exactly 20 + 20 + 52 + 8 at low liquidity", () => {
    const a = fullAllocation(100n * SOL, "LOW");
    expect([a.bigDam, a.buyback, a.liquidity, a.reservoir]).toEqual([20n * SOL, 20n * SOL, 52n * SOL, 8n * SOL]);
  });

  it("uses 8,000 and 2,000 basis points", () => {
    expect(DAM_SPLIT).toEqual({ ownBps: 8_000, bigDamBps: 2_000 });
  });

  it("handles zero and one base unit without losing anything", () => {
    expect(fullAllocation(0n, "NORMAL")).toMatchObject({ own: 0n, bigDam: 0n, buyback: 0n, liquidity: 0n, reservoir: 0n });
    const one = fullAllocation(1n, "LOW");
    // One unit cannot be divided: it stays with the own dam, and there with the Reservoir.
    expect(one).toMatchObject({ bigDam: 0n, own: 1n, buyback: 0n, liquidity: 0n, reservoir: 1n, remainderToOwn: 1n, remainderToReservoir: 1n });
  });

  it("keeps every unit for awkward and very large amounts", () => {
    const amounts = [1n, 2n, 3n, 7n, 9n, 11n, 99n, 101n, 9_999n, 10_001n, 123_456_789n, 999_999_999_999n, 18_446_744_073_709_551_615n, 10n ** 30n + 7n];
    for (const amount of amounts) {
      for (const regime of ["NORMAL", "LOW"] as const) {
        const a = fullAllocation(amount, regime);
        expect(a.own + a.bigDam).toBe(amount);
        expect(a.buyback + a.liquidity + a.reservoir).toBe(a.own);
        expect(a.bigDam).toBe((amount * 2_000n) / 10_000n);
        for (const part of [a.own, a.bigDam, a.buyback, a.liquidity, a.reservoir]) expect(part >= 0n).toBe(true);
      }
    }
  });

  it("documents where the rounding remainder goes", () => {
    // 9 units: 20% is 1.8, rounded down to 1; the own dam gets 8, of which 0.8 is remainder (floor of 7.2 is 7).
    const l1 = splitCreatorFees(9n);
    expect(l1).toEqual({ own: 8n, bigDam: 1n, remainderToOwn: 1n });
    // 7 units at NORMAL: 3.5 -> 3, 2.8 -> 2, 0.7 -> 0; the Reservoir takes the two left over.
    const l2 = allocateOwnShare(7n, "NORMAL");
    expect(l2).toEqual({ buyback: 3n, liquidity: 2n, reservoir: 2n, remainderToReservoir: 2n });
  });

  it("never divides a payout Pump already divided", () => {
    expect(alreadyDistributed(80n * SOL)).toEqual({ own: 80n * SOL, bigDam: 0n, remainderToOwn: 0n });
  });

  it("refuses negative amounts and shares that do not add up", () => {
    expect(() => splitCreatorFees(-1n)).toThrow();
    expect(() => splitCreatorFees(10n, { ownBps: 8_000, bigDamBps: 1_000 })).toThrow();
    expect(() => allocateOwnShare(10n, "NORMAL", { NORMAL: { buybackBps: 5_000, liquidityBps: 4_000, reservoirBps: 500 }, LOW: { buybackBps: 2_500, liquidityBps: 6_500, reservoirBps: 1_000 } })).toThrow();
  });
});

describe("what a coin's fee configuration is called", () => {
  const own = "OWN";
  const big = "BIG";
  it("shows 80/20 locked only when both receivers match and the split is final", () => {
    const v = classifySplit({ shareholders: [{ address: own, shareBps: 8_000 }, { address: big, shareBps: 2_000 }], final: true, ownVault: own, bigDamVault: big, isMainToken: false });
    expect(v.status).toBe("LOCKED_80_20");
    expect(splitFigures(v)).toBe("80/20");
  });
  it("keeps an old final 70/30 as a legacy split with its real figures", () => {
    const v = classifySplit({ shareholders: [{ address: own, shareBps: 7_000 }, { address: big, shareBps: 3_000 }], final: true, ownVault: own, bigDamVault: big, isMainToken: false });
    expect(v.status).toBe("LEGACY_SPLIT");
    expect(v.label).toBe("Legacy split");
    expect(splitFigures(v)).toBe("70/30");
  });
  it("calls the main token's 100% a legacy split, counted once", () => {
    const v = classifySplit({ shareholders: [{ address: own, shareBps: 10_000 }], final: true, ownVault: own, bigDamVault: own, isMainToken: true });
    expect(v).toMatchObject({ status: "LEGACY_SPLIT", ownBps: 10_000, bigDamBps: 0 });
  });
  it("says incomplete while the split is not final", () => {
    expect(classifySplit({ shareholders: [{ address: own, shareBps: 8_000 }, { address: big, shareBps: 2_000 }], final: false, ownVault: own, bigDamVault: big, isMainToken: false }).status).toBe("INCOMPLETE");
  });
  it("says unverified when the configuration is unknown, wrong, or pays someone else", () => {
    expect(classifySplit({ shareholders: null, final: false, ownVault: own, bigDamVault: big, isMainToken: false }).status).toBe("UNVERIFIED");
    expect(classifySplit({ shareholders: [{ address: own, shareBps: 5_000 }], final: true, ownVault: own, bigDamVault: big, isMainToken: false }).status).toBe("UNVERIFIED");
    expect(classifySplit({ shareholders: [{ address: "SOMEONE", shareBps: 10_000 }], final: true, ownVault: own, bigDamVault: big, isMainToken: false }).status).toBe("UNVERIFIED");
    // 80/20 on paper, but the 20% goes to an unknown address: not "80/20 locked".
    const other = classifySplit({ shareholders: [{ address: own, shareBps: 8_000 }, { address: "SOMEONE", shareBps: 2_000 }], final: true, ownVault: own, bigDamVault: big, isMainToken: false });
    expect(other.status).toBe("LEGACY_SPLIT");
    expect(other.otherBps).toBe(2_000);
  });
});

describe("liquidity level", () => {
  const p = REGIME_DEFAULTS;
  const obs = (minutesAgo: number, ppm: number | null, source = "a", pool = "POOL"): ImpactObservation => ({ atMs: 1_000_000_000 - minutesAgo * 60_000, pool, order: p.referenceOrder, impactPpm: ppm, source });
  const now = 1_000_000_000;

  it("needs several agreeing observations to enter low liquidity", () => {
    expect(decideRegime({ previous: "NORMAL", pool: "POOL", nowMs: now, observations: [obs(1, 3_000), obs(3, 3_100), obs(5, 900)] }).regime).toBe("NORMAL");
    const d = decideRegime({ previous: "NORMAL", pool: "POOL", nowMs: now, observations: [obs(1, 3_000), obs(3, 3_100), obs(5, 2_700)] });
    expect(d).toMatchObject({ regime: "LOW", changed: true });
  });

  it("leaves low liquidity at a lower line than it enters", () => {
    // 0.20% is below the 0.25% entry line but above the 0.15% exit line: LOW stays LOW, NORMAL stays NORMAL.
    const between = [obs(1, 2_000), obs(3, 2_000), obs(5, 2_000)];
    expect(decideRegime({ previous: "LOW", pool: "POOL", nowMs: now, observations: between }).regime).toBe("LOW");
    expect(decideRegime({ previous: "NORMAL", pool: "POOL", nowMs: now, observations: between }).regime).toBe("NORMAL");
    expect(decideRegime({ previous: "LOW", pool: "POOL", nowMs: now, observations: [obs(1, 1_400), obs(3, 1_200), obs(5, 1_500)] })).toMatchObject({ regime: "NORMAL", changed: true });
  });

  it("waits when measurements are missing, stale or contradictory", () => {
    expect(decideRegime({ previous: null, pool: null, nowMs: now, observations: [] }).wait).toBe("NO_POOL");
    expect(decideRegime({ previous: null, pool: "POOL", nowMs: now, observations: [] }).wait).toBe("TOO_FEW_OBSERVATIONS");
    expect(decideRegime({ previous: null, pool: "POOL", nowMs: now, observations: [obs(1, 3_000)] }).wait).toBe("TOO_FEW_OBSERVATIONS");
    expect(decideRegime({ previous: "NORMAL", pool: "POOL", nowMs: now, observations: [obs(45, 3_000), obs(50, 3_000), obs(55, 3_000)] }).wait).toBe("STALE");
    expect(decideRegime({ previous: "NORMAL", pool: "POOL", nowMs: now, observations: [obs(1, 3_000, "a"), obs(1, 500, "b"), obs(3, 3_000), obs(5, 3_000)] }).wait).toBe("CONTRADICTORY");
    expect(decideRegime({ previous: null, pool: "POOL", nowMs: now, observations: [obs(1, 3_000), obs(3, 500), obs(5, 3_000)] }).wait).toBe("CONTRADICTORY");
  });

  it("ignores measurements of another pool, another order size, or without a value", () => {
    const d = decideRegime({ previous: null, pool: "POOL", nowMs: now, observations: [obs(1, 3_000, "a", "OTHER"), { ...obs(2, 3_000), order: 1n }, obs(3, null)] });
    expect(d.wait).toBe("TOO_FEW_OBSERVATIONS");
  });

  it("keeps the previous level when there are too few fresh measurements", () => {
    expect(decideRegime({ previous: "LOW", pool: "POOL", nowMs: now, observations: [obs(1, 500)] })).toMatchObject({ regime: "LOW", changed: false });
  });
});

describe("the pool model", () => {
  const pool: PoolReserves = { quote: 1_000n * SOL, base: 1_000_000_000n * 1_000_000n, feeBps: 25, lpSupply: 1_000_000n };

  it("prices later orders against the pool earlier orders left behind", () => {
    const once = projectBuy(pool, 20n * SOL);
    const split = projectSequence(pool, [10n * SOL, 10n * SOL]);
    // Without the pool recovering in between, splitting buys nothing cheaper (it differs only by rounding).
    expect(split.out <= once.out).toBe(true);
    expect(once.out - split.out < 10n).toBe(true);
    expect(split.fills[1]!.out < split.fills[0]!.out).toBe(true);
  });

  it("computes integer square roots exactly", () => {
    for (const n of [0n, 1n, 2n, 15n, 16n, 17n, 10n ** 18n, 10n ** 40n + 12_345n, (2n ** 64n - 1n) ** 2n]) {
      const r = isqrt(n);
      expect(r * r <= n && (r + 1n) * (r + 1n) > n).toBe(true);
    }
  });

  it("sizes the exchange so that the deposit leaves almost nothing over", () => {
    for (const feeBps of [0, 25, 100]) {
      const p = { ...pool, feeBps };
      const budget = 52n * SOL;
      const plan = planLpDeposit({ pool: p, budgetQuote: budget, slippageBps: 100 });
      expect(plan.swapQuote + plan.keepQuote).toBe(budget);
      expect(plan.lpOut > 0n).toBe(true);
      // What cannot enter is dust: far below a thousandth of the budget on either side.
      expect(plan.expectedQuoteLeft * 1_000n < budget).toBe(true);
      expect(plan.expectedBaseLeft * 1_000n < plan.expectedBase).toBe(true);
      expect(zapSwapAmount(p, budget)).toBe(plan.swapQuote);
    }
  });

  it("uses tokens already in hand before exchanging more", () => {
    const first = planLpDeposit({ pool, budgetQuote: 52n * SOL, slippageBps: 100 });
    const held = planLpDeposit({ pool, budgetQuote: 52n * SOL - first.swapQuote, heldBase: first.expectedBase, slippageBps: 100 });
    expect(held.swapQuote < first.swapQuote / 20n).toBe(true);
  });

  it("splits the simplified, fee-free example 52 into 26 kept and 26 exchanged", () => {
    expect(flatHalves(52n * SOL)).toEqual({ keepQuote: 26n * SOL, swapQuote: 26n * SOL });
    expect(flatHalves(5n)).toEqual({ keepQuote: 3n, swapQuote: 2n });
  });

  it("never mints LP for less than it is worth", () => {
    const d = projectDeposit(pool, 1_234_567n, 987_654n);
    expect(d.baseIn * pool.lpSupply >= d.lpOut * pool.base).toBe(true);
    expect(d.quoteIn * pool.lpSupply >= d.lpOut * pool.quote).toBe(true);
    expect(d.baseLeft >= 0n && d.quoteLeft >= 0n).toBe(true);
  });
});

describe("a pool is identified by its accounts, not its ticker", () => {
  const good: PoolIdentity = { address: "P", program: "AMM", baseMint: "MINT_A", quoteMint: "WSOL", baseDecimals: 6, quoteDecimals: 9, baseTokenProgram: "TOKEN", quoteTokenProgram: "TOKEN", baseVaultOwner: "P", quoteVaultOwner: "P", lpMint: "LP" };
  const expected = { mint: "MINT_A", decimals: 6, quoteMint: "WSOL", quoteDecimals: 9, allowedPrograms: ["AMM"], allowedTokenPrograms: ["TOKEN"] };
  it("accepts the token's own pool", () => expect(verifyPool(good, expected).ok).toBe(true));
  it("refuses a pool of another mint with the same ticker, another program, pair, decimals, token program or owner", () => {
    expect(verifyPool({ ...good, baseMint: "MINT_B" }, expected).problems).toContain("WRONG_BASE_MINT");
    expect(verifyPool({ ...good, program: "OTHER" }, expected).problems).toContain("WRONG_PROGRAM");
    expect(verifyPool({ ...good, quoteMint: "USDC" }, expected).problems).toContain("WRONG_QUOTE_MINT");
    expect(verifyPool({ ...good, baseDecimals: 9 }, expected).problems).toContain("WRONG_DECIMALS");
    expect(verifyPool({ ...good, baseTokenProgram: "ODD" }, expected).problems).toContain("UNSUPPORTED_TOKEN_PROGRAM");
    expect(verifyPool({ ...good, quoteVaultOwner: "SOMEONE" }, expected).problems).toContain("WRONG_VAULT_OWNER");
  });
});

describe("what a lock proves", () => {
  const base = { lpAmount: 100n, finalized: true, withdrawAuthority: null, recoveryAuthority: null, unlocksAtMs: null, lpMintAuthorityIsPool: true };
  it("counts a burn of pool-issued LP tokens as permanent", () => expect(classifyLock({ ...base, method: "LP_BURN" })).toMatchObject({ status: "PERMANENT", permanentLp: 100n }));
  it("counts nothing before the lock is final, or with no lock at all", () => {
    expect(classifyLock(null)).toMatchObject({ status: "LOCK_PENDING", permanentLp: 0n });
    expect(classifyLock({ ...base, method: "LP_BURN", finalized: false })).toMatchObject({ status: "LOCK_PENDING", permanentLp: 0n });
  });
  it("marks a time lock with its end date and does not count it", () => {
    const v = classifyLock({ ...base, method: "LOCK_PROGRAM_TIMED", unlocksAtMs: Date.UTC(2027, 5, 1) });
    expect(v).toMatchObject({ status: "TIMED", permanentLp: 0n, label: "Locked until 2027-06-01" });
  });
  it("is unverified when any authority could withdraw or recover, or the method is unknown", () => {
    expect(classifyLock({ ...base, method: "LOCK_PROGRAM_PERMANENT", withdrawAuthority: "X" }).status).toBe("LOCK_UNVERIFIED");
    expect(classifyLock({ ...base, method: "LOCK_PROGRAM_PERMANENT", recoveryAuthority: "X" }).status).toBe("LOCK_UNVERIFIED");
    expect(classifyLock({ ...base, method: "UNKNOWN" }).status).toBe("LOCK_UNVERIFIED");
    expect(classifyLock({ ...base, method: "LP_BURN", lpMintAuthorityIsPool: false }).status).toBe("LOCK_UNVERIFIED");
  });
});

describe("seal or fracture", () => {
  it("seals the first purchase and any purchase at or above the line", () => {
    expect(burnDecision({ spent: 10n, bought: 100n, lockedBefore: 0n, line: null })).toEqual({ decision: "SEAL", burn: 100n, lockedAfter: 0n });
    expect(burnDecision({ spent: 10n, bought: 100n, lockedBefore: 40n, line: { spent: 10n, tokens: 100n } })).toEqual({ decision: "SEAL", burn: 140n, lockedAfter: 0n });
  });
  it("fractures below the line: half burned, rounded down, the rest stays locked", () => {
    expect(burnDecision({ spent: 10n, bought: 101n, lockedBefore: 40n, line: { spent: 10n, tokens: 100n } })).toEqual({ decision: "FRACTURE", burn: 50n, lockedAfter: 91n });
  });
});

describe("buybacks: buy at once, split, or wait", () => {
  const policy = { ...BUYBACK_DEFAULTS, fixedCostPerOrder: 0n, accountCost: 0n };
  const quoter = (depth: bigint, nowMs = 0, extra: Partial<BuyQuote> = {}) => (size: bigint): BuyQuote => {
    const pool: PoolReserves = { quote: depth, base: depth * 1_000n, feeBps: 0, lpSupply: 1n };
    const fill = projectBuy(pool, size);
    return { pool: "P", input: size, expectedOut: fill.out, impactPpm: fill.impactPpm, tradeFee: fill.tradeFee, mid: { quote: pool.quote, base: pool.base }, fetchedAtMs: nowMs, simulationOk: true, ...extra };
  };

  it("walks the worked example: five buys of 4 SOL go through and two measurements wait", () => {
    const r = walkMeasurements({ budget: 20n * SOL, order: 4n * SOL, maxImpactPpm: 3_500, measurementsPpm: [2_900, 4_200, 2_700, 3_300, 4_600, 3_100, 2_800] });
    expect(r.steps.map((s) => s.decision)).toEqual(["BUY", "WAIT", "BUY", "BUY", "WAIT", "BUY", "BUY"]);
    expect(r).toMatchObject({ bought: 5, waited: 2, spent: 20n * SOL, unused: 0n });
  });

  it("does not force other budgets into five parts", () => {
    const r = walkMeasurements({ budget: 9n * SOL, order: 4n * SOL, maxImpactPpm: 3_500, measurementsPpm: [100, 100, 100, 100] });
    expect(r).toMatchObject({ bought: 2, unused: 1n * SOL });
  });

  it("buys the whole budget at once when that is inside every limit", () => {
    const plan = planBuyback({ budget: 40n * SOL, policy, nowMs: 0, quoteFor: quoter(13_000n * SOL) });
    expect(plan).toMatchObject({ strategy: "SINGLE", orders: [40n * SOL], unplanned: 0n });
  });

  it("splits into the fewest equal orders that are each inside the limit", () => {
    const plan = planBuyback({ budget: 20n * SOL, policy, nowMs: 0, quoteFor: quoter(1_375n * SOL) });
    expect(plan.strategy).toBe("SPLIT");
    expect(plan.orders).toEqual([4n * SOL, 4n * SOL, 4n * SOL, 4n * SOL, 4n * SOL]);
    expect(plan.candidates.slice(0, 4).every((c) => c.rejectedBy === "IMPACT_TOO_HIGH")).toBe(true);
  });

  it("waits when even the smallest allowed order moves the price too far", () => {
    const plan = planBuyback({ budget: 20n * SOL, policy, nowMs: 0, quoteFor: quoter(300n * SOL) });
    expect(plan).toMatchObject({ strategy: "WAIT", wait: "IMPACT_TOO_HIGH", orders: [], unplanned: 20n * SOL });
  });

  it("waits on stale data, failed simulation, unknown impact, no pool and no budget", () => {
    expect(planBuyback({ budget: 20n * SOL, policy, nowMs: 60_000, quoteFor: quoter(13_000n * SOL, 0) }).wait).toBe("STALE_QUOTE");
    expect(planBuyback({ budget: 20n * SOL, policy, nowMs: 0, quoteFor: quoter(13_000n * SOL, 0, { simulationOk: false }) }).wait).toBe("SIMULATION_FAILED");
    expect(planBuyback({ budget: 20n * SOL, policy, nowMs: 0, quoteFor: quoter(13_000n * SOL, 0, { impactPpm: null }) }).wait).toBe("IMPACT_UNKNOWN");
    expect(planBuyback({ budget: 20n * SOL, policy, nowMs: 0, quoteFor: null }).wait).toBe("NO_POOL");
    expect(planBuyback({ budget: 0n, policy, nowMs: 0, quoteFor: quoter(1n) }).wait).toBe("NO_BUDGET");
  });

  it("does not place small orders whose fixed costs dominate", () => {
    const costly = { ...BUYBACK_DEFAULTS, fixedCostPerOrder: 1_000_000n, minOrder: 1_000_000n };
    // 0.1 SOL order with a 0.001 SOL fixed cost is 1%: above the 0.2% ceiling.
    expect(planBuyback({ budget: SOL / 10n, policy: costly, nowMs: 0, quoteFor: quoter(13_000n * SOL) }).wait).toBe("FIXED_COSTS_DOMINATE");
    expect(planBuyback({ budget: 10_000n, policy: BUYBACK_DEFAULTS, nowMs: 0, quoteFor: quoter(13_000n * SOL) }).wait).toBe("ORDER_TOO_SMALL");
  });

  it("respects the per-cycle and per-window spending caps", () => {
    const capped = { ...policy, maxSpendPerCycle: 10n * SOL, maxSpendPerWindow: 25n * SOL };
    expect(planBuyback({ budget: 40n * SOL, policy: capped, nowMs: 0, quoteFor: quoter(13_000n * SOL) })).toMatchObject({ strategy: "SINGLE", orders: [10n * SOL], unplanned: 30n * SOL });
    expect(planBuyback({ budget: 40n * SOL, policy: capped, spentInWindow: 20n * SOL, nowMs: 0, quoteFor: quoter(13_000n * SOL) }).orders).toEqual([5n * SOL]);
    expect(planBuyback({ budget: 40n * SOL, policy: capped, spentInWindow: 25n * SOL, nowMs: 0, quoteFor: quoter(13_000n * SOL) }).wait).toBe("SPEND_CAP_REACHED");
  });

  it("re-checks every order right before it is signed", () => {
    const q = quoter(1_375n * SOL, 1_000)(4n * SOL);
    const ok = { order: 4n * SOL, quote: q, policy, nowMs: 2_000, reference: q.mid, available: 5n * SOL, lastOrderAtMs: null };
    const good = checkOrder(ok);
    expect(good.ok).toBe(true);
    expect(good.minOut).toBe((q.expectedOut * 9_900n) / 10_000n);
    expect(checkOrder({ ...ok, nowMs: 60_000 }).wait).toBe("STALE_QUOTE");
    expect(checkOrder({ ...ok, available: 3n * SOL }).wait).toBe("INSUFFICIENT_BALANCE");
    expect(checkOrder({ ...ok, lastOrderAtMs: 1_500 }).wait).toBe("SPACING");
    expect(checkOrder({ ...ok, quote: { ...q, impactPpm: 4_200 } }).wait).toBe("IMPACT_TOO_HIGH");
    expect(checkOrder({ ...ok, quote: { ...q, simulationOk: false } }).wait).toBe("SIMULATION_FAILED");
    expect(checkOrder({ ...ok, quote: null }).wait).toBe("NO_POOL");
    expect(checkOrder({ ...ok, paused: true }).wait).toBe("PAUSED");
    // The pool is still 1% above the cycle's reference price from an earlier order: wait for it to come back.
    expect(checkOrder({ ...ok, reference: { quote: q.mid.quote * 100n, base: q.mid.base * 101n } }).wait).toBe("PRICE_ABOVE_REFERENCE");
    // A quote for another size than the order is not a quote for this order.
    expect(checkOrder({ ...ok, order: 3n * SOL }).wait).toBe("STALE_QUOTE");
  });
});
