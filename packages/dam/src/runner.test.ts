import { describe, expect, it } from "vitest";
import { BUYBACK_DEFAULTS } from "./buyback";
import { WSOL, decodeEvent, encodeEvent, type DamEvent } from "./events";
import { LedgerError, projectLedger, raceWeek, reconcile, weekStartUtc, type DamSection } from "./ledger";
import { advance, recordFees } from "./runner";
import { SOL, addToken, buildWorld, continueLaunch, emptyWorld, measure, payFees, replayBuild, runToQuiet, setScenario, simPolicy, simulateFees, simulateLaunch, type World } from "./sim/world";
import { compareAll } from "./sim/compare";
import { GLOBAL_PAUSE_FLAG } from "./store";
import { createReader, receiptId } from "./views";

const START = Date.UTC(2027, 0, 4, 12, 0, 0);

/** A world with no costs at all, so that every figure of the worked example is exact. */
async function exactWorld(scenario: "LOW" | "NORMAL" | "WAITING_FOR_POOL", lock: "BURN" | "FAIL" | "TIMED" | "UNVERIFIED" = "BURN"): Promise<{ world: World; mint: string }> {
  const world = emptyWorld(START, simPolicy({ buyback: { ...BUYBACK_DEFAULTS, fixedCostPerOrder: 0n, accountCost: 0n } }));
  world.chain.networkFee = 0n;
  world.chain.accountRent = 0n;
  await addToken(world, { label: "big", name: "Main", symbol: "MAIN", createdAtMs: START, isBigDam: true }, "NORMAL", "BURN", 0);
  const token = await addToken(world, { label: "t", name: "Token", symbol: "TKN", createdAtMs: START }, scenario, lock, 0);
  return { world, mint: token.mint };
}

const kinds = (events: DamEvent[]) => events.map((e) => e.kind).filter((k) => k !== "IMPACT_OBSERVED");
const books = async (world: World, mint: string) => projectLedger(mint, await world.store.events(mint));

describe("one cycle from fee to section", () => {
  it("runs the low-liquidity example: 20 + 20 + 52 + 8, five buys, two waits, one permanent section", async () => {
    const { world, mint } = await exactWorld("LOW");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    await runToQuiet(world, mint);

    const events = await world.store.events(mint);
    const ledger = projectLedger(mint, events);
    const big = await books(world, world.bigMint);
    expect(big.bigDamReceived).toBe(20n * SOL);
    expect(ledger.received).toBe(80n * SOL);
    expect(ledger.regime).toBe("LOW");
    expect(ledger.buyback.allocated).toBe(20n * SOL);
    expect(ledger.liquidity.allocated).toBe(52n * SOL);
    expect(ledger.reservoir).toBe(8n * SOL);

    const fills = events.filter((e) => e.kind === "BUYBACK_FILLED");
    const waits = events.filter((e) => e.kind === "BUYBACK_WAITED");
    expect(fills).toHaveLength(5);
    expect(fills.every((f) => f.kind === "BUYBACK_FILLED" && f.spent === 4n * SOL && f.strategy === "SPLIT")).toBe(true);
    expect(waits.map((w) => (w.kind === "BUYBACK_WAITED" ? w.impactPpm : null))).toEqual([4_200, 4_600]);
    expect(fills.map((f) => (f.kind === "BUYBACK_FILLED" ? f.impactPpm : null))).toEqual([2_900, 2_700, 3_300, 3_100, 2_800]);
    expect(ledger.buyback.spent).toBe(20n * SOL);
    expect(ledger.buyback.available).toBe(0n);

    // Liquidity: exchanged, deposited, locked for good. Both real amounts and the remainder are in the books.
    expect(ledger.liquidity.swappedQuote + ledger.liquidity.depositedQuote + ledger.liquidity.available).toBe(52n * SOL);
    expect(ledger.liquidity.swappedQuote > 25n * SOL && ledger.liquidity.swappedQuote < 26n * SOL).toBe(true);
    expect(ledger.lp.lockedPermanent).toBe(ledger.lp.received);
    expect(ledger.sections).toHaveLength(1);
    expect(ledger.sections[0]!.lockedSharePpm).toBe(1_000_000);

    // Tokens bought for liquidity are not buybacks and are not burned.
    expect(ledger.tokens.bought).toBe(fills.reduce((s, f) => s + (f.kind === "BUYBACK_FILLED" ? f.tokens : 0n), 0n));
    expect(ledger.liquidity.tokensBought > 0n).toBe(true);
    expect(ledger.tokens.burned + ledger.tokens.locked).toBe(ledger.tokens.bought);

    const rec = reconcile(ledger);
    expect(rec.ok).toBe(true);
    expect(rec.difference).toBe(0n);
  });

  it("runs the normal-liquidity example: 20 + 40 + 32 + 8 and one order for the whole buyback budget", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    await runToQuiet(world, mint);
    const events = await world.store.events(mint);
    const ledger = projectLedger(mint, events);
    expect([ledger.buyback.allocated, ledger.liquidity.allocated, ledger.reservoir]).toEqual([40n * SOL, 32n * SOL, 8n * SOL]);
    const fills = events.filter((e) => e.kind === "BUYBACK_FILLED");
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({ spent: 40n * SOL, strategy: "SINGLE", decision: "SEAL" });
    expect(events.filter((e) => e.kind === "BUYBACK_WAITED")).toHaveLength(0);
    expect(ledger.sections).toHaveLength(1);
    expect(reconcile(ledger).ok).toBe(true);
  });

  it("keeps the liquidity budget waiting while there is no pool, and builds nothing", async () => {
    const { world, mint } = await exactWorld("WAITING_FOR_POOL");
    await payFees(world, mint, 100n * SOL, "p1");
    await runToQuiet(world, mint);
    const reader = createReader(world.store, { executionEnabled: true });
    const detail = (await reader.detail(mint))!;
    expect(detail.lpStatus).toBe("WAITING_FOR_POOL");
    expect(detail.liquidityJob).toMatchObject({ state: "PLANNED", budget: (32n * SOL).toString() });
    expect(detail.ledger.liquidity.reserved).toBe((32n * SOL).toString());
    expect(detail.ledger.liquidity.spent).toBe("0");
    expect(detail.sections).toBe(0);
    expect(detail.waiting.some((w) => w.code === "WAITING_FOR_POOL")).toBe(true);
    expect(world.chain.landed(mint, "LP_DEPOSIT")).toBe(0);
    // Buybacks still run on the bonding curve.
    expect(detail.ledger.tokens.bought).not.toBe("0");

    // A second payout raises the same waiting job instead of creating a second one.
    await payFees(world, mint, 50n * SOL, "p2");
    await runToQuiet(world, mint);
    expect((await world.store.jobs(mint)).filter((j) => j.kind === "LP")).toHaveLength(1);
    expect((await reader.detail(mint))!.liquidityJob!.budget).toBe((32n * SOL + 16n * SOL).toString());

    // The pool appears: the waiting budget is deposited and locked.
    await setScenario(world, mint, "NORMAL");
    await runToQuiet(world, mint);
    expect((await books(world, mint)).sections).toHaveLength(1);
  });

  it("gives no permanent section when the lock fails, and retries only the lock", async () => {
    const { world, mint } = await exactWorld("NORMAL", "FAIL");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    await runToQuiet(world, mint);
    let ledger = await books(world, mint);
    expect(ledger.lp.received > 0n).toBe(true);
    expect(ledger.sections).toHaveLength(0);
    expect(ledger.lp.lockedPermanent).toBe(0n);
    const reader = createReader(world.store, { executionEnabled: true });
    expect((await reader.detail(mint))!.lpStatus).toBe("LOCK_PENDING");
    expect(world.chain.landed(mint, "LP_DEPOSIT")).toBe(1);

    // The lock becomes possible: only the lock is done again. No second exchange, no second deposit.
    world.chain.markets.get(mint)!.lock = "BURN";
    const job = (await world.store.jobs(mint)).find((j) => j.kind === "LP")!;
    await world.store.commit({ job: { key: job.key, version: job.version, next: { ...job, attempts: 0 } } });
    await runToQuiet(world, mint);
    ledger = await books(world, mint);
    expect(ledger.sections).toHaveLength(1);
    expect(world.chain.landed(mint, "LP_SWAP")).toBe(1);
    expect(world.chain.landed(mint, "LP_DEPOSIT")).toBe(1);
  });

  it("does not count a time lock or an unverifiable lock as a section", async () => {
    for (const [lock, status] of [["TIMED", "LOCKED"], ["UNVERIFIED", "LOCK_UNVERIFIED"]] as const) {
      const { world, mint } = await exactWorld("NORMAL", lock);
      await measure(world, mint);
      await payFees(world, mint, 100n * SOL, "p1");
      await runToQuiet(world, mint);
      const ledger = await books(world, mint);
      expect(ledger.sections).toHaveLength(0);
      expect(ledger.lp.lockedPermanent).toBe(0n);
      expect((await createReader(world.store, { executionEnabled: true }).detail(mint))!.lpStatus).toBe(status);
      if (lock === "TIMED") expect(ledger.lp.lockedTimed).toBe(ledger.lp.received);
    }
  });

  it("waits on stale quotes and on a failed simulation, and spends nothing", async () => {
    for (const breakIt of [(w: World) => (w.chain.quoteAgeMs = 60_000), (w: World, m: string) => (w.chain.markets.get(m)!.simulationOk = false)]) {
      const { world, mint } = await exactWorld("WAITING_FOR_POOL");
      breakIt(world, mint);
      await payFees(world, mint, 100n * SOL, "p1");
      const report = await advance(world.ctx, mint);
      expect(report.waiting.find((w) => w.subject === "BUYBACK")?.code).toMatch(/STALE_QUOTE|SIMULATION_FAILED/);
      expect(world.chain.landed(mint, "BUY")).toBe(0);
      expect((await books(world, mint)).buyback.spent).toBe(0n);
    }
  });
});

describe("a payout is booked once", () => {
  it("ignores the same payout reported twice", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    const first = await recordFees(world.ctx, { mint, key: "dup", amount: 100n * SOL, source: "UNDIVIDED", bigDamMint: world.bigMint });
    const second = await recordFees(world.ctx, { mint, key: "dup", amount: 100n * SOL, source: "UNDIVIDED", bigDamMint: world.bigMint });
    expect(first.booked).toBe(true);
    expect(second.booked).toBe(false);
    expect((await books(world, mint)).received).toBe(80n * SOL);
    expect((await books(world, world.bigMint)).bigDamReceived).toBe(20n * SOL);
  });

  it("books what Pump already divided as it arrived, with nothing set aside again", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    const r = await recordFees(world.ctx, { mint, key: "pump-paid", amount: 80n * SOL, source: "PUMP_DISTRIBUTED", bigDamMint: world.bigMint });
    expect(r).toEqual({ booked: true, own: 80n * SOL, bigDam: 0n });
    const ledger = await books(world, mint);
    expect(ledger.received).toBe(80n * SOL);
    expect(ledger.owedToBigDam).toBe(0n);
    expect((await world.store.events(world.bigMint)).filter((e) => e.kind === "BIG_DAM_SHARE")).toHaveLength(0);
    await measure(world, mint);
    await runToQuiet(world, mint);
    const after = await books(world, mint);
    expect([after.buyback.allocated, after.liquidity.allocated, after.reservoir]).toEqual([40n * SOL, 32n * SOL, 8n * SOL]);
  });

  it("uses a legacy coin's own split for undivided fees, never 80/20", async () => {
    const world = emptyWorld(START);
    await addToken(world, { label: "big", name: "Main", symbol: "MAIN", createdAtMs: START, isBigDam: true }, "NORMAL");
    const legacy = await addToken(world, { label: "old", name: "Old", symbol: "OLD", createdAtMs: START, split: { status: "LEGACY_SPLIT", label: "Legacy split", ownBps: 7_000, bigDamBps: 3_000, otherBps: 0, reason: "" } }, "NORMAL");
    const r = await recordFees(world.ctx, { mint: legacy.mint, key: "x", amount: 100n * SOL, source: "UNDIVIDED", bigDamMint: world.bigMint });
    expect(r).toMatchObject({ own: 70n * SOL, bigDam: 30n * SOL });
  });

  it("refuses a cycle that would allocate a payout a second time", () => {
    const base = { mint: "M", network: "simulation" as const, simulated: true, quoteMint: WSOL, proof: { signature: null, program: null, simRef: null } };
    const fee: DamEvent = { ...base, kind: "FEES_RECEIVED", key: "fee:1", atMs: 1, amount: 10n, source: "PUMP_DISTRIBUTED", gross: 10n, bigDam: 0n };
    const cycle = (n: number): DamEvent => ({ ...base, kind: "CYCLE_OPENED", key: `cycle:${n}`, atMs: 2, number: n, regime: "NORMAL", regimeReason: "", deposits: ["fee:1"], own: 10n, buyback: 5n, liquidity: 4n, reservoir: 1n });
    expect(() => projectLedger("M", [fee, cycle(1), cycle(2)])).toThrow(LedgerError);
    // The same event delivered twice is not a second cycle.
    expect(projectLedger("M", [fee, cycle(1), cycle(1)]).cycles).toBe(1);
  });
});

describe("stopping at the worst moments", () => {
  class Crash extends Error {}
  const crashOn = (world: World, when: "before" | "after", step: string) => {
    let armed = true;
    const hook = (job: { state: string }) => {
      if (armed && job.state === step) {
        armed = false;
        throw new Crash();
      }
    };
    if (when === "before") world.ctx.beforeBroadcast = hook;
    else world.ctx.afterBroadcast = hook;
  };
  const survive = async (world: World, mint: string) => {
    await expect(advance(world.ctx, mint)).rejects.toBeInstanceOf(Crash);
    // The crashed worker never released its lease; another worker gets in once it has run out.
    world.chain.advanceTime(world.policy.lockTtlMs + 1);
    world.ctx = { ...world.ctx, owner: "second-worker", beforeBroadcast: undefined, afterBroadcast: undefined };
  };

  it("crash after the exchange landed: the received tokens are used, nothing is exchanged twice", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    crashOn(world, "after", "SWAP_SUBMITTED");
    await survive(world, mint);
    await runToQuiet(world, mint);
    const ledger = await books(world, mint);
    expect(world.chain.landed(mint, "LP_SWAP")).toBe(1);
    expect(world.chain.landed(mint, "LP_DEPOSIT")).toBe(1);
    expect(ledger.sections).toHaveLength(1);
    expect(reconcile(ledger).ok).toBe(true);
  });

  it("the exchange lands and the deposit fails: the deposit is retried with the same tokens", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    world.chain.faults.fail.push(":DEPOSIT:0");
    await runToQuiet(world, mint);
    const ledger = await books(world, mint);
    expect(world.chain.landed(mint, "LP_SWAP")).toBe(1);
    expect(world.chain.landed(mint, "LP_DEPOSIT")).toBe(1);
    expect(ledger.liquidity.tokensBought).toBe(ledger.liquidity.tokensDeposited + ledger.liquidity.tokensHeld);
    expect(ledger.sections).toHaveLength(1);
  });

  it("crash after the deposit landed: one deposit, one section", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    crashOn(world, "after", "DEPOSIT_SUBMITTED");
    await survive(world, mint);
    await runToQuiet(world, mint);
    expect(world.chain.landed(mint, "LP_DEPOSIT")).toBe(1);
    expect(world.chain.landed(mint, "LP_LOCK")).toBe(1);
    expect((await books(world, mint)).sections).toHaveLength(1);
  });

  it("crash after a purchase was signed but before it was sent: rebuilt only once it can no longer land", async () => {
    const { world, mint } = await exactWorld("WAITING_FOR_POOL");
    await payFees(world, mint, 100n * SOL, "p1");
    crashOn(world, "before", "BUY_SUBMITTED");
    await survive(world, mint);
    const waiting = await advance(world.ctx, mint);
    // Lease ran out after 120 s; the transaction (valid for 90 s) can no longer land, so the step reopens and runs.
    expect(waiting.steps.some((s) => s.includes("expired unseen"))).toBe(true);
    await runToQuiet(world, mint);
    expect(world.chain.landed(mint, "BUY")).toBe(1);
    expect((await books(world, mint)).buyback.spent).toBe(40n * SOL);
  });

  it("unknown result after an RPC timeout: settled from the signature, never sent again", async () => {
    const { world, mint } = await exactWorld("WAITING_FOR_POOL");
    await payFees(world, mint, 100n * SOL, "p1");
    world.chain.faults.timeoutAfterLanding.push(":BUY:");
    await runToQuiet(world, mint);
    expect(world.chain.landed(mint, "BUY")).toBe(1);
    expect((await books(world, mint)).buyback.spent).toBe(40n * SOL);
  });

  it("a lost broadcast is not resent while it could still land", async () => {
    const { world, mint } = await exactWorld("WAITING_FOR_POOL");
    await payFees(world, mint, 100n * SOL, "p1");
    world.chain.faults.lose.push(":BUY:0");
    const first = await advance(world.ctx, mint);
    expect(first.waiting.some((w) => w.code === "OUTCOME_UNKNOWN")).toBe(true);
    const again = await advance(world.ctx, mint);
    expect(again.steps).toHaveLength(0);
    expect(world.chain.landed(mint, "BUY")).toBe(0);
    world.chain.advanceTime(91_000);
    await runToQuiet(world, mint);
    expect(world.chain.landed(mint, "BUY")).toBe(1);
  });

  it("a failed transaction's fee stays in the books of the budget that tried", async () => {
    const world = emptyWorld(START);
    await addToken(world, { label: "big", name: "Main", symbol: "MAIN", createdAtMs: START, isBigDam: true }, "NORMAL");
    const token = await addToken(world, { label: "t", name: "T", symbol: "T", createdAtMs: START }, "WAITING_FOR_POOL");
    await payFees(world, token.mint, 100n * SOL, "p1");
    world.chain.faults.fail.push(":BUY:0");
    await runToQuiet(world, token.mint);
    const events = await world.store.events(token.mint);
    expect(events.filter((e) => e.kind === "COST_BOOKED")).toHaveLength(1);
    const ledger = projectLedger(token.mint, events, (await world.store.jobs(token.mint)).filter((j) => j.reserved > 0n).map((j) => ({ budget: j.kind === "LP" ? "LIQUIDITY" : "BUYBACK", amount: j.reserved })));
    expect(reconcile(ledger).ok).toBe(true);
    expect(world.chain.landed(token.mint, "BUY")).toBe(1);
  });

  it("two workers at once: one advances, the other is turned away, nothing is done twice", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    const other = { ...world.ctx, owner: "other-worker" };
    const [a, b] = await Promise.all([advance(world.ctx, mint), advance(other, mint)]);
    expect([a.locked, b.locked].filter(Boolean)).toHaveLength(1);
    await Promise.all([runToQuiet(world, mint), runToQuiet({ ...world, ctx: other }, mint)]);
    const ledger = await books(world, mint);
    expect(world.chain.landed(mint, "BUY")).toBe(1);
    expect(world.chain.landed(mint, "LP_SWAP")).toBe(1);
    expect(world.chain.landed(mint, "LP_DEPOSIT")).toBe(1);
    expect(world.chain.landed(mint, "LP_LOCK")).toBe(1);
    expect(ledger.cycles).toBe(1);
    expect(ledger.sections).toHaveLength(1);
  });

  it("a stale worker's write is refused by the job version", async () => {
    const { world, mint } = await exactWorld("WAITING_FOR_POOL");
    await payFees(world, mint, 100n * SOL, "p1");
    await advance(world.ctx, mint, 2);
    const job = (await world.store.jobs(mint))[0]!;
    const ok = await world.store.commit({ job: { key: job.key, version: job.version, next: { ...job, waiting: "a" } } });
    const stale = await world.store.commit({ job: { key: job.key, version: job.version, next: { ...job, waiting: "b" } } });
    expect([ok.ok, stale.ok, stale.conflict]).toEqual([true, false, "JOB_VERSION"]);
    expect((await world.store.commit({ createJobs: [job] })).conflict).toBe("JOB_EXISTS");
  });
});

describe("switches", () => {
  it("pauses one dam or all of them, and still books what arrives", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    await world.store.setFlag(GLOBAL_PAUSE_FLAG, "true");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    const paused = await advance(world.ctx, mint);
    expect(paused.waiting.some((w) => w.code === "PAUSED")).toBe(true);
    expect((await books(world, mint)).cycles).toBe(1);
    expect(world.chain.landed(mint, "BUY")).toBe(0);
    await world.store.setFlag(GLOBAL_PAUSE_FLAG, null);
    const config = (await world.store.getConfig(mint))!;
    await world.store.commit({ config: { ...config, paused: true, pauseReason: "Paused by its creator." } });
    expect((await advance(world.ctx, mint)).waiting[0]).toMatchObject({ code: "PAUSED", reason: "Paused by its creator." });
    await world.store.commit({ config: { ...config, paused: false } });
    await runToQuiet(world, mint);
    expect(world.chain.landed(mint, "BUY")).toBe(1);
  });

  it("signs nothing while execution is off, and nothing on mainnet without its own switch", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    world.ctx = { ...world.ctx, policy: { ...world.policy, executionEnabled: false } };
    expect((await advance(world.ctx, mint)).waiting.some((w) => w.code === "EXECUTION_DISABLED")).toBe(true);
    const mainnet = { ...world.ctx, policy: { ...world.policy, executionEnabled: true }, chain: Object.assign(Object.create(world.chain), { network: "mainnet-beta" }) };
    const report = await advance(mainnet, mint);
    expect(report.waiting.find((w) => w.code === "EXECUTION_DISABLED")?.reason).toBe("Sending to mainnet is switched off.");
    expect(world.chain.landed(mint, "BUY")).toBe(0);
  });

  it("does not advance a coin whose vault is still run by Igloo", async () => {
    const world = await buildWorld(START);
    const frost = (await world.store.listConfigs()).find((c) => c.symbol === "FROST")!;
    const report = await advance(world.ctx, frost.mint);
    expect(report.waiting[0]!.code).toBe("LEGACY_ENGINE");
    expect(report.steps).toHaveLength(0);
  });
});

describe("books", () => {
  it("never let one dam use another's balance, even with the same ticker", async () => {
    const world = await buildWorld(START);
    const logs = (await world.store.listConfigs()).filter((c) => c.symbol === "LOG");
    expect(logs).toHaveLength(2);
    const [a, b] = await Promise.all(logs.map((c) => books(world, c.mint)));
    expect(a!.received).not.toBe(b!.received);
    const eventsA = await world.store.events(logs[0]!.mint);
    expect(() => projectLedger(logs[1]!.mint, eventsA)).toThrow(LedgerError);
    expect(eventsA.every((e) => e.mint === logs[0]!.mint)).toBe(true);
  });

  it("refuse an event in another currency", () => {
    const base = { mint: "M", network: "simulation" as const, simulated: true, proof: { signature: null, program: null, simRef: null } };
    const sol: DamEvent = { ...base, quoteMint: WSOL, kind: "FEES_RECEIVED", key: "a", atMs: 1, amount: 1n, source: "PUMP_DISTRIBUTED", gross: 1n, bigDam: 0n };
    const usdc: DamEvent = { ...sol, key: "b", quoteMint: "USDC" };
    expect(() => projectLedger("M", [sol, usdc])).toThrow(/books are in/);
  });

  it("reconcile for every dam of the demo world", async () => {
    const world = await buildWorld(START);
    for (const config of await world.store.listConfigs()) {
      const jobs = await world.store.jobs(config.mint);
      const ledger = projectLedger(config.mint, await world.store.events(config.mint), jobs.filter((j) => j.reserved > 0n).map((j) => ({ budget: j.kind === "LP" ? "LIQUIDITY" : "BUYBACK", amount: j.reserved })));
      const rec = reconcile(ledger);
      expect(rec.difference, config.symbol ?? "").toBe(0n);
      expect(rec.ok, config.symbol ?? "").toBe(true);
    }
  });

  it("survive being written to storage and read back", async () => {
    const { world, mint } = await exactWorld("LOW");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    await runToQuiet(world, mint);
    const events = await world.store.events(mint);
    const back = events.map((e) => decodeEvent(encodeEvent(e)));
    expect(back).toEqual(events);
  });
});

describe("the demo", () => {
  it("builds the same world from the same moment", async () => {
    const [a, b] = await Promise.all([buildWorld(START), buildWorld(START)]);
    expect(a.store.snapshot().events.map(encodeEvent)).toEqual(b.store.snapshot().events.map(encodeEvent));
  });

  it("shows a legacy 70/30, a new 80/20, an incomplete and an unverified setup", async () => {
    const world = await buildWorld(START);
    const list = await createReader(world.store, { executionEnabled: true }).list();
    const by = (symbol: string) => list.find((d) => d.symbol === symbol)!;
    expect(by("FROST").split).toMatchObject({ status: "LEGACY_SPLIT", figures: "70/30", label: "Legacy split" });
    expect(by("FROST")).toMatchObject({ legacyBlocks: 3, sections: 0, engine: "IGLOO_LEGACY" });
    expect(by("TMBR").split).toMatchObject({ status: "LOCKED_80_20", figures: "80/20" });
    expect(by("TMBR").sections).toBe(3);
    expect(by("DRIFT")).toMatchObject({ stage: "FEE_SETUP_INCOMPLETE" });
    expect(by("DRIFT").split.status).toBe("INCOMPLETE");
    expect(by("REED").split.status).toBe("UNVERIFIED");
    expect(by("SAP").lpStatus).toBe("WAITING_FOR_POOL");
    expect(by("TIDE").regime).toBe("LOW");
  });

  it("launches a simulated token once per launch key and resumes the same token", async () => {
    const world = await buildWorld(START);
    const first = await simulateLaunch(world, { launchKey: "k1", name: "Beaver Lodge", symbol: "LODGE" });
    const again = await simulateLaunch(world, { launchKey: "k1", name: "Beaver Lodge", symbol: "LODGE" });
    expect(first.created).toBe(true);
    expect(again.created).toBe(false);
    expect(again.config.mint).toBe(first.config.mint);
    expect(first.config.stage).toBe("TOKEN_CREATED");
    await expect(simulateFees(world, first.config.mint, 100n * SOL, "early")).rejects.toThrow(/not active/);
    expect((await continueLaunch(world, first.config.mint)).stage).toBe("FEE_SETUP_INCOMPLETE");
    const active = await continueLaunch(world, first.config.mint);
    expect(active).toMatchObject({ stage: "ACTIVE" });
    expect(active.split.status).toBe("LOCKED_80_20");
    expect((await world.store.listConfigs()).filter((c) => c.symbol === "LODGE")).toHaveLength(1);
    await simulateFees(world, first.config.mint, 100n * SOL, "f1");
    const reader = createReader(world.store, { executionEnabled: true });
    const detail = (await reader.detail(first.config.mint))!;
    expect(detail.sections).toBe(1);
    expect(detail.reconciliation.ok).toBe(true);
  });

  it("replays the same build every time and never touches any dam's books", async () => {
    const world = await buildWorld(START);
    const before = world.store.snapshot().events.length;
    const [one, two] = await Promise.all([replayBuild("LOW"), replayBuild("LOW")]);
    expect(one.fingerprint).toBe(two.fingerprint);
    expect(one.steps.map((s) => s.event.id)).toEqual(two.steps.map((s) => s.event.id));
    expect(world.store.snapshot().events.length).toBe(before);
    expect(one.allocation).toEqual({ gross: "100000000000", bigDam: "20000000000", own: "80000000000", buyback: "20000000000", liquidity: "52000000000", reservoir: "8000000000" });
    expect(one.steps.filter((s) => s.event.kind === "BUYBACK_FILLED")).toHaveLength(5);
    expect(one.steps.filter((s) => s.event.kind === "BUYBACK_WAITED")).toHaveLength(2);
    expect(one.steps.at(-1)!.after.sections).toBe(1);
    const normal = await replayBuild("NORMAL");
    expect(normal.allocation).toMatchObject({ buyback: "40000000000", liquidity: "32000000000", reservoir: "8000000000" });
    const waiting = await replayBuild("WAITING_FOR_POOL");
    expect(waiting.steps.at(-1)!.after.sections).toBe(0);
    expect(normal.fingerprint).not.toBe(one.fingerprint);
  });

  it("never gives a simulated receipt a transaction signature", async () => {
    const world = await buildWorld(START);
    const reader = createReader(world.store, { executionEnabled: true });
    for (const dam of await reader.list()) {
      for (const line of (await reader.activity(dam.mint))!) {
        const receipt = (await reader.receipt(dam.mint, line.id))!;
        expect(receipt.status).toBe("SIMULATED");
        expect(receipt.signature).toBeNull();
      }
    }
  });

  it("follows a section back to the fees that paid for it, and the 20% on to The Big DAM", async () => {
    const world = await buildWorld(START);
    const reader = createReader(world.store, { executionEnabled: true });
    const tide = (await reader.list()).find((d) => d.symbol === "TIDE")!;
    const detail = (await reader.detail(tide.mint))!;
    const section = (await reader.receipt(tide.mint, detail.sectionList[0]!.id))!;
    expect(section.title).toBe("Section built: LP locked for good");
    expect(section.trail.map((t) => t.kind)).toEqual(["FEES_RECEIVED", "CYCLE_OPENED", "LP_SWAPPED", "LIQUIDITY_ADDED", "LP_LOCKED"]);
    const fee = (await reader.receipt(tide.mint, section.trail[0]!.id))!;
    expect(fee.rows.map((r) => r.value)).toEqual(["100000000000", "80000000000", "20000000000"]);
    expect(fee.bigDam!.mint).toBe(world.bigMint);
    const onBig = (await reader.receipt(world.bigMint, fee.bigDam!.receiptId))!;
    expect(onBig.kind).toBe("BIG_DAM_SHARE");
    expect(onBig.rows[0]!.value).toBe("20000000000");
    const big = await reader.bigDam();
    expect(big.contributors.find((c) => c.mint === tide.mint)!.amount).toBe("20000000000");
    expect(big.dam!.ledger.bigDamReceived).toBe(big.contributors.reduce((s, c) => s + BigInt(c.amount), 0n).toString());
  });

  it("gives every receipt id back as the same event", async () => {
    const world = await buildWorld(START);
    for (const config of await world.store.listConfigs()) {
      const events = await world.store.events(config.mint);
      const ids = events.map(receiptId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.every((id) => /^[A-Za-z0-9_-]+$/.test(id))).toBe(true);
    }
  });

  it("builds a calendar with buybacks, burns, deposits and locks", async () => {
    const world = await buildWorld(START);
    const reader = createReader(world.store, { executionEnabled: true });
    const timber = (await reader.list()).find((d) => d.symbol === "TMBR")!;
    const days = (await reader.calendar(timber.mint))!;
    expect(days.reduce((s, d) => s + d.locks, 0)).toBe(3);
    expect(days.reduce((s, d) => s + d.buybacks, 0)).toBeGreaterThanOrEqual(3);
    const frost = (await reader.list()).find((d) => d.symbol === "FROST")!;
    expect((await reader.calendar(frost.mint))!.reduce((s, d) => s + d.legacyBlocks, 0)).toBe(3);
  });
});

describe("the race", () => {
  const section = (mint: string, valueQuote: bigint, atMs: number, quoteMint = WSOL, key = `${mint}-${atMs}-${valueQuote}`): DamSection => ({ key, deposit: key, pool: "P", lpAmount: 1n, lockedSharePpm: 1_000_000, valueQuote, quoteMint, atMs, simulated: true, method: "LP_BURN" });
  const monday = Date.UTC(2027, 0, 4);

  it("starts weeks on Monday 00:00 UTC", () => {
    expect(weekStartUtc(Date.UTC(2027, 0, 10, 23, 59, 59))).toBe(monday);
    expect(weekStartUtc(monday)).toBe(monday);
    expect(weekStartUtc(monday - 1)).toBe(monday - 7 * 24 * 3_600_000);
  });

  it("scores one deposit split into many transactions the same as one", () => {
    const week = raceWeek(
      [
        { mint: "A", sections: [section("A", 10n * SOL, monday + 1_000)] },
        { mint: "B", sections: Array.from({ length: 10 }, (_, i) => section("B", SOL, monday + 2_000 + i)) },
        { mint: "C", sections: [section("C", 11n * SOL, monday + 3_000)] },
      ],
      monday + 5_000,
    );
    const rows = week.boards[0]!.rows;
    expect(rows.map((r) => r.mint)).toEqual(["C", "A", "B"]);
    expect(rows.find((r) => r.mint === "A")!.valueQuote).toBe(rows.find((r) => r.mint === "B")!.valueQuote);
  });

  it("keeps different quote currencies on separate boards and leaves out other weeks", () => {
    const week = raceWeek(
      [
        { mint: "A", sections: [section("A", 10n, monday + 1), section("A", 999n, monday - 1)] },
        { mint: "U", sections: [section("U", 5_000n, monday + 1, "USDC")] },
      ],
      monday + 10,
    );
    expect(week.boards.map((b) => b.quoteMint).sort()).toEqual([WSOL, "USDC"].sort());
    expect(week.boards.find((b) => b.quoteMint === WSOL)!.rows).toEqual([{ rank: 1, mint: "A", quoteMint: WSOL, valueQuote: 10n, sections: 1 }]);
  });

  it("counts only the locked share of a partly locked deposit", () => {
    const base = { mint: "M", network: "simulation" as const, simulated: true, quoteMint: WSOL, proof: { signature: null, program: null, simRef: null } };
    const events: DamEvent[] = [
      { ...base, kind: "FEES_RECEIVED", key: "f", atMs: 1, amount: 100n, source: "PUMP_DISTRIBUTED", gross: 100n, bigDam: 0n },
      { ...base, kind: "CYCLE_OPENED", key: "c", atMs: 2, number: 1, regime: "NORMAL", regimeReason: "", deposits: ["f"], own: 100n, buyback: 0n, liquidity: 100n, reservoir: 0n },
      { ...base, kind: "LIQUIDITY_ADDED", key: "d", atMs: 3, job: "j", pool: "P", baseIn: 0n, quoteIn: 40n, lpReceived: 1_000n, networkFee: 0n, rent: 0n },
      { ...base, kind: "LP_LOCKED", key: "l", atMs: 4, job: "j", deposit: "d", pool: "P", lpAmount: 250n, method: "LP_BURN", status: "PERMANENT", unlocksAtMs: null, networkFee: 0n },
    ];
    const ledger = projectLedger("M", events);
    expect(ledger.sections[0]).toMatchObject({ lockedSharePpm: 250_000, valueQuote: 20n });
    expect(ledger.lp).toMatchObject({ received: 1_000n, lockedPermanent: 250n, unlocked: 750n });
    // A lock for more than its deposit received (someone else's LP, or the migration's) is refused.
    const over: DamEvent = { ...base, kind: "LP_LOCKED", key: "l2", atMs: 5, job: "j", deposit: "d", pool: "P", lpAmount: 751n, method: "LP_BURN", status: "PERMANENT", unlocksAtMs: null, networkFee: 0n };
    expect(() => projectLedger("M", [...events, over])).toThrow(/more LP tokens than its deposit/);
    const foreign: DamEvent = { ...over, key: "l3", deposit: "not-ours", lpAmount: 1n };
    expect(() => projectLedger("M", [...events, foreign])).toThrow(/never made/);
  });

  it("never adds a section because a price moved", async () => {
    const { world, mint } = await exactWorld("NORMAL");
    await measure(world, mint);
    await payFees(world, mint, 100n * SOL, "p1");
    await runToQuiet(world, mint);
    const before = (await books(world, mint)).sections.length;
    const m = world.chain.markets.get(mint)!;
    m.reserves = { ...m.reserves, quote: m.reserves.quote * 5n };
    await runToQuiet(world, mint);
    expect((await books(world, mint)).sections.length).toBe(before);
  });
});

describe("the two strategies on identical data", () => {
  const all = compareAll();
  const of = (id: string) => all.find((c) => c.id === id)!;
  const run = (id: string, strategy: string) => of(id).runs.find((r) => r.strategy === strategy)!;

  it("has a case where one order is cheapest", () => {
    expect(run("deep", "DAM_COST_AWARE")).toMatchObject({ decision: "SINGLE", orders: 1 });
    expect(run("deep", "DAM_COST_AWARE").tokens).toBe(run("deep", "IGLOO_SINGLE").tokens);
    expect(BigInt(run("deep", "SPLIT_FOR_COMPARISON").tokens) < BigInt(run("deep", "DAM_COST_AWARE").tokens)).toBe(true);
  });

  it("has a case where smaller orders cost less in total", () => {
    const a = run("shallow", "IGLOO_SINGLE");
    const b = run("shallow", "DAM_COST_AWARE");
    expect(b.decision).toBe("SPLIT");
    expect(b.orders).toBeGreaterThan(1);
    expect(BigInt(b.tokens) > BigInt(a.tokens)).toBe(true);
    expect(BigInt(b.fixedCosts) > BigInt(a.fixedCosts)).toBe(true);
    expect(b.waitedMs).toBeGreaterThan(a.waitedMs);
    expect(BigInt(b.tokensPerQuote) > BigInt(a.tokensPerQuote)).toBe(true);
  });

  it("has a case where the system must wait, with the whole budget unused", () => {
    for (const r of of("thin").runs) expect(r).toMatchObject({ decision: "WAIT", orders: 0, spent: "0", unused: of("thin").budget });
    expect(run("edge", "IGLOO_SINGLE").orders).toBe(1);
    expect(run("edge", "DAM_COST_AWARE")).toMatchObject({ decision: "WAIT", spent: "0" });
  });

  it("accounts for every unit of every run and promises nothing", () => {
    for (const c of all) {
      for (const r of c.runs) expect(BigInt(r.spent) + BigInt(r.fixedCosts) + BigInt(r.unused)).toBe(BigInt(c.budget));
      expect(c.finding).not.toMatch(/guarantee|always|will save/i);
    }
  });
});
