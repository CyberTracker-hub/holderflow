import { describe, expect, it } from "vitest";
import { projectBuy, projectSell, type PoolReserves } from "./amm";
import { classifyConnect, type ConnectEvidence } from "./connect";
import { searchExplorer } from "./explorer";
import { simulateFairLaunch } from "./fairLaunch";
import { PRICE_SCALE, depthLadder, executionAnalytics, healthScore, priceE12, simulateMarket, twapE12 } from "./intelligence";
import { projectLedger } from "./ledger";
import { REGIME_DEFAULTS, decideRegime, type ImpactObservation } from "./regime";
import { RewardBook, settlePeriod } from "./rewards";
import { INTERVALS, SCENARIOS, SOL, regimeOfScenario, buildWorld, migrationOf, payFees, measure, replayBuild, runToQuiet, simAddress, simHolders, simTrades, toCandles, addToken, emptyWorld, type MarketSeed } from "./sim";
import { LEVEL2_DEFAULTS, LEVEL2_VERSION, REGIMES, fullAllocation, regimeLabel } from "./split";
import { createReader } from "./views";

const MIN = 60_000;
const obs = (impacts: number[], vols?: Array<number | null>): ImpactObservation[] => impacts.map((impactPpm, i) => ({ atMs: (i + 1) * (MIN + 1_000), pool: "P", order: REGIME_DEFAULTS.referenceOrder, impactPpm, source: "t", ...(vols ? { volatilityPpm: vols[i] } : {}) }));
const decide = (previous: Parameters<typeof decideRegime>[0]["previous"], impacts: number[], vols?: Array<number | null>) => decideRegime({ previous, pool: "P", observations: obs(impacts, vols), nowMs: impacts.length * (MIN + 1_000) + 1 });

describe("the four market conditions", () => {
  it("divide 100 SOL as the table says, and every row adds up to 80 + 20", () => {
    const expected = { LOW: [20, 52, 8], NORMAL: [40, 32, 8], HIGH: [56, 16, 8], EXTREME_VOLATILITY: [12, 12, 56] } as const;
    for (const regime of REGIMES) {
      const a = fullAllocation(100n * SOL, regime);
      expect([a.buyback, a.liquidity, a.reservoir].map((v) => Number(v / SOL)), regimeLabel(regime)).toEqual([...expected[regime]]);
      expect(a.own).toBe(80n * SOL);
      expect(a.bigDam).toBe(20n * SOL);
      expect(a.buyback + a.liquidity + a.reservoir + a.bigDam).toBe(100n * SOL);
      const shares = LEVEL2_DEFAULTS[regime];
      expect(shares.buybackBps + shares.liquidityBps + shares.reservoirBps).toBe(10_000);
    }
  });

  it("keep every unit when the amount does not divide evenly", () => {
    for (const regime of REGIMES) {
      for (const amount of [1n, 7n, 999_999_937n, 100n * SOL + 3n]) {
        const a = fullAllocation(amount, regime);
        expect(a.own + a.bigDam).toBe(amount);
        expect(a.buyback + a.liquidity + a.reservoir).toBe(a.own);
      }
    }
  });

  it("enter high liquidity at one line and leave it at a higher one", () => {
    expect(decide("NORMAL", [90, 80, 100]).regime).toBe("HIGH");
    // One reading above the entry line is not enough to enter.
    expect(decide("NORMAL", [90, 80, 101]).regime).toBe("NORMAL");
    // Between the two lines a dam that is HIGH stays HIGH.
    expect(decide("HIGH", [150, 160, 190])).toMatchObject({ regime: "HIGH", changed: false });
    expect(decide("HIGH", [200, 260, 300])).toMatchObject({ regime: "NORMAL", changed: true });
    expect(decide("HIGH", [2_600, 2_700, 3_000]).regime).toBe("LOW");
    expect(decide("LOW", [60, 70, 50]).regime).toBe("HIGH");
    expect(decide(null, [60, 70, 50])).toMatchObject({ regime: "HIGH", changed: true });
    expect(decide(null, [300, 320, 290]).regime).toBe("NORMAL");
  });

  it("let valid extreme volatility override the liquidity level, with its own lines in and out", () => {
    expect(decide("LOW", [2_900, 4_200, 2_700], [60_000, 85_000, 50_000])).toMatchObject({ regime: "EXTREME_VOLATILITY", changed: true });
    expect(decide("HIGH", [60, 70, 50], [60_000, 85_000, 51_000]).regime).toBe("EXTREME_VOLATILITY");
    // One calm reading among three does not enter.
    expect(decide("NORMAL", [300, 300, 300], [60_000, 85_000, 49_999]).regime).toBe("NORMAL");
    // Between the two lines it stays extreme; below the lower one the liquidity level is read afresh.
    expect(decide("EXTREME_VOLATILITY", [300, 300, 300], [40_000, 31_000, 35_000])).toMatchObject({ regime: "EXTREME_VOLATILITY", changed: false });
    expect(decide("EXTREME_VOLATILITY", [300, 300, 300], [30_000, 20_000, 10_000])).toMatchObject({ regime: "NORMAL", changed: true });
    expect(decide("EXTREME_VOLATILITY", [2_900, 4_200, 2_700], [30_000, 20_000, 10_000]).regime).toBe("LOW");
    expect(decide("EXTREME_VOLATILITY", [60, 70, 50], [30_000, 20_000, 10_000]).regime).toBe("HIGH");
  });

  it("wait when volatility was meant to be measured and was not", () => {
    expect(decide("NORMAL", [300, 300, 300], [8_000, null, 8_000])).toMatchObject({ regime: null, wait: "VOLATILITY_UNKNOWN" });
    expect(decide("EXTREME_VOLATILITY", [300, 300, 300])).toMatchObject({ regime: null, wait: "VOLATILITY_UNKNOWN" });
    // A deployment whose sources never measure volatility decides on liquidity alone.
    expect(decide("NORMAL", [300, 300, 300]).regime).toBe("NORMAL");
    // Missing liquidity measurements still mean waiting, whatever the volatility says.
    expect(decideRegime({ previous: null, pool: "P", observations: obs([300], [90_000]), nowMs: 2 * MIN }).wait).toBe("TOO_FEW_OBSERVATIONS");
  });

  it("refuse lines that would let a regime flip back and forth", () => {
    const bad = (over: object) => () => decideRegime({ previous: null, pool: "P", observations: [], nowMs: 0, params: { ...REGIME_DEFAULTS, ...over } });
    expect(bad({ enterHighPpm: 300, exitHighPpm: 200 })).toThrow();
    expect(bad({ exitHighPpm: 2_000 })).toThrow();
    expect(bad({ exitExtremePpm: 60_000 })).toThrow();
    expect(bad({ enterHighPpm: undefined })).toThrow();
  });
});

describe("replaying 100 SOL through every scenario", () => {
  it("books 80 to the dam and 20 to The Big DAM once, in the table's shares, and identically on every replay", async () => {
    const table: Record<string, [number, number, number]> = { LOW: [20, 52, 8], NORMAL: [40, 32, 8], HIGH: [56, 16, 8], EXTREME: [12, 12, 56], WAITING_FOR_POOL: [40, 32, 8] };
    for (const scenario of SCENARIOS) {
      const first = await replayBuild(scenario);
      const again = await replayBuild(scenario);
      expect(again.fingerprint, scenario).toBe(first.fingerprint);
      expect(again.steps.map((s) => s.event.id)).toEqual(first.steps.map((s) => s.event.id));
      const sol = (v: string) => Number(BigInt(v) / SOL);
      expect([sol(first.allocation.buyback), sol(first.allocation.liquidity), sol(first.allocation.reservoir)], scenario).toEqual(table[scenario]);
      expect(sol(first.allocation.own) + sol(first.allocation.bigDam)).toBe(100);
      expect(sol(first.allocation.bigDam)).toBe(20);
      // One fee event and one cycle: nothing is booked twice inside a replay either.
      expect(first.steps.filter((s) => s.event.kind === "FEES_RECEIVED")).toHaveLength(1);
      const cycles = first.steps.filter((s) => s.event.kind === "CYCLE_OPENED");
      expect(cycles).toHaveLength(1);
      // The cycle itself was opened in the condition the figures above are for, from measurements, not by assertion.
      expect(cycles[0]!.receipt.rows.find((r) => r.label === "Market condition, frozen for the cycle")?.value, scenario).toBe(scenario === "WAITING_FOR_POOL" ? "Normal liquidity" : regimeLabel(regimeOfScenario(scenario)));
      expect(cycles[0]!.receipt.rows.find((r) => r.label === "Buyback budget")?.value, scenario).toBe(first.allocation.buyback);
      expect(sol(first.steps.at(-1)!.after.received)).toBe(80);
    }
  });

  it("buys five times and waits twice at low liquidity, and never counts a purchase twice", async () => {
    const low = await replayBuild("LOW");
    const kinds = low.steps.map((s) => s.event.kind);
    expect(kinds.filter((k) => k === "BUYBACK_FILLED")).toHaveLength(5);
    expect(kinds.filter((k) => k === "BUYBACK_WAITED")).toHaveLength(2);
    expect(new Set(low.steps.map((s) => s.event.id)).size).toBe(low.steps.length);
    expect(BigInt(low.steps.at(-1)!.after.buybackSpent)).toBe(20n * SOL);
  });

  it("records the version of the table a cycle was opened with, and a later table does not rewrite it", async () => {
    const world = emptyWorld(Date.UTC(2027, 0, 4));
    await addToken(world, { label: "big", name: "Main", symbol: "MAIN", createdAtMs: world.chain.nowMs(), isBigDam: true }, "NORMAL");
    const token = await addToken(world, { label: "v", name: "Versioned", symbol: "VER", createdAtMs: world.chain.nowMs() }, "HIGH");
    await measure(world, token.mint);
    await payFees(world, token.mint, 100n * SOL, "a");
    await runToQuiet(world, token.mint);
    const cycle = (await world.store.events(token.mint)).find((e) => e.kind === "CYCLE_OPENED");
    expect(cycle).toMatchObject({ regime: "HIGH", policyVersion: LEVEL2_VERSION, buyback: 56n * SOL, liquidity: 16n * SOL, reservoir: 8n * SOL });
    // The next cycle runs under another table. The first one's budgets stay what they were.
    world.ctx.policy = { ...world.ctx.policy, level2Version: "test-3", level2: { ...LEVEL2_DEFAULTS, HIGH: { buybackBps: 1_000, liquidityBps: 1_000, reservoirBps: 8_000 } } };
    world.chain.advanceTime(10 * MIN);
    await measure(world, token.mint);
    await payFees(world, token.mint, 100n * SOL, "b");
    await runToQuiet(world, token.mint);
    const cycles = (await world.store.events(token.mint)).filter((e) => e.kind === "CYCLE_OPENED");
    expect(cycles).toHaveLength(2);
    expect(cycles[0]).toMatchObject({ policyVersion: LEVEL2_VERSION, buyback: 56n * SOL });
    expect(cycles[1]).toMatchObject({ policyVersion: "test-3", buyback: 8n * SOL, reservoir: 64n * SOL });
  });

  it("opens a cycle in extreme volatility with most of the dam's share in the Reservoir", async () => {
    const world = emptyWorld(Date.UTC(2027, 0, 4));
    await addToken(world, { label: "big", name: "Main", symbol: "MAIN", createdAtMs: world.chain.nowMs(), isBigDam: true }, "NORMAL");
    const token = await addToken(world, { label: "x", name: "Wild", symbol: "WILD", createdAtMs: world.chain.nowMs() }, "EXTREME");
    await measure(world, token.mint);
    await payFees(world, token.mint, 100n * SOL, "a");
    await runToQuiet(world, token.mint);
    const ledger = projectLedger(token.mint, await world.store.events(token.mint));
    expect(ledger.regime).toBe("EXTREME_VOLATILITY");
    expect(ledger.reservoir).toBe(56n * SOL);
    // The Big DAM's 20 SOL is on its own books and nowhere else.
    expect(projectLedger(world.bigMint, await world.store.events(world.bigMint)).received).toBe(20n * SOL);
  });
});

describe("intelligence", () => {
  const pool = (quoteSol: bigint, feeBps = 0): PoolReserves => ({ quote: quoteSol * SOL, base: quoteSol * 1_000_000n * 1_000_000n, feeBps, lpSupply: 1n });

  it("prices several order sizes without executing any of them", () => {
    const ladder = depthLadder(pool(1_000n), [SOL, 4n * SOL, 16n * SOL]);
    expect(ladder.map((p) => p.impactPpm)).toEqual([1_000, 3_985, 15_749]);
    expect(depthLadder(null, [SOL])).toEqual([{ order: SOL, impactPpm: null, expectedOut: null, tradeFee: null }]);
  });

  it("scores liquidity from depth, impact and stability, and shows each part", () => {
    const deep = healthScore({ pool: { address: "P", reserves: pool(13_000n) }, observations: obs([300, 320, 290]), nowMs: 4 * MIN });
    expect(deep.status).toBe("OK");
    expect(deep.parts.map((p) => [p.name, p.max])).toEqual([["Depth", 40], ["Price impact", 40], ["Stability", 20]]);
    expect(deep.score).toBe(Math.round(deep.parts.reduce((s, p) => s + p.points, 0)));
    const shallow = healthScore({ pool: { address: "P", reserves: pool(1_375n) }, observations: obs([2_900, 4_200, 2_700]), nowMs: 4 * MIN });
    expect(shallow.score!).toBeLessThan(deep.score!);
    expect(deep.score!).toBeLessThanOrEqual(100);
    expect(shallow.score!).toBeGreaterThanOrEqual(0);
  });

  it("says insufficient data instead of scoring a guess", () => {
    expect(healthScore({ pool: null, observations: [], nowMs: 0 })).toMatchObject({ status: "INSUFFICIENT_DATA", score: null });
    expect(healthScore({ pool: { address: "P", reserves: pool(13_000n) }, observations: obs([300, 320]), nowMs: 3 * MIN })).toMatchObject({ status: "INSUFFICIENT_DATA", score: null, measurements: 2 });
    // Measurements from another pool, of another order size, failed or too old do not count.
    const stale = healthScore({ pool: { address: "P", reserves: pool(13_000n) }, observations: obs([300, 320, 290]), nowMs: 2 * 3_600_000 });
    expect(stale.status).toBe("INSUFFICIENT_DATA");
    expect(healthScore({ pool: { address: "Q", reserves: pool(13_000n) }, observations: obs([300, 320, 290]), nowMs: 4 * MIN }).status).toBe("INSUFFICIENT_DATA");
  });

  it("weights a price by how long it stood", () => {
    const points = [{ atMs: 0, priceE12: 100n }, { atMs: 60, priceE12: 200n }, { atMs: 90, priceE12: 400n }];
    // 60 at 100, 30 at 200, 10 at 400.
    expect(twapE12(points, 0, 100)).toBe((60n * 100n + 30n * 200n + 10n * 400n) / 100n);
    expect(twapE12(points, 10, 60)).toBe(100n);
    expect(twapE12([], 0, 100)).toBeNull();
    expect(twapE12([{ atMs: 500, priceE12: 1n }], 0, 100)).toBeNull();
  });

  it("sets what was paid against a price fixed beforehand and the TWAP, and says when it was worse", () => {
    const reference = priceE12(SOL, 1_000_000n * 1_000_000n);
    const fills = [{ atMs: 1_000, spent: 4n * SOL, tokens: 3_980_000n * 1_000_000n, networkFee: 5_000n, rent: 0n }, { atMs: 61_000, spent: 4n * SOL, tokens: 3_990_000n * 1_000_000n, networkFee: 5_000n, rent: 0n }];
    const a = executionAnalytics({ budget: 20n * SOL, fills, referenceE12: reference, prices: [{ atMs: 0, priceE12: reference }], startedMs: 0 });
    expect(a).toMatchObject({ orders: 2, spent: 8n * SOL, otherCosts: 10_000n, executedBps: 4_000, durationMs: 61_000, worseThanReference: true });
    expect(a.costPerTokenE12).toBe(((8n * SOL + 10_000n) * PRICE_SCALE) / (7_970_000n * 1_000_000n));
    expect(a.vsReferenceBps).toBeGreaterThan(0);
    expect(a.vsTwapBps).toBe(a.vsReferenceBps);
    // A purchase below the reference is reported as that, too.
    const better = executionAnalytics({ budget: 4n * SOL, fills: [{ atMs: 1, spent: 4n * SOL, tokens: 4_100_000n * 1_000_000n, networkFee: 0n, rent: 0n }], referenceE12: reference, prices: [], startedMs: 0 });
    expect(better.worseThanReference).toBe(false);
    expect(better.vsTwapBps).toBeNull();
    expect(executionAnalytics({ budget: 4n * SOL, fills: [], referenceE12: reference, prices: [], startedMs: 0 })).toMatchObject({ orders: 0, costPerTokenE12: null, vsReferenceBps: null, worseThanReference: null, executedBps: 0 });
  });

  it("simulates from volume to fees to both levels, and the figures always reconcile", () => {
    const base = { volume: 10_000n * SOL, creatorFeeBps: 100, poolQuote: 13_000n * SOL, volatilityPpm: 8_000, tradeFeeBps: 25, networkFee: 5_000n, price: { quote: SOL, base: 1_000_000n * 1_000_000n }, maxImpactPpm: 3_500, maxParts: 5 };
    const normal = simulateMarket(base);
    expect(normal).toMatchObject({ creatorFees: 100n * SOL, own: 80n * SOL, bigDam: 20n * SOL, regime: "NORMAL", buyback: 40n * SOL, liquidity: 32n * SOL, reservoir: 8n * SOL, liquidityStatus: "READY", reconciles: true });
    expect(normal.plan.decision).toBe("SINGLE");
    const low = simulateMarket({ ...base, poolQuote: 1_375n * SOL });
    expect(low).toMatchObject({ regime: "LOW", buyback: 20n * SOL, liquidity: 52n * SOL });
    // 20 SOL in one order moves a 1,375 SOL pool 1.4%: over the limit. Five orders of 4 SOL are not.
    expect(low.plan).toMatchObject({ decision: "SPLIT", orders: [4n * SOL, 4n * SOL, 4n * SOL, 4n * SOL, 4n * SOL], networkFees: 25_000n });
    expect(simulateMarket({ ...base, poolQuote: 66_000n * SOL }).regime).toBe("HIGH");
    expect(simulateMarket({ ...base, volatilityPpm: 85_000 })).toMatchObject({ regime: "EXTREME_VOLATILITY", buyback: 12n * SOL, liquidity: 12n * SOL, reservoir: 56n * SOL });
    // No pool: the split still happens, liquidity waits, nothing is bought.
    expect(simulateMarket({ ...base, poolQuote: null })).toMatchObject({ regime: "NORMAL", liquidityStatus: "WAITING_FOR_POOL", plan: { decision: "WAIT", tokens: 0n, unused: 40n * SOL }, reconciles: true });
    // A pool too shallow for even the smallest allowed part: waiting is the answer.
    expect(simulateMarket({ ...base, poolQuote: 200n * SOL, maxParts: 3 }).plan.decision).toBe("WAIT");
    // A failed volatility measurement makes the simulated engine wait as the real one does.
    expect(simulateMarket({ ...base, volatilityPpm: null })).toMatchObject({ regime: null, buyback: 0n, reconciles: true });
    expect(() => simulateMarket({ ...base, creatorFeeBps: 20_000 })).toThrow();
    for (const volume of [1n, 12_345_678_901n, 3n * SOL + 7n]) expect(simulateMarket({ ...base, volume }).reconciles).toBe(true);
  });

  it("prices a sell as the mirror of a buy", () => {
    const p = pool(1_000n, 25);
    const buy = projectBuy(p, 4n * SOL);
    const sell = projectSell(buy.after, buy.out);
    // Selling what was just bought returns less than was paid: two fees and nothing else.
    expect(sell.out).toBeLessThan(4n * SOL);
    expect(4n * SOL - sell.out).toBeLessThan((4n * SOL * 60n) / 10_000n);
    expect(sell.after.base).toBe(p.base);
    expect(() => projectSell(p, 0n)).toThrow();
  });
});

describe("rewards", () => {
  const period = { id: "2027-W01", source: "Simulated reward pot (test)", pot: 10n * SOL, startMs: 0, endMs: 7 * 86_400_000, snapshotAtMs: 7 * 86_400_000 };

  it("pays 3 and 7 SOL from a separate 10 SOL pot to holders of 30% and 70%, and leaves both vaults as they were", async () => {
    const world = await buildWorld(Date.UTC(2027, 0, 4));
    const mint = (await world.store.listConfigs()).find((c) => c.symbol === "TMBR")!.mint;
    const before = [projectLedger(mint, await world.store.events(mint)), projectLedger(world.bigMint, await world.store.events(world.bigMint))].map((l) => [l.received, l.reservoir, l.unallocated, l.tokens.locked]);
    const book = new RewardBook(mint, true);
    await book.fund(10n * SOL);
    const settled = await book.settle({ ...period, holdings: [{ holder: "A", balance: 300n }, { holder: "B", balance: 700n }, { holder: "POOL", balance: 5_000n }], excluded: [{ address: "POOL", reason: "The pool" }] });
    expect(settled.entitlements.map((e) => [e.holder, e.amount])).toEqual([["B", 7n * SOL], ["A", 3n * SOL]]);
    expect(settled.remainder).toBe(0n);
    const a = await book.claim({ periodId: period.id, holder: "A", recipient: "A", recipientVerified: true, atMs: 1 });
    const b = await book.claim({ periodId: period.id, holder: "B", recipient: "B", recipientVerified: true, atMs: 2 });
    expect(a).toMatchObject({ ok: true, receipt: { amount: 3n * SOL, repeated: false } });
    expect(b).toMatchObject({ ok: true, receipt: { amount: 7n * SOL } });
    expect(book.view()).toMatchObject({ funded: 10n * SOL, paid: 10n * SOL, balance: 0n });
    const after = [projectLedger(mint, await world.store.events(mint)), projectLedger(world.bigMint, await world.store.events(world.bigMint))].map((l) => [l.received, l.reservoir, l.unallocated, l.tokens.locked]);
    expect(after).toEqual(before);
  });

  it("is off until funded, and pays a claim once however many times and however quickly it is asked", async () => {
    const book = new RewardBook("M", true);
    expect(book.view().enabled).toBe(false);
    expect(await book.claim({ periodId: period.id, holder: "A", recipient: "A", recipientVerified: true, atMs: 1 })).toMatchObject({ ok: false, error: "REWARDS_OFF" });
    await expect(book.settle({ ...period, holdings: [], excluded: [] })).rejects.toThrow();
    await book.fund(10n * SOL);
    await book.settle({ ...period, holdings: [{ holder: "A", balance: 3n }, { holder: "B", balance: 7n }], excluded: [] });
    const claims = await Promise.all(Array.from({ length: 8 }, (_, i) => book.claim({ periodId: period.id, holder: "A", recipient: "A", recipientVerified: true, atMs: i })));
    expect(claims.filter((c) => c.ok && !c.receipt.repeated)).toHaveLength(1);
    expect(claims.filter((c) => c.ok && c.receipt.repeated)).toHaveLength(7);
    expect(book.view().paid).toBe(3n * SOL);
    expect(book.account("A")).toEqual({ earned: 3n * SOL, paid: 3n * SOL, available: 0n });
    expect(book.account("B")).toEqual({ earned: 7n * SOL, paid: 0n, available: 7n * SOL });
  });

  it("refuses the wrong receiver, an unverified receiver, an address that held nothing and an unknown period", async () => {
    const book = new RewardBook("M", true);
    await book.fund(10n * SOL);
    await book.settle({ ...period, holdings: [{ holder: "A", balance: 1n }], excluded: [] });
    const claim = (over: object) => book.claim({ periodId: period.id, holder: "A", recipient: "A", recipientVerified: true, atMs: 1, ...over });
    expect(await claim({ recipient: "Z" })).toMatchObject({ ok: false, error: "WRONG_RECIPIENT" });
    expect(await claim({ recipientVerified: false })).toMatchObject({ ok: false, error: "UNVERIFIED_RECIPIENT" });
    expect(await claim({ holder: "C", recipient: "C" })).toMatchObject({ ok: false, error: "NOT_ELIGIBLE" });
    expect(await claim({ periodId: "nope" })).toMatchObject({ ok: false, error: "UNKNOWN_PERIOD" });
    expect(book.view().paid).toBe(0n);
  });

  it("never promises or pays more than the pot holds, and keeps what rounding leaves", async () => {
    const book = new RewardBook("M", true);
    await book.fund(10n);
    await expect(book.settle({ ...period, pot: 11n, holdings: [{ holder: "A", balance: 1n }], excluded: [] })).rejects.toThrow("not funded");
    const settled = await book.settle({ ...period, pot: 10n, holdings: [{ holder: "A", balance: 1n }, { holder: "B", balance: 1n }, { holder: "C", balance: 1n }], excluded: [] });
    expect(settled.entitlements.map((e) => e.amount)).toEqual([3n, 3n, 3n]);
    expect(settled.remainder).toBe(1n);
    await expect(book.settle({ ...period, id: "next", pot: 1n, holdings: [{ holder: "A", balance: 1n }], excluded: [] })).rejects.toThrow("not funded");
    for (const holder of ["A", "B", "C"]) await book.claim({ periodId: period.id, holder, recipient: holder, recipientVerified: true, atMs: 1 });
    expect(book.view()).toMatchObject({ paid: 9n, balance: 1n });
    // Settling the same period again changes nothing.
    expect((await book.settle({ ...period, pot: 10n, holdings: [{ holder: "Z", balance: 9n }], excluded: [] })).entitlements).toHaveLength(3);
    expect(settlePeriod({ ...period, mint: "M", simulated: true, pot: 5n, holdings: [], excluded: [] })).toMatchObject({ eligibleTotal: 0n, remainder: 5n });
  });
});

describe("connect", () => {
  const VAULT = "Vault1", BIG = "Big1", TOKEN = "TokenProg";
  const base: ConnectEvidence = { mint: "M", network: "simulation", simulated: true, name: "X", symbol: "X", tokenProgram: TOKEN, supportedTokenPrograms: [TOKEN], transferExtensions: [], pool: { address: "P", program: "amm", verified: true }, feeSource: "PUMP_CREATOR_FEES", shareholders: [{ address: "Creator", shareBps: 10_000 }], feeConfigFinal: false, feeAuthority: "CreatorAuthority1", mintAuthority: null, freezeAuthority: null, ownVault: VAULT, bigDamVault: BIG, knownHere: false };

  it("calls a token eligible only when its split can still be written, and says what proof that needs", () => {
    const r = classifyConnect(base);
    expect(r).toMatchObject({ status: "ELIGIBLE", label: "Eligible" });
    expect(r.proofNeeded).toContain("Connecting a wallet is not proof");
    expect(r.consequences.join(" ")).toContain("No new mint is created");
    expect(classifyConnect({ ...base, shareholders: [{ address: VAULT, shareBps: 8_000 }, { address: BIG, shareBps: 2_000 }], feeConfigFinal: true })).toMatchObject({ status: "ELIGIBLE", proofNeeded: null });
  });

  it("keeps a locked, incompatible split and offers reading only", () => {
    const r = classifyConnect({ ...base, shareholders: [{ address: VAULT, shareBps: 7_000 }, { address: BIG, shareBps: 3_000 }], feeConfigFinal: true });
    expect(r).toMatchObject({ status: "READ_ONLY", label: "Read only", proofNeeded: null });
    expect(r.split?.status).toBe("LEGACY_SPLIT");
    expect(r.features.find((f) => f.name === "80/20 fee split")).toMatchObject({ available: false });
    expect(r.features.find((f) => f.name === "Public dam page")).toMatchObject({ available: true });
  });

  it("never reads what it could not read as permission", () => {
    expect(classifyConnect({ ...base, shareholders: null })).toMatchObject({ status: "READ_ONLY" });
    expect(classifyConnect({ ...base, feeConfigFinal: null })).toMatchObject({ status: "READ_ONLY" });
    expect(classifyConnect({ ...base, feeAuthority: null })).toMatchObject({ status: "READ_ONLY" });
    expect(classifyConnect({ ...base, feeSource: null })).toMatchObject({ status: "READ_ONLY" });
    expect(classifyConnect({ ...base, tokenProgram: null })).toMatchObject({ status: "UNSUPPORTED" });
    expect(classifyConnect({ ...base, transferExtensions: null })).toMatchObject({ status: "UNSUPPORTED" });
    expect(classifyConnect({ ...base, network: null })).toMatchObject({ status: "UNSUPPORTED" });
  });

  it("does not support a token program or a transfer rule the engine does not handle", () => {
    expect(classifyConnect({ ...base, tokenProgram: "Other" })).toMatchObject({ status: "UNSUPPORTED" });
    const fee = classifyConnect({ ...base, transferExtensions: ["transfer fee"] });
    expect(fee.status).toBe("UNSUPPORTED");
    expect(fee.features.every((f) => !f.available)).toBe(true);
  });
});

describe("explorer", () => {
  it("finds a dam by mint, vault, event reference and cycle, and pages without repeating anything", async () => {
    const world = await buildWorld(Date.UTC(2027, 0, 4));
    const reader = createReader(world.store, { executionEnabled: true });
    const timber = (await reader.list()).find((d) => d.symbol === "TMBR")!;
    const detail = (await reader.detail(timber.mint))!;
    const lines = (await reader.activity(timber.mint))!;

    const byMint = await searchExplorer(reader, { query: timber.mint, limit: 100 });
    expect(byMint.match).toEqual({ type: "MINT", mint: timber.mint });
    expect(byMint.items.map((i) => i.id).sort()).toEqual(lines.map((l) => l.id).sort());
    expect((await searchExplorer(reader, { query: detail.vault! })).match).toEqual({ type: "VAULT", mint: timber.mint, vault: detail.vault });

    const section = lines.find((l) => l.tone === "PERMANENT_SECTION")!;
    expect(section.simRef).toBeTruthy();
    expect(section.signature).toBeNull();
    const byRef = await searchExplorer(reader, { query: section.simRef! });
    expect(byRef.match).toEqual({ type: "TRANSACTION", mint: timber.mint, receiptId: section.id });
    expect(byRef.items.map((i) => i.id)).toEqual([section.id]);
    // The same id opens the same receipt.
    expect((await reader.receipt(timber.mint, section.id))?.id).toBe(section.id);

    const cycle = await searchExplorer(reader, { query: `cycle:${timber.mint}:1`, limit: 100 });
    expect(cycle.match).toEqual({ type: "CYCLE", mint: timber.mint, cycle: 1 });
    expect(cycle.items.some((i) => i.cycle === 1)).toBe(true);
    expect(cycle.items.every((i) => i.cycle === null || i.cycle === 1)).toBe(true);
    expect((await searchExplorer(reader, { query: `cycle:${timber.mint}:999` })).match).toMatchObject({ type: "NONE" });
    expect(await searchExplorer(reader, { query: "nothing-like-this" })).toMatchObject({ match: { type: "NONE" }, items: [], total: 0 });

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 200; page++) {
      const result = await searchExplorer(reader, { limit: 7, cursor });
      seen.push(...result.items.map((i) => `${i.mint}:${i.id}`));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    const all = await searchExplorer(reader, { limit: 100 });
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(all.total);
    const sections = await searchExplorer(reader, { kinds: ["PERMANENT_SECTION"], limit: 100 });
    expect(sections.items.length).toBeGreaterThan(0);
    expect(sections.items.every((i) => i.tone === "PERMANENT_SECTION")).toBe(true);
  });
});

describe("the simulated market tape", () => {
  const now = Date.UTC(2027, 0, 4, 12);
  const seed: MarketSeed = { mint: simAddress("mint:tape"), createdAtMs: now - 3 * 86_400_000, venue: "POOL", price: { quote: SOL, base: 1_000_000n * 1_000_000n }, volatilityPpm: 8_000 };

  it("gives the same trades for the same minutes, with ids that never repeat across windows", () => {
    const day = simTrades(seed, now - 86_400_000, now, now);
    expect(simTrades(seed, now - 86_400_000, now, now)).toEqual(day);
    const halves = [...simTrades(seed, now - 86_400_000, now - 43_200_000, now), ...simTrades(seed, now - 43_200_000, now, now)];
    expect(halves.map((t) => t.id)).toEqual(day.map((t) => t.id));
    expect(new Set(day.map((t) => t.id)).size).toBe(day.length);
    expect(day.length).toBeGreaterThan(500);
    expect(day.every((t) => t.atMs >= now - 86_400_000 && t.atMs < now && t.quote > 0n && t.base > 0n)).toBe(true);
    // Nothing from before the token existed, and nothing from the future.
    expect(simTrades(seed, seed.createdAtMs - 86_400_000, seed.createdAtMs, now)).toEqual([]);
    expect(simTrades(seed, now, now + 3_600_000, now)).toEqual([]);
  });

  it("joins the curve and the pool into one history with one marked crossing", () => {
    const { migratedAtMs, progressBps } = migrationOf(seed, now);
    expect(progressBps).toBe(10_000);
    const all = simTrades(seed, seed.createdAtMs, now, now);
    expect(all.filter((t) => t.atMs < migratedAtMs!).every((t) => t.venue === "CURVE")).toBe(true);
    expect(all.filter((t) => t.atMs >= migratedAtMs!).every((t) => t.venue === "POOL")).toBe(true);
    const onCurve = migrationOf({ ...seed, venue: "CURVE" }, now);
    expect(onCurve.migratedAtMs).toBeNull();
    expect(onCurve.progressBps).toBeGreaterThanOrEqual(3_500);
    expect(onCurve.progressBps).toBeLessThan(10_000);
    expect(simTrades({ ...seed, venue: "NONE" }, seed.createdAtMs, now, now)).toEqual([]);
  });

  it("builds candles that hold every trade once and carry the close across empty buckets", () => {
    const from = now - 4 * 3_600_000;
    const trades = simTrades(seed, from, now, now);
    for (const interval of ["1m", "5m", "1h"] as const) {
      const candles = toCandles(trades, INTERVALS[interval], from, now, trades[0]!.priceE12);
      expect(candles.reduce((s, c) => s + c.trades, 0), interval).toBe(trades.length);
      expect(candles.reduce((s, c) => s + c.v, 0n)).toBe(trades.reduce((s, t) => s + t.quote, 0n));
      expect(candles.every((c) => c.l <= c.o && c.l <= c.c && c.h >= c.o && c.h >= c.c)).toBe(true);
      for (let i = 1; i < candles.length; i++) if (candles[i]!.trades === 0) expect(candles[i]!.o).toBe(candles[i - 1]!.c);
    }
  });

  it("lists holders that add up to the supply, with the pool, the burn and the dam left out of the shares", () => {
    const supply = 1_000_000_000n * 1_000_000n;
    const holders = simHolders({ mint: seed.mint, supply, burned: 40_000_000n * 1_000_000n, damHeld: 5_000_000n * 1_000_000n, poolBase: 200_000_000n * 1_000_000n, pool: "Pool1", vault: "Vault1", creator: "Creator1" });
    expect(holders.reduce((s, h) => s + h.balance, 0n)).toBe(supply);
    expect(holders.filter((h) => h.excluded).map((h) => h.label).sort()).toEqual(["Burned", "Pool", "This token's dam"]);
    expect(holders.find((h) => h.label === "Creator")).toMatchObject({ address: "Creator1", excluded: false });
    for (let i = 1; i < holders.length; i++) expect(holders[i - 1]!.balance >= holders[i]!.balance).toBe(true);
  });
});

describe("the fair launch model", () => {
  const T = 1_000_000n;
  const sale = { forSale: 1_000n * T, pricePerToken: 1_000n, decimals: 6, capPerAddress: 300n * T };

  it("fills at one price, holds every address to the limit across all its orders, and sets nothing aside", () => {
    const r = simulateFairLaunch({ ...sale, orders: [{ buyer: "A", tokens: 200n * T }, { buyer: "A", tokens: 200n * T }, { buyer: "B", tokens: 300n * T }, { buyer: "C", tokens: 500n * T }, { buyer: "D", tokens: 500n * T }, { buyer: "E", tokens: 1n }] });
    expect(r.fills.map((f) => [f.buyer, Number(f.filled / T), f.reason])).toEqual([["A", 200, "FILLED"], ["A", 100, "CAPPED"], ["B", 300, "FILLED"], ["C", 300, "CAPPED"], ["D", 100, "SOLD_OUT"], ["E", 0, "SOLD_OUT"]]);
    expect(r).toMatchObject({ sold: 1_000n * T, unsold: 0n, buyers: 4, preAllocated: 0n, minBuyersToSellOut: 4n, raised: 1_000_000n });
    // Everyone paid the same price per token.
    for (const f of r.fills.filter((x) => x.filled > 0n)) expect(f.paid * T).toBe(f.filled * sale.pricePerToken);
  });

  it("rounds a fraction of a token up, never sells more than is offered, and refuses a sale with no price or no limit", () => {
    const r = simulateFairLaunch({ ...sale, orders: [{ buyer: "A", tokens: 1n }, { buyer: "B", tokens: -5n }] });
    expect(r.fills[0]).toMatchObject({ filled: 1n, paid: 1n });
    expect(r.fills[1]).toMatchObject({ filled: 0n, reason: "NOTHING" });
    expect(r.sold + r.unsold).toBe(sale.forSale);
    expect(() => simulateFairLaunch({ ...sale, pricePerToken: 0n, orders: [] })).toThrow();
    expect(() => simulateFairLaunch({ ...sale, capPerAddress: 0n, orders: [] })).toThrow();
  });
});
