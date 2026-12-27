/**
 * Dams in a real PostgreSQL: the store contract, a whole cycle through the runner, and coins
 * from before DAM read from the Igloo tables. The chain is the deterministic simulation adapter.
 */
import { GLOBAL_PAUSE_FLAG, advance, createReader, projectLedger, reconcile, recordFees, recordObservation, type DamConfig, type DamEvent, type DamJob, WSOL } from "@holderflow/dam";
import { BUYBACK_DEFAULTS } from "@holderflow/dam";
import { SOL, SimChain, configFor, simAddress, simPolicy, SIM_AMM_PROGRAM } from "@holderflow/dam/sim";
import { appendLedger, bigToDec } from "@holderflow/database";
import { startTestDatabase, type TestDatabase } from "@holderflow/database/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CompositeDamStore, LegacyDamSource, PgDamStore } from "./dam";

let t: TestDatabase;
let store: PgDamStore;

beforeAll(async () => {
  t = await startTestDatabase();
  store = new PgDamStore(t.db);
}, 120_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  await t.reset();
});

const START = Date.UTC(2027, 0, 4, 12);
const bigVault = simAddress("vault:big");
const config = (label: string, extra: Partial<DamConfig> = {}): DamConfig => ({ ...configFor({ label, name: label, symbol: label.toUpperCase(), createdAtMs: START }, bigVault), ...extra });
const fee = (mint: string, key: string, amount: bigint): DamEvent => ({ kind: "FEES_RECEIVED", key, mint, atMs: START, network: "simulation", simulated: true, quoteMint: WSOL, proof: { signature: null, program: null, simRef: key }, amount, source: "PUMP_DISTRIBUTED", gross: amount, bigDam: 0n });
const job = (mint: string, key: string): DamJob => ({ key, mint, kind: "BUYBACK_ORDER", state: "PLANNED", version: 1, reserved: 5n, signature: null, expiresAtMs: null, attempts: 0, waiting: null, waitCode: null, createdAtMs: START, updatedAtMs: START, data: { order: 5n, index: 0 } });

describe("the PostgreSQL dam store", () => {
  it("keeps configs, events and jobs with their large integers intact", async () => {
    const c = config("a", { supply: 18_446_744_073_709_551_615n });
    await store.commit({ config: c, events: [fee(c.mint, "fee:1", 10n ** 30n + 7n)], createJobs: [job(c.mint, "buy:1")] });
    expect(await store.getConfig(c.mint)).toEqual(c);
    expect((await store.events(c.mint))[0]).toMatchObject({ amount: 10n ** 30n + 7n });
    expect(await store.getJob("buy:1")).toEqual(job(c.mint, "buy:1"));
    expect(await store.eventByKey("fee:1")).not.toBeNull();
  });

  it("stores an event once however often it is delivered, also when delivered at the same moment", async () => {
    const c = config("a");
    await store.commit({ config: c });
    const results = await Promise.all(Array.from({ length: 10 }, () => store.commit({ events: [fee(c.mint, "fee:dup", 5n)] })));
    expect(results.reduce((n, r) => n + r.appended.length, 0)).toBe(1);
    expect(await store.events(c.mint)).toHaveLength(1);
  });

  it("applies a commit whole or not at all", async () => {
    const c = config("a");
    await store.commit({ config: c, createJobs: [job(c.mint, "buy:1")] });
    // The job's version is wrong: the event that came with it must not be stored either.
    const stale = await store.commit({ events: [fee(c.mint, "fee:x", 5n)], job: { key: "buy:1", version: 9, next: { ...job(c.mint, "buy:1"), state: "DONE" } } });
    expect(stale).toEqual({ ok: false, appended: [], conflict: "JOB_VERSION" });
    expect(await store.events(c.mint)).toHaveLength(0);
    const again = await store.commit({ events: [fee(c.mint, "fee:y", 5n)], createJobs: [job(c.mint, "buy:1")] });
    expect(again.conflict).toBe("JOB_EXISTS");
    expect(await store.events(c.mint)).toHaveLength(0);
  });

  it("lets exactly one of two workers move a job", async () => {
    const c = config("a");
    await store.commit({ config: c, createJobs: [job(c.mint, "buy:1")] });
    const move = () => store.commit({ job: { key: "buy:1", version: 1, next: { ...job(c.mint, "buy:1"), state: "BUY_SUBMITTED", signature: "sim:x" } } });
    const results = await Promise.all([move(), move(), move(), move()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await store.getJob("buy:1")).toMatchObject({ version: 2, state: "BUY_SUBMITTED" });
  });

  it("gives the lease to one owner until it is released or runs out", async () => {
    const got = await Promise.all(["w1", "w2", "w3"].map((owner) => store.acquireLock("M", owner, 60_000, START)));
    expect(got.filter(Boolean)).toHaveLength(1);
    const winner = ["w1", "w2", "w3"][got.indexOf(true)]!;
    expect(await store.acquireLock("M", winner, 60_000, START + 1)).toBe(true);
    expect(await store.acquireLock("M", "late", 60_000, START + 59_000)).toBe(false);
    expect(await store.acquireLock("M", "late", 60_000, START + 61_001)).toBe(true);
    await store.releaseLock("M", "late");
    expect(await store.acquireLock("M", "next", 60_000, START + 61_002)).toBe(true);
  });

  it("refuses to change or delete a stored event", async () => {
    const c = config("a");
    await store.commit({ config: c, events: [fee(c.mint, "fee:1", 5n)] });
    await expect(t.db.$executeRawUnsafe(`UPDATE "DamEvent" SET "kind" = 'X'`)).rejects.toThrow(/append-only/);
    await expect(t.db.$executeRawUnsafe(`DELETE FROM "DamEvent"`)).rejects.toThrow(/append-only/);
    expect(await store.events(c.mint)).toHaveLength(1);
  });

  it("keeps the pause switches", async () => {
    expect(await store.getFlag(GLOBAL_PAUSE_FLAG)).toBeNull();
    await store.setFlag(GLOBAL_PAUSE_FLAG, "true");
    expect(await store.getFlag(GLOBAL_PAUSE_FLAG)).toBe("true");
    await store.setFlag(GLOBAL_PAUSE_FLAG, null);
    expect(await store.getFlag(GLOBAL_PAUSE_FLAG)).toBeNull();
  });
});

describe("a whole cycle with the books in PostgreSQL", () => {
  it("runs the low-liquidity example and survives two workers", async () => {
    const chain = new SimChain(START);
    chain.networkFee = 0n;
    chain.accountRent = 0n;
    const policy = simPolicy({ buyback: { ...BUYBACK_DEFAULTS, fixedCostPerOrder: 0n, accountCost: 0n } });
    const big = config("big", { isBigDam: true });
    const token = config("tide");
    await store.commit({ config: big });
    await store.commit({ config: token });
    const quote = 1_375n * SOL;
    chain.addMarket({ mint: token.mint, quoteMint: WSOL, decimals: 6, quoteDecimals: 9, venue: "POOL", pool: "sim-pool", reserves: { quote, base: quote * 1_000n, feeBps: 0, lpSupply: 10n ** 12n }, tapePpm: [2_900, 4_200, 2_700, 3_300, 4_600, 3_100, 2_800], tapeOrder: 4n * SOL, referencePrice: { quote: 1n, base: 1_000n }, lock: "BURN", tokenAccountOpen: false });
    chain.tick(token.mint);
    const ctx = { store, chain, policy, owner: "w1" };
    for (let i = 0; i < 3; i++) {
      const q = await chain.quoteBuy(token.mint, policy.regime.referenceOrder);
      await recordObservation(ctx, { mint: token.mint, pool: "sim-pool", order: policy.regime.referenceOrder, impactPpm: q!.impactPpm, source: "sim" });
      chain.advanceTime(61_000);
    }
    await recordFees(ctx, { mint: token.mint, key: "p1", amount: 100n * SOL, source: "UNDIVIDED", bigDamMint: big.mint });
    await recordFees(ctx, { mint: token.mint, key: "p1", amount: 100n * SOL, source: "UNDIVIDED", bigDamMint: big.mint });

    for (let round = 0; round < 12; round++) {
      // Two workers every time; the lease lets one in.
      const reports = await Promise.all([advance(ctx, token.mint), advance({ ...ctx, owner: "w2" }, token.mint)]);
      expect(reports.filter((r) => r.locked).length).toBeLessThanOrEqual(1);
      chain.advanceTime(61_000);
      chain.tick(token.mint);
    }
    const events = await store.events(token.mint);
    const ledger = projectLedger(token.mint, events);
    expect([ledger.buyback.allocated, ledger.liquidity.allocated, ledger.reservoir]).toEqual([20n * SOL, 52n * SOL, 8n * SOL]);
    expect(events.filter((e) => e.kind === "BUYBACK_FILLED")).toHaveLength(5);
    expect(events.filter((e) => e.kind === "BUYBACK_WAITED")).toHaveLength(2);
    expect(ledger.sections).toHaveLength(1);
    expect(reconcile(ledger).ok).toBe(true);
    expect(chain.landed(token.mint, "BUY")).toBe(5);
    expect(chain.landed(token.mint, "LP_DEPOSIT")).toBe(1);
    expect(projectLedger(big.mint, await store.events(big.mint)).bigDamReceived).toBe(20n * SOL);
    expect(chain.landed(token.mint, "LP_LOCK")).toBe(1);
    expect(SIM_AMM_PROGRAM).toBe("sim-amm");
  });
});

describe("coins from before DAM", () => {
  const seed = async (mint: string, symbol: string, vault: string) => {
    await t.db.token.create({ data: { mint, name: symbol, symbol, decimals: 6, tokenProgram: "Token", supply: bigToDec(10n ** 15n), venue: "PUMP_BONDING_CURVE", validatedAt: new Date(START) } });
    const campaign = await t.db.campaign.create({ data: { mint, creatorWallet: `Creator-${symbol}`, state: "READY", creatorEvidence: {}, riskDisclosureVersion: "test", createdAt: new Date(START) } });
    await t.db.campaignVault.create({ data: { campaignId: campaign.id, address: vault, custody: "CUSTODIAL_ISOLATED_SIGNER", signerKeyId: `key-${symbol}` } });
    return campaign;
  };

  it("shows a 70/30 coin as it is, from the existing tables, without writing anything", async () => {
    const main = await seed("MainMint", "IGLOO", "MainVault");
    const coin = await seed("CoinMint", "OLD", "CoinVault");
    // One Pump payout that paid both vaults: 7 SOL to the coin, 3 SOL to the central vault.
    await t.db.feeDeposit.createMany({
      data: [
        { campaignId: coin.id, signature: "PAYOUT1", source: "VERIFIED_CREATOR_FEE", amountLamports: 7n * SOL, slot: 1n, commitment: "FINALIZED" },
        { campaignId: main.id, signature: "PAYOUT1", source: "VERIFIED_CREATOR_FEE", amountLamports: 3n * SOL, slot: 1n, commitment: "FINALIZED" },
      ],
    });
    const round = await t.db.distributionRound.create({ data: { campaignId: coin.id, number: 1, status: "COMPLETED", trigger: "TEST", availableLamports: 7n * SOL, budgetLamports: 6n * SOL, selectionAlgorithm: "igloo-fracture-v1", completedAt: new Date(START + 60_000) } });
    await t.db.swapExecution.create({ data: { campaignId: coin.id, roundId: round.id, adapter: "pump", inputLamports: 6n * SOL, expectedOut: bigToDec(600n), minOut: bigToDec(590n), slippageBps: 100, quoteFetchedAt: new Date(START), routeSummary: {}, status: "CONFIRMED", signature: "SWAPSIG" } });
    await t.db.blockchainTransaction.create({ data: { signature: "BURNSIG", campaignId: coin.id, roundId: round.id, kind: "BURN", status: "FINALIZED" } });
    await appendLedger(t.db, [
      { campaignId: coin.id, type: "DEPOSIT", asset: "SOL", amount: 7n * SOL, signature: "PAYOUT1", idempotencyKey: `deposit:${coin.id}:PAYOUT1` },
      { campaignId: main.id, type: "DEPOSIT", asset: "SOL", amount: 3n * SOL, signature: "PAYOUT1", idempotencyKey: `deposit:${main.id}:PAYOUT1` },
      { campaignId: coin.id, type: "NETWORK_FEE", asset: "SOL", amount: -5_000n, signature: "COLLECT1", idempotencyKey: "fee:COLLECT1" },
      { campaignId: coin.id, roundId: round.id, type: "SWAP_SOL_OUT", asset: "SOL", amount: -6n * SOL, signature: "SWAPSIG", idempotencyKey: "swap-out:1" },
      { campaignId: coin.id, roundId: round.id, type: "NETWORK_FEE", asset: "SOL", amount: -7_000n, signature: "SWAPSIG", idempotencyKey: "swap-fee:1" },
      { campaignId: coin.id, roundId: round.id, type: "SWAP_TOKEN_IN", asset: "TOKEN", amount: 600n, signature: "SWAPSIG", idempotencyKey: "swap-in:1" },
      { campaignId: coin.id, roundId: round.id, type: "TOKEN_BURN", asset: "TOKEN", amount: -300n, signature: "BURNSIG", idempotencyKey: "burn:1" },
    ]);
    const before = await t.db.ledgerEntry.count();

    const legacy = new LegacyDamSource({
      db: t.db,
      network: "mainnet-beta",
      mainMint: "MainMint",
      hidden: async () => [],
      readSplit: async (mint) => (mint === "CoinMint" ? { shareholders: [{ address: "CoinVault", shareBps: 7_000 }, { address: "MainVault", shareBps: 3_000 }], final: true } : mint === "MainMint" ? { shareholders: [{ address: "MainVault", shareBps: 10_000 }], final: true } : null),
    });
    const composite = new CompositeDamStore(store, legacy);
    const reader = createReader(composite, { executionEnabled: false });

    const list = await reader.list();
    const old = list.find((d) => d.mint === "CoinMint")!;
    expect(old).toMatchObject({ engine: "IGLOO_LEGACY", simulated: false, network: "mainnet-beta", legacyBlocks: 1, sections: 0 });
    expect(old.split).toMatchObject({ status: "LEGACY_SPLIT", figures: "70/30", label: "Legacy split" });
    expect(list.find((d) => d.mint === "MainMint")).toMatchObject({ isBigDam: true });

    const detail = (await reader.detail("CoinMint"))!;
    expect(detail.ledger.received).toBe((7n * SOL).toString());
    expect(detail.ledger.legacy).toEqual({ blocks: 1, spent: (6n * SOL).toString(), tokens: "600", burned: "300", costs: "12000" });
    // What the vault should still hold: 7 SOL in, 6 SOL and 12,000 lamports out.
    expect(detail.reconciliation).toMatchObject({ ok: true, difference: "0" });
    expect(detail.reconciliation.expected).toEqual({ quote: (SOL - 12_000n).toString(), tokens: "300", lp: "0" });

    const block = (await reader.receipt("CoinMint", "legacy-1"))!;
    expect(block).toMatchObject({ status: "CONFIRMED", signature: "SWAPSIG", network: "mainnet-beta", kind: "LEGACY_BLOCK" });

    const big = await reader.bigDam();
    expect(big.dam!.mint).toBe("MainMint");
    expect(big.contributors).toMatchObject([{ mint: "CoinMint", symbol: "OLD", amount: (3n * SOL).toString() }]);
    expect(big.contributors[0]!.split.figures).toBe("70/30");

    // The runner leaves these vaults to Igloo, and reading them wrote nothing.
    const chain = new SimChain(START);
    const report = await advance({ store: composite, chain, policy: simPolicy(), owner: "w" }, "CoinMint");
    expect(report.waiting[0]!.code).toBe("LEGACY_ENGINE");
    expect(await t.db.ledgerEntry.count()).toBe(before);
    expect(await t.db.damEvent.count()).toBe(0);
    expect(await t.db.damConfig.count()).toBe(0);
  });

  it("says Unverified when the chain cannot be read and Incomplete when the split is not final", async () => {
    await seed("A", "AAA", "VaultA");
    await seed("B", "BBB", "VaultB");
    const legacy = new LegacyDamSource({ db: t.db, network: "devnet", mainMint: null, hidden: async () => ["B"], readSplit: async (mint) => (mint === "B" ? { shareholders: [{ address: "Creator-BBB", shareBps: 10_000 }], final: false } : Promise.reject(new Error("RPC down"))) });
    const configs = await legacy.listConfigs();
    expect(configs.find((c) => c.mint === "A")!.split.status).toBe("UNVERIFIED");
    expect(configs.find((c) => c.mint === "B")).toMatchObject({ stage: "FEE_SETUP_INCOMPLETE", listed: false });
    const reader = createReader(new CompositeDamStore(store, legacy), { executionEnabled: false });
    expect((await reader.list()).map((d) => d.mint)).toEqual(["A"]);
  });
});
