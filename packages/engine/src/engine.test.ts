/**
 * End-to-end engine tests: real PostgreSQL (embedded), real SPL Token program execution
 * (LiteSVM), the production signing core, validators and ledger.
 *
 * Two things are fixtures and are labeled as such:
 *   - the liquidity venue (WrapFixtureAdapter — "buys" wSOL 1:1; no AMM exists in the local VM),
 *   - Pump program state (returned by a stub; the Pump program cannot run in the local VM).
 */
import { SigningCore, readTokenBalances, type PumpState, type SigningAuditEntry } from "@holderflow/blockchain";
import { LiteSvmChainReader, MEMO_PROGRAM_ID, MemoryKeyStore, MemorySpendLog, PUMP_STATE_NOT_PUMP, WrapFixtureAdapter, createTestMint, sendTestTransaction } from "@holderflow/blockchain/testing";
import { decToBig, ledgerBalance } from "@holderflow/database";
import { startTestDatabase, type TestDatabase } from "@holderflow/database/testing";
import { DEFAULT_CAMPAIGN_SETTINGS, type CampaignSettingsInput } from "@holderflow/types";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  MemoryEventPublisher,
  RegistrationError,
  applyCampaignAction,
  computeCampaignAnalytics,
  enrollRecipient,
  ingestSignature,
  optOutRecipient,
  pollVault,
  refundToCreator,
  registerCampaign,
  runCampaignRound,
  silentLogger,
  snapshotRecipientBalances,
  walletEligibility,
  type EngineContext,
} from "./index";

const SOL = 1_000_000_000n;
const MINT = NATIVE_MINT.toBase58();

class SimulatedCrash extends Error {}

let database: TestDatabase;

interface World {
  ctx: EngineContext;
  reader: LiteSvmChainReader;
  adapter: WrapFixtureAdapter;
  events: MemoryEventPublisher;
  audit: SigningAuditEntry[];
  creator: Keypair;
  clock: { ms: number };
  blocks: string[];
  crashAt: { name: string | null };
  hooks: Map<string, () => Promise<void>>;
}

const settings = (overrides: Partial<CampaignSettingsInput> = {}): CampaignSettingsInput => ({
  ...DEFAULT_CAMPAIGN_SETTINGS,
  maxRecipientsPerRound: 50,
  intervalSeconds: 60,
  eligibility: { minTransactionCount: 0, minWalletAgeDays: 0, activeWithinDays: 0 },
  ...overrides,
});

function world(): World {
  const clock = { ms: Date.parse("2026-11-28T12:00:00Z") };
  const reader = new LiteSvmChainReader(() => clock.ms);
  const events = new MemoryEventPublisher();
  const audit: SigningAuditEntry[] = [];
  const creator = Keypair.generate();
  const blocks: string[] = [];
  const crashAt: World["crashAt"] = { name: null };
  const hooks = new Map<string, () => Promise<void>>();
  const signer = new SigningCore({
    reader,
    keys: new MemoryKeyStore(),
    spendLog: new MemorySpendLog(),
    limits: { maxLamportsPerTransaction: 2n * SOL, maxLamportsPerDay: 20n * SOL, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, allowedVenuePrograms: new Set([MEMO_PROGRAM_ID.toBase58()]) },
    killSwitch: () => false,
    audit: (entry) => void audit.push(entry),
    now: () => clock.ms,
  });
  const sleep = async () => reader.advanceBlocks(200);
  const adapter = new WrapFixtureAdapter({ reader, signer, sleep }, () => clock.ms);
  // FIXTURE: Pump state for the test token, with `creator` as the creator of record.
  const pump: PumpState = { ...PUMP_STATE_NOT_PUMP, venue: "PUMP_BONDING_CURVE", bondingCurve: "FixtureCurve", quoteIsSol: true, creator: creator.publicKey.toBase58() };
  const ctx: EngineContext = {
    db: database.db,
    reader,
    signer,
    adapters: [adapter],
    events,
    limits: { ...DEFAULT_LIMITS, operationalReserveLamports: SOL / 50n, globalMaxRoundLamports: SOL, globalMaxDailyLamports: 5n * SOL, maxSlippageBps: 300n, maxPriceImpactBps: 500n, maxPriorityFeeMicroLamports: 200_000n },
    network: "localnet",
    executionBlocks: async () => blocks as never,
    readPumpState: async () => pump,
    now: () => new Date(clock.ms),
    sleep,
    logger: silentLogger,
    checkpoint: async (name) => {
      await hooks.get(name)?.();
      if (crashAt.name === name) {
        crashAt.name = null;
        throw new SimulatedCrash(name);
      }
    },
  };
  return { ctx, reader, adapter, events, audit, creator, clock, blocks, crashAt, hooks };
}

async function register(w: World, overrides: Partial<CampaignSettingsInput> = {}) {
  const result = await registerCampaign(w.ctx, { mint: MINT, creatorWallet: w.creator.publicKey.toBase58(), settings: settings(overrides), riskDisclosureVersion: "test" });
  return { ...result, vault: new PublicKey(result.vaultAddress) };
}

async function enroll(w: World, count: number): Promise<string[]> {
  const wallets = Array.from({ length: count }, () => Keypair.generate().publicKey.toBase58());
  for (const address of wallets) await enrollRecipient(w.ctx, { address, signedMessage: "test consent", signature: "test" });
  return wallets;
}

async function fund(w: World, vault: PublicKey, lamports: bigint): Promise<string> {
  const funder = Keypair.generate();
  w.reader.svm.airdrop(funder.publicKey, lamports + SOL);
  return sendTestTransaction(w.reader, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: vault, lamports })]);
}

const wsolBalances = (w: World, wallets: string[]) => readTokenBalances(w.reader, NATIVE_MINT, TOKEN_PROGRAM_ID, wallets);
const run = (w: World, campaignId: string, jobId = `job-${Math.random()}`, trigger: "DEPOSIT" | "MANUAL" = "DEPOSIT") => runCampaignRound(w.ctx, campaignId, { trigger, jobId });
const refund = (w: World, campaignId: string, trigger: "CLOSE" | "SCHEDULE" | "MANUAL" = "CLOSE") => refundToCreator(w.ctx, campaignId, { trigger, jobId: `refund-${Math.random()}` });
const closeAs = (w: World, campaignId: string) => applyCampaignAction(w.ctx, campaignId, "close", { wallet: w.creator.publicKey.toBase58(), role: "CREATOR" });
const stateOf = async (campaignId: string) => (await database.db.campaign.findUniqueOrThrow({ where: { id: campaignId } })).state;

/** The books must equal the chain exactly: every lamport and every token unit is accounted for. */
async function expectBooksMatchChain(w: World, campaignId: string, vault: PublicKey) {
  const book = await ledgerBalance(database.db, campaignId);
  expect(await w.reader.getBalance(vault)).toBe(book.sol);
  expect((await wsolBalances(w, [vault.toBase58()])).get(vault.toBase58())).toBe(book.token);
}

beforeAll(async () => {
  database = await startTestDatabase();
}, 120_000);

afterAll(async () => {
  await database?.stop();
});

beforeEach(async () => {
  await database.reset();
});

describe("registration", () => {
  it("creates a campaign with a dedicated vault for the verified creator", async () => {
    const w = world();
    const { campaignId, vaultAddress, evidence } = await register(w);
    expect(evidence).toMatchObject({ verified: true, kind: "PUMP_CREATOR" });
    const campaign = await database.db.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { vault: true, settings: true, transitions: true } });
    expect(campaign.state).toBe("AWAITING_FUNDS");
    expect(campaign.vault).toMatchObject({ address: vaultAddress, custody: "CUSTODIAL_ISOLATED_SIGNER" });
    expect(campaign.settings?.minRoundLamports).toBe(50_000_000n);
    expect(campaign.transitions.map((t) => t.toState)).toEqual(["VERIFYING", "AWAITING_FUNDS"]);
    expect(w.events.events.map((e) => e.type)).toContain("campaign.registered");
    expect(await database.db.auditLog.count({ where: { action: "CAMPAIGN_REGISTERED" } })).toBe(1);
  });

  it("rejects a wallet that is not the creator of record, even though it could sign messages", async () => {
    const w = world();
    const impostor = Keypair.generate().publicKey.toBase58();
    await expect(registerCampaign(w.ctx, { mint: MINT, creatorWallet: impostor, settings: settings(), riskDisclosureVersion: "test" })).rejects.toMatchObject({ code: "CREATOR_NOT_VERIFIED" });
    expect(await database.db.campaign.count()).toBe(0);
  });

  it("rejects duplicates, unsupported mints and settings beyond operator ceilings", async () => {
    const w = world();
    await register(w);
    await expect(register(w)).rejects.toMatchObject({ code: "ALREADY_REGISTERED" });

    const frozen = await createTestMint(w.reader, { freezeAuthority: true });
    await expect(registerCampaign(w.ctx, { mint: frozen.mint.toBase58(), creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" })).rejects.toMatchObject({ code: "UNSUPPORTED_TOKEN" });

    const w2 = world();
    await database.reset();
    await expect(register(w2, { maxRoundSol: "50", maxDailySol: "50" })).rejects.toBeInstanceOf(RegistrationError);
  });
});

describe("deposits", () => {
  it("records a finalized deposit once, however often it is reported", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    const signature = await fund(w, vault, SOL);
    expect((await ingestSignature(w.ctx, signature)).recorded).toHaveLength(1);
    expect((await ingestSignature(w.ctx, signature)).recorded).toHaveLength(0); // duplicate webhook
    expect(await pollVault(w.ctx, campaignId)).toBe(0); // overlapping RPC reconciliation
    expect(await database.db.feeDeposit.count()).toBe(1);
    expect((await ledgerBalance(database.db, campaignId)).sol).toBe(SOL);
    expect(await stateOf(campaignId)).toBe("READY");
    const deposit = await database.db.feeDeposit.findFirstOrThrow();
    expect(deposit).toMatchObject({ source: "DIRECT_DEPOSIT", amountLamports: SOL, commitment: "FINALIZED" });
  });

  it("finds deposits through RPC reconciliation when no webhook arrived", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await fund(w, vault, SOL / 4n);
    await fund(w, vault, SOL / 4n);
    expect(await pollVault(w.ctx, campaignId)).toBe(2);
    expect(await pollVault(w.ctx, campaignId)).toBe(0);
    expect((await ledgerBalance(database.db, campaignId)).sol).toBe(SOL / 2n);
  });

  it("ignores signatures that do not exist", async () => {
    const w = world();
    await register(w);
    expect(await ingestSignature(w.ctx, "5".repeat(88))).toEqual({ found: false, recorded: [] });
  });
});

describe("distribution rounds", () => {
  it("runs a full round: purchase → auditable selection → transfers → reconciled books", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    const wallets = await enroll(w, 12);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));

    const result = await run(w, campaignId);
    expect(result).toMatchObject({ outcome: "COMPLETED", recipients: 12 });

    const round = await database.db.distributionRound.findFirstOrThrow({ where: { campaignId }, include: { recipients: true, swap: true } });
    const amount = decToBig(round.amountPerRecipient)!;
    expect(round).toMatchObject({ status: "COMPLETED", number: 1, confirmedRecipients: 12, selectionAlgorithm: "hf-select-v1" });
    expect(round.swap).toMatchObject({ status: "CONFIRMED", adapter: "TEST-FIXTURE-wrap-sol" });
    expect(round.selectionSeed).toMatch(/^[0-9a-f]{64}$/);
    expect(round.recipients.every((r) => r.status === "CONFIRMED" && r.signature)).toBe(true);

    // Chain truth: every recipient holds exactly the planned amount.
    expect([...(await wsolBalances(w, wallets)).values()].every((b) => b === amount)).toBe(true);
    // Each drop is worth at least the campaign minimum.
    expect(amount).toBeGreaterThanOrEqual(2_000_000n);
    await expectBooksMatchChain(w, campaignId, vault);

    expect(await stateOf(campaignId)).toBe("READY");
    expect(w.events.events.map((e) => e.type)).toEqual(expect.arrayContaining(["round.started", "swap.confirmed", "distribution.confirmed", "round.completed"]));
    const history = await database.db.campaignStateTransition.findMany({ where: { campaignId }, orderBy: { createdAt: "asc" } });
    expect(history.map((t) => t.toState)).toEqual(expect.arrayContaining(["QUOTING", "PURCHASING", "PURCHASE_CONFIRMED", "SELECTING_RECIPIENTS", "DISTRIBUTING", "RECONCILING", "COMPLETED"]));
  });

  it("never pays the same wallet twice across rounds, and never pays holders or non-enrolled wallets", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    const first = await enroll(w, 5);
    await ingestSignature(w.ctx, await fund(w, vault, 2n * SOL));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 5 });
    const paid = new Map(await wsolBalances(w, first));

    const second = await enroll(w, 4);
    const outsider = Keypair.generate().publicKey.toBase58();
    w.clock.ms += 120_000;
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 4 });

    expect(await wsolBalances(w, first)).toEqual(paid); // unchanged
    expect([...(await wsolBalances(w, second)).values()].every((b) => b > 0n)).toBe(true);
    expect((await wsolBalances(w, [outsider])).get(outsider)).toBe(0n);
    expect(await database.db.distributionRecipient.count({ where: { campaignId } })).toBe(9);
    await expectBooksMatchChain(w, campaignId, vault);

    // Nobody left to reach: the next attempt defers instead of spending.
    w.clock.ms += 120_000;
    const sentBefore = w.reader.sent.length;
    expect(await run(w, campaignId)).toMatchObject({ outcome: "DEFERRED", reason: "NO_ELIGIBLE_RECIPIENTS" });
    expect(w.reader.sent.length).toBe(sentBefore);
  });

  it("defers when funds are below the minimum and spends nothing", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await enroll(w, 3);
    await ingestSignature(w.ctx, await fund(w, vault, SOL / 100n));
    expect(await stateOf(campaignId)).toBe("AWAITING_FUNDS");
    expect(await run(w, campaignId)).toMatchObject({ outcome: "DEFERRED", reason: "BELOW_MINIMUM_BALANCE" });
    expect(await database.db.distributionRound.count()).toBe(0);
    expect(w.audit).toHaveLength(0);
  });

  it("respects the per-round spending limit and keeps the operational reserve", async () => {
    const w = world();
    const { campaignId, vault } = await register(w, { maxRoundSol: "0.1", maxDailySol: "0.12" });
    await enroll(w, 30);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    await run(w, campaignId);
    const spent = SOL - (await w.reader.getBalance(vault));
    expect(spent).toBeLessThanOrEqual(SOL / 10n);

    // Second round: what remains of the daily limit (0.12 − ~0.1) is below the 0.05 minimum round.
    await enroll(w, 30);
    w.clock.ms += 120_000;
    expect(await run(w, campaignId)).toMatchObject({ outcome: "DEFERRED", reason: "DAILY_LIMIT_REACHED" });
    expect(await w.reader.getBalance(vault)).toBeGreaterThan(SOL / 50n);
  });

  it("does nothing while execution is blocked by the operator", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await enroll(w, 3);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    w.blocks.push("GLOBAL_PAUSE");
    const sentBefore = w.reader.sent.length;
    expect(await run(w, campaignId)).toMatchObject({ outcome: "SKIPPED" });
    expect(w.reader.sent.length).toBe(sentBefore);
  });

  it("lets only one of several concurrent workers run a campaign", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    const wallets = await enroll(w, 6);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    const results = await Promise.all([run(w, campaignId, "a"), run(w, campaignId, "b"), run(w, campaignId, "c")]);
    expect(results.filter((r) => r.outcome === "COMPLETED")).toHaveLength(1);
    expect(results.filter((r) => r.outcome === "SKIPPED")).toHaveLength(2);
    expect(await database.db.distributionRound.count()).toBe(1);
    const amount = decToBig((await database.db.distributionRound.findFirstOrThrow()).amountPerRecipient)!;
    expect([...(await wsolBalances(w, wallets)).values()].every((b) => b === amount)).toBe(true);
  });

  it("drops a wallet that opts out between the eligibility snapshot and selection", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    const wallets = await enroll(w, 4);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    w.hooks.set("purchase:settled", async () => void (await optOutRecipient(w.ctx, { address: wallets[0]!, signedMessage: "opt out", signature: "test" })));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 3 });
    expect((await wsolBalances(w, [wallets[0]!])).get(wallets[0]!)).toBe(0n);
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("rejects a purchase whose price impact exceeds the campaign limit, without signing anything", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await enroll(w, 3);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    w.adapter.priceImpactBps = 2_000n;
    const result = await run(w, campaignId);
    expect(result.outcome).toBe("DEFERRED");
    expect(w.audit).toHaveLength(0);
    expect(await w.reader.getBalance(vault)).toBe(SOL);
    expect(await stateOf(campaignId)).toBe("READY");
    const round = await database.db.distributionRound.findFirstOrThrow();
    expect(round.status).toBe("FAILED");
    expect(round.error).toContain("PRICE_IMPACT_TOO_HIGH");
  });
});

describe("crash recovery without double-spending", () => {
  async function scenario(count = 12) {
    const w = world();
    const { campaignId, vault } = await register(w);
    const wallets = await enroll(w, count);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    return { w, campaignId, vault, wallets };
  }
  const swapsOnChain = (w: World, vault: PublicKey) => {
    const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, vault, true).toBase58();
    return w.reader.getSignaturesForAddress(new PublicKey(wsol), { limit: 100 });
  };
  async function expectExactlyOnce(w: World, campaignId: string, vault: PublicKey, wallets: string[]) {
    const round = await database.db.distributionRound.findFirstOrThrow({ where: { campaignId, status: "COMPLETED" } });
    const amount = decToBig(round.amountPerRecipient)!;
    expect([...(await wsolBalances(w, wallets)).values()]).toEqual(wallets.map(() => amount));
    await expectBooksMatchChain(w, campaignId, vault);
  }

  it("worker dies after the purchase was signed but before it was broadcast", async () => {
    const { w, campaignId, vault, wallets } = await scenario();
    w.crashAt.name = "purchase:signed";
    await expect(run(w, campaignId)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await stateOf(campaignId)).toBe("PURCHASING");
    expect(await w.reader.getBalance(vault)).toBe(SOL); // nothing left the vault

    // The next worker proves the old transaction can no longer land and releases the round…
    expect(await run(w, campaignId, "recovery")).toMatchObject({ outcome: "DEFERRED" });
    expect(await stateOf(campaignId)).toBe("READY");
    expect(await w.reader.getBalance(vault)).toBe(SOL);
    // …and the following scheduled run starts over from a fresh quote.
    w.clock.ms += 120_000;
    expect(await run(w, campaignId, "next")).toMatchObject({ outcome: "COMPLETED", recipients: 12 });
    const rounds = await database.db.distributionRound.findMany({ where: { campaignId }, orderBy: { number: "asc" } });
    expect(rounds.map((r) => r.status)).toEqual(["FAILED", "COMPLETED"]);
    expect(await database.db.blockchainTransaction.count({ where: { status: "EXPIRED" } })).toBe(1);
    await expectExactlyOnce(w, campaignId, vault, wallets);
  });

  it("worker dies after the purchase landed but before it was recorded", async () => {
    const { w, campaignId, vault, wallets } = await scenario();
    w.crashAt.name = "purchase:broadcast";
    await expect(run(w, campaignId)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await stateOf(campaignId)).toBe("PURCHASING");
    expect(await w.reader.getBalance(vault)).toBeLessThan(SOL); // the purchase did land

    expect(await run(w, campaignId, "recovery")).toMatchObject({ outcome: "COMPLETED", recipients: 12 });
    // Exactly one purchase exists on chain: the original was reconciled, not repeated.
    expect(await database.db.blockchainTransaction.count({ where: { kind: "SWAP" } })).toBe(1);
    expect(await database.db.distributionRound.count({ where: { campaignId } })).toBe(1);
    expect((await swapsOnChain(w, vault)).length).toBeGreaterThan(0);
    await expectExactlyOnce(w, campaignId, vault, wallets);
  });

  it("worker dies after a distribution batch landed but before it was recorded", async () => {
    const { w, campaignId, vault, wallets } = await scenario();
    w.crashAt.name = "distribution:broadcast";
    await expect(run(w, campaignId)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await stateOf(campaignId)).toBe("DISTRIBUTING");
    expect(await database.db.distributionRecipient.count({ where: { status: "SUBMITTED" } })).toBeGreaterThan(0);

    const sentBefore = w.reader.sent.length;
    expect(await run(w, campaignId, "recovery")).toMatchObject({ outcome: "COMPLETED", recipients: 12 });
    // Recovery only sent the batches that had never been sent.
    const batches = await database.db.blockchainTransaction.count({ where: { kind: "DISTRIBUTION_BATCH", status: "CONFIRMED" } });
    expect(w.reader.sent.length - sentBefore).toBe(batches - 1);
    await expectExactlyOnce(w, campaignId, vault, wallets);
  });

  it("worker dies after a batch was signed but before it was broadcast", async () => {
    const { w, campaignId, vault, wallets } = await scenario();
    w.crashAt.name = "distribution:signed";
    await expect(run(w, campaignId)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await run(w, campaignId, "recovery")).toMatchObject({ outcome: "COMPLETED", recipients: 12 });
    expect(await database.db.blockchainTransaction.count({ where: { kind: "DISTRIBUTION_BATCH", status: "EXPIRED" } })).toBe(1);
    await expectExactlyOnce(w, campaignId, vault, wallets);
  });

  it("RPC times out after broadcasting a batch: reconciled from the signature, never resent", async () => {
    const { w, campaignId, vault, wallets } = await scenario();
    w.hooks.set("purchase:settled", async () => void (w.reader.timeoutAfterNextSend = true));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 12 });
    await expectExactlyOnce(w, campaignId, vault, wallets);
  });

  it("a lost broadcast expires and is rebuilt with a fresh blockhash", async () => {
    const { w, campaignId, vault, wallets } = await scenario();
    w.hooks.set("purchase:settled", async () => void (w.reader.dropNextSend = true));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 12 });
    expect(await database.db.blockchainTransaction.count({ where: { status: "EXPIRED" } })).toBe(1);
    await expectExactlyOnce(w, campaignId, vault, wallets);
  });

  it("stops and flags the campaign when the chain holds less than the books say", async () => {
    const { w, campaignId } = await scenario(4);
    // Simulate missing funds: the ledger claims a deposit that never happened.
    await database.db.ledgerEntry.create({ data: { campaignId, type: "DEPOSIT", asset: "SOL", amount: (5n * SOL).toString(), idempotencyKey: "phantom" } });
    const result = await run(w, campaignId);
    expect(result).toMatchObject({ outcome: "FAILED" });
    expect(await stateOf(campaignId)).toBe("FAILED");
    expect(await database.db.auditLog.count({ where: { action: "RECONCILIATION_DISCREPANCY" } })).toBe(1);
    // A failed campaign does not run again on its own.
    expect(await run(w, campaignId, "again")).toMatchObject({ outcome: "SKIPPED" });
  });
});

describe("creator controls", () => {
  it("pauses, blocks execution while paused, and resumes — with an audit trail", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await enroll(w, 3);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    const creator = { wallet: w.creator.publicKey.toBase58(), role: "CREATOR" as const };

    expect(await applyCampaignAction(w.ctx, campaignId, "pause", creator)).toEqual({ state: "PAUSED", pauseRequested: true });
    expect(await run(w, campaignId)).toMatchObject({ outcome: "SKIPPED" });
    expect(await w.reader.getBalance(vault)).toBe(SOL);

    expect(await applyCampaignAction(w.ctx, campaignId, "resume", creator)).toEqual({ state: "AWAITING_FUNDS", pauseRequested: false });
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 3 });
    expect((await database.db.auditLog.findMany({ where: { targetId: campaignId }, orderBy: { createdAt: "asc" } })).map((a) => a.action)).toEqual(["CAMPAIGN_REGISTERED", "CAMPAIGN_PAUSE", "CAMPAIGN_RESUME"]);
  });

  it("only lets the creator control the campaign; operators may pause but not resume or close", async () => {
    const w = world();
    const { campaignId } = await register(w);
    const stranger = { wallet: Keypair.generate().publicKey.toBase58(), role: "CREATOR" as const };
    await expect(applyCampaignAction(w.ctx, campaignId, "pause", stranger)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const operator = { wallet: "Operator", role: "OPERATOR" as const };
    expect((await applyCampaignAction(w.ctx, campaignId, "pause", operator)).state).toBe("PAUSED");
    await expect(applyCampaignAction(w.ctx, campaignId, "resume", operator)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(applyCampaignAction(w.ctx, campaignId, "close", operator)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("recipient consent and transparency", () => {
  it("explains exactly why a wallet is or is not eligible", async () => {
    const w = world();
    const { vault } = await register(w);
    const [enrolled] = await enroll(w, 1);
    const stranger = Keypair.generate().publicKey.toBase58();
    expect((await walletEligibility(w.ctx, enrolled!)).campaigns[0]).toMatchObject({ eligible: true, reasons: [] });
    const notEnrolled = await walletEligibility(w.ctx, stranger);
    expect(notEnrolled.enrolled).toBe(false);
    expect(notEnrolled.campaigns[0]?.reasons.map((r) => r.code)).toContain("NOT_ENROLLED");
    await enrollRecipient(w.ctx, { address: vault.toBase58(), signedMessage: "x", signature: "x" });
    expect((await walletEligibility(w.ctx, vault.toBase58())).campaigns[0]?.reasons.map((r) => r.code)).toContain("VAULT_OR_TREASURY");
  });

  it("stops distributions immediately after opt-out", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    const wallets = await enroll(w, 2);
    await optOutRecipient(w.ctx, { address: wallets[1]!, signedMessage: "opt out", signature: "test" });
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 1 });
    expect((await wsolBalances(w, [wallets[1]!])).get(wallets[1]!)).toBe(0n);
  });
});

describe("analytics from recorded data", () => {
  it("reports reach, spend and retention, and leaves unknowns as null", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await enroll(w, 6);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    await run(w, campaignId);

    const early = await computeCampaignAnalytics(w.ctx, campaignId);
    expect(early.walletsReached).toBe(6);
    expect(early.retention["24h"]).toMatchObject({ observed: 0, notYetDue: 6, rateBps: null });
    expect(early.distributionValueUsdMicros).toBeNull(); // no price observation recorded → not invented
    expect(early.solReceivedLamports).toMatchObject({ total: SOL.toString(), directDeposit: SOL.toString(), verifiedCreatorFee: "0" });

    w.clock.ms += 25 * 3_600_000;
    expect(await snapshotRecipientBalances(w.ctx, campaignId)).toBe(6);
    const later = await computeCampaignAnalytics(w.ctx, campaignId);
    expect(later.retention["24h"]).toMatchObject({ observed: 6, retained: 6, rateBps: "10000" });
    expect(later.retention["7d"]).toMatchObject({ observed: 0, notYetDue: 6, rateBps: null });
    expect(later.retentionBps).toBe("10000");
    expect(BigInt(later.costPerRecipientLamports!)).toBe(BigInt(later.solSpentLamports.total) / 6n);
    expect(later.rounds).toEqual({ completed: 1, failed: 0, total: 1 });
    expect(later.completionRateBps).toBe("10000");
    expect(await database.db.analyticsSnapshot.count({ where: { campaignId } })).toBe(2);
  });
});

describe("closing a campaign returns its funds to the creator", () => {
  const creatorOf = (w: World) => w.creator.publicKey;
  const refundTxs = (campaignId: string) => database.db.blockchainTransaction.findMany({ where: { campaignId, kind: "REFUND" }, orderBy: { createdAt: "asc" } });

  it("sends an unused deposit back and leaves the vault and the books at exactly zero", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await ingestSignature(w.ctx, await fund(w, vault, 3n * SOL));
    await closeAs(w, campaignId);

    const result = await refund(w, campaignId);
    expect(result).toMatchObject({ outcome: "REFUNDED", tokens: 0n });
    const fee = 3n * SOL - (await w.reader.getBalance(creatorOf(w)));
    expect(fee).toBeGreaterThan(0n);
    expect(fee).toBeLessThan(10_000n);
    expect(await w.reader.getBalance(vault)).toBe(0n);
    expect(await ledgerBalance(database.db, campaignId)).toEqual({ sol: 0n, token: 0n });
    expect(await refundTxs(campaignId)).toMatchObject([{ status: "CONFIRMED", roundId: null }]);
    expect(await database.db.auditLog.count({ where: { targetId: campaignId, action: "CAMPAIGN_REFUNDED" } })).toBe(1);
    expect(w.events.events.filter((e) => e.type === "refund.confirmed")).toHaveLength(1);
    // Running it again finds nothing and sends nothing.
    const sent = w.reader.sent.length;
    expect(await refund(w, campaignId)).toEqual({ outcome: "NOTHING_TO_REFUND" });
    expect(w.reader.sent).toHaveLength(sent);
  });

  it("returns leftover tokens and the reserve after rounds have run, and the books still match the chain", async () => {
    const w = world();
    const { campaignId, vault } = await register(w, { maxRoundSol: "0.3" });
    await enroll(w, 7);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED" });
    const vaultAta = getAssociatedTokenAddressSync(NATIVE_MINT, vault, true);
    // Whatever the round bought but did not hand out (rounding remainder) is still in the vault.
    const before = (await wsolBalances(w, [vault.toBase58()])).get(vault.toBase58()) ?? 0n;
    await closeAs(w, campaignId);

    const result = await refund(w, campaignId);
    expect(result).toMatchObject({ outcome: "REFUNDED", tokens: before });
    expect(await w.reader.getAccount(vaultAta)).toBeNull();
    expect(await w.reader.getBalance(vault)).toBe(0n);
    expect((await wsolBalances(w, [creatorOf(w).toBase58()])).get(creatorOf(w).toBase58())).toBe(before);
    expect(await ledgerBalance(database.db, campaignId)).toEqual({ sol: 0n, token: 0n });
    const txs = await refundTxs(campaignId);
    expect(txs.every((t) => t.status === "CONFIRMED")).toBe(true);
    // Everything the creator did not spend on purchases, fees and rent came back.
    const ledger = await database.db.ledgerEntry.findMany({ where: { campaignId, type: "WITHDRAWAL", asset: "SOL" } });
    expect(ledger.reduce((sum, e) => sum - decToBig(e.amount), 0n)).toBe(await w.reader.getBalance(creatorOf(w)));
  });

  it("does nothing while the campaign is still open", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    expect(await refund(w, campaignId)).toMatchObject({ outcome: "SKIPPED" });
    expect(await w.reader.getBalance(vault)).toBe(SOL);
  });

  it("sweeps SOL that arrives after closing, but not dust that is not worth a fee", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await closeAs(w, campaignId);
    expect(await refund(w, campaignId)).toEqual({ outcome: "NOTHING_TO_REFUND" });

    await ingestSignature(w.ctx, await fund(w, vault, 1_000_000n)); // 0.001 SOL: below the automatic threshold
    expect(await refund(w, campaignId, "SCHEDULE")).toEqual({ outcome: "NOTHING_TO_REFUND" });
    await ingestSignature(w.ctx, await fund(w, vault, SOL / 2n)); // creator fees keep flowing in
    expect(await refund(w, campaignId, "SCHEDULE")).toMatchObject({ outcome: "REFUNDED" });
    expect(await w.reader.getBalance(vault)).toBe(0n);
    expect(await ledgerBalance(database.db, campaignId)).toEqual({ sol: 0n, token: 0n });
    // The creator can also ask for dust explicitly.
    await ingestSignature(w.ctx, await fund(w, vault, 1_000_000n));
    expect(await refund(w, campaignId, "MANUAL")).toMatchObject({ outcome: "REFUNDED" });
    expect(await w.reader.getBalance(vault)).toBe(0n);
  });

  it("is not trapped by an operator pause, but respects a deployment that may not sign at all", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    await closeAs(w, campaignId);
    w.blocks.push("EXECUTION_DISABLED");
    expect(await refund(w, campaignId)).toMatchObject({ outcome: "SKIPPED" });
    expect(await w.reader.getBalance(vault)).toBe(SOL);
    w.blocks.length = 0;
    w.blocks.push("GLOBAL_PAUSE", "SWAPS_DISABLED");
    expect(await refund(w, campaignId)).toMatchObject({ outcome: "REFUNDED" });
  });

  it("never pays twice when the process dies between signing and broadcasting", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await ingestSignature(w.ctx, await fund(w, vault, 2n * SOL));
    await closeAs(w, campaignId);
    w.crashAt.name = "refund:signed";
    await expect(refund(w, campaignId)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await refundTxs(campaignId)).toMatchObject([{ status: "SUBMITTED" }]);
    expect(await w.reader.getBalance(vault)).toBe(2n * SOL);

    // The signed transaction may still land until its blockhash expires: wait, do not resend.
    expect(await refund(w, campaignId)).toMatchObject({ outcome: "PENDING" });
    expect(await w.reader.getBalance(vault)).toBe(2n * SOL);
    w.reader.advanceBlocks(200);
    expect(await refund(w, campaignId)).toMatchObject({ outcome: "REFUNDED" });
    expect((await refundTxs(campaignId)).map((t) => t.status)).toEqual(["EXPIRED", "CONFIRMED"]);
    expect(await w.reader.getBalance(vault)).toBe(0n);
    expect(await ledgerBalance(database.db, campaignId)).toEqual({ sol: 0n, token: 0n });
  });

  it("books a refund whose confirmation was lost instead of sending it again", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await ingestSignature(w.ctx, await fund(w, vault, 2n * SOL));
    await closeAs(w, campaignId);
    // The transaction lands, but the process dies before it can record that.
    w.crashAt.name = "refund:settled";
    w.hooks.set("refund:signed", async () => void (w.reader.timeoutAfterNextSend = true));
    const first = await refund(w, campaignId).catch((error: unknown) => error);
    expect(first).toBeInstanceOf(SimulatedCrash);
    const received = await w.reader.getBalance(creatorOf(w));
    expect(received).toBeGreaterThan(SOL);

    const sent = w.reader.sent.length;
    expect(await refund(w, campaignId)).toEqual({ outcome: "NOTHING_TO_REFUND" });
    expect(w.reader.sent).toHaveLength(sent);
    expect(await w.reader.getBalance(creatorOf(w))).toBe(received);
    expect(await ledgerBalance(database.db, campaignId)).toEqual({ sol: 0n, token: 0n });
  });

  it("reports a lost broadcast as failed with nothing spent, and succeeds on the next attempt", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    await closeAs(w, campaignId);
    w.reader.dropNextSend = true;
    expect(await refund(w, campaignId)).toMatchObject({ outcome: "FAILED" });
    expect(await w.reader.getBalance(vault)).toBe(SOL);
    expect(await refund(w, campaignId)).toMatchObject({ outcome: "REFUNDED" });
    expect((await refundTxs(campaignId)).map((t) => t.status)).toEqual(["EXPIRED", "CONFIRMED"]);
  });

  it("lets the owner wind a campaign down — the money still goes to the creator — but not an operator", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    const admin = Keypair.generate().publicKey.toBase58();
    await expect(applyCampaignAction(w.ctx, campaignId, "close", { wallet: admin, role: "OPERATOR" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(applyCampaignAction(w.ctx, campaignId, "resume", { wallet: admin, role: "OWNER" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await applyCampaignAction(w.ctx, campaignId, "close", { wallet: admin, role: "OWNER" })).toMatchObject({ state: "CLOSED" });
    expect(await refund(w, campaignId)).toMatchObject({ outcome: "REFUNDED" });
    expect(await w.reader.getBalance(new PublicKey(admin))).toBe(0n);
    expect(await w.reader.getBalance(creatorOf(w))).toBeGreaterThan((SOL * 99n) / 100n);
  });

  it("runs with no daily limit when neither the creator nor the deployment sets one", async () => {
    const w = world();
    w.ctx.limits.globalMaxDailyLamports = null;
    const { campaignId, vault } = await register(w, { maxRoundSol: "0.5", maxDailySol: null, maxRecipientsPerRound: 5 });
    expect((await database.db.campaignSettings.findUniqueOrThrow({ where: { campaignId } })).maxDailyLamports).toBeNull();
    await enroll(w, 40);
    await ingestSignature(w.ctx, await fund(w, vault, 4n * SOL));
    let spentRounds = 0;
    for (let i = 0; i < 6; i++) {
      const result = await run(w, campaignId);
      if (result.outcome === "COMPLETED") spentRounds++;
      w.clock.ms += 61_000;
    }
    // Six rounds of up to 0.5 SOL in six minutes: far beyond what a 2 SOL daily limit would allow.
    expect(spentRounds).toBe(6);
    const spent = await database.db.ledgerEntry.aggregate({ where: { campaignId, type: "SWAP_SOL_OUT" }, _sum: { amount: true } });
    expect(-decToBig(spent._sum.amount!)).toBeGreaterThan(2n * SOL);
    await expectBooksMatchChain(w, campaignId, vault);
  });
});
