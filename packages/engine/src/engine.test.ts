/**
 * End-to-end engine tests: real PostgreSQL (embedded), real SPL Token program execution
 * (LiteSVM), the production signing core, validators and ledger.
 *
 * Two things are fixtures and are labeled as such:
 *   - the liquidity venue (WrapFixtureAdapter — "buys" wSOL 1:1; no AMM exists in the local VM),
 *   - Pump program state (returned by a stub; the Pump program cannot run in the local VM).
 */
import { SigningCore, readTokenBalances, type ConvertQuote, type PairConvertRequest, type PairConverter, type PumpState, type SigningAuditEntry } from "@holderflow/blockchain";
import { RECORDED_PAIRS, recordedPairAccounts, recordedPairList, FixtureFeeSource, FixturePairConverter, FixturePairVenue, LiteSvmChainReader, MEMO_PROGRAM_ID, MemoryKeyStore, MemorySpendLog, PUMP_STATE_NOT_PUMP, WrapFixtureAdapter, createTestMint, sendTestTransaction, withFixtureFeeCollection, withFixturePairSwap } from "@holderflow/blockchain/testing";
import { appendLedger, appendQuoteLedger, bigToDec, decToBig, ledgerBalance, quoteBalance, quoteBalances, quoteTotals, tokensBurned } from "@holderflow/database";
import { startTestDatabase, type TestDatabase } from "@holderflow/database/testing";
import { DEFAULT_CAMPAIGN_SETTINGS, type CampaignSettingsInput } from "@holderflow/types";
import { ACCOUNT_SIZE, NATIVE_MINT, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeAccount3Instruction, createSyncNativeInstruction, createTransferCheckedInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_LIMITS,
  MIN_FEE_COLLECTION_LAMPORTS,
  PAIR_SOL_FLOOR_LAMPORTS,
  PAIR_SOL_TARGET_LAMPORTS,
  MemoryEventPublisher,
  RegistrationError,
  applyCampaignAction,
  collectCreatorFees,
  convertPairTokens,
  computeCampaignAnalytics,
  enrollRecipient,
  ingestSignature,
  optOutRecipient,
  pollVault,
  refundToCreator,
  previewToken,
  registerCampaign,
  DexScreenerPairMarket,
  PAIR_CATALOGUE_MAX_AGE_MS,
  checkPairs,
  pairVerdict,
  parsePairCatalogue,
  type PairCatalogue,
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
  keys: MemoryKeyStore;
  pump: PumpState;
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
  const keys = new MemoryKeyStore();
  const signer = new SigningCore({
    reader,
    keys,
    spendLog: new MemorySpendLog(),
    limits: { maxLamportsPerTransaction: 2n * SOL, maxLamportsPerDay: 20n * SOL, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, allowedVenuePrograms: new Set([MEMO_PROGRAM_ID.toBase58()]) },
    killSwitch: () => false,
    audit: (entry) => void audit.push(entry),
    now: () => clock.ms,
  });
  const sleep = async () => reader.advanceBlocks(200);
  const adapter = new WrapFixtureAdapter({ reader, signer, sleep }, () => clock.ms);
  // FIXTURE: Pump state for the test token, with `creator` as the creator of record.
  const pump: PumpState = { ...PUMP_STATE_NOT_PUMP, venue: "PUMP_BONDING_CURVE", bondingCurve: "FixtureCurve", quoteIsSol: true, quoteMint: null, creator: creator.publicKey.toBase58() };
  const ctx: EngineContext = {
    db: database.db,
    reader,
    signer,
    adapters: [adapter],
    events,
    limits: { ...DEFAULT_LIMITS, operationalReserveLamports: SOL / 50n, globalMaxRoundLamports: SOL, globalMaxDailyLamports: 5n * SOL, maxSlippageBps: 300n, maxPriceImpactBps: 500n, maxPriorityFeeMicroLamports: 200_000n },
    network: "localnet",
    // Off by default in production; on here because most of this suite predates the switch and covers closing.
    refundsEnabled: true,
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
  return { ctx, reader, adapter, events, audit, creator, clock, blocks, crashAt, hooks, keys, pump };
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

/** A checked pair list that approves exactly these pair tokens (TEST FIXTURE: production builds it from chain and a real route check). */
const approvedPairs = (w: { clock: { ms: number } }, ...mints: string[]): (() => Promise<PairCatalogue>) => async () => ({
  builtAt: new Date(w.clock.ms).toISOString(),
  pairs: mints.map((mint) => ({ mint, symbol: "PAIR", name: "Fixture pair", decimals: 6, tokenProgram: TOKEN_PROGRAM_ID.toBase58(), source: "quoteControl" as const, mintable: false, risks: [], status: "AVAILABLE" as const, reason: null, detail: null, routeCheckedAt: new Date(w.clock.ms).toISOString() })),
});

describe("registration", () => {
  it("refuses a coin paired with something other than SOL: outright with pairing off, and while no pair has been checked with it on", async () => {
    const w = world();
    const paired: PumpState = { ...PUMP_STATE_NOT_PUMP, venue: "PUMP_BONDING_CURVE", bondingCurve: "FixtureCurve", quoteIsSol: false, quoteMint: Keypair.generate().publicKey.toBase58(), creator: w.creator.publicKey.toBase58() };
    w.ctx.readPumpState = async () => paired;

    const off = await previewToken(w.ctx, MINT);
    expect(off.blocking).toContain("Only SOL-paired Pump.fun coins are supported.");
    expect(off.routeSupported).toBe(false);
    await expect(registerCampaign(w.ctx, { mint: MINT, creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" })).rejects.toThrow();

    // Switched on, but no pair has been checked yet: still refused, and the SOL route is not what decides it.
    w.ctx.pairingEnabled = true;
    const unchecked = await previewToken(w.ctx, MINT);
    expect(unchecked.blocking).toContain("The pairs have not been checked yet. Until they are, only SOL-paired coins are supported.");
    expect(unchecked.routeSupported).toBe(false);
    await expect(registerCampaign(w.ctx, { mint: MINT, creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" })).rejects.toThrow();
    expect(await database.db.campaign.count({ where: { mint: MINT } })).toBe(0);
  });

  it("registers a paired coin only when its pair is approved on the checked list and a pair venue can buy it", async () => {
    const w = world();
    const pair = Keypair.generate().publicKey.toBase58();
    const paired: PumpState = { ...PUMP_STATE_NOT_PUMP, venue: "PUMP_BONDING_CURVE", bondingCurve: "FixtureCurve", quoteIsSol: false, quoteMint: pair, creator: w.creator.publicKey.toBase58() };
    w.ctx.readPumpState = async () => paired;
    w.ctx.pairingEnabled = true;
    const venue = new FixturePairVenue(w.reader, new PublicKey(pair), 6, () => w.clock.ms);
    w.ctx.pairVenues = [venue];
    const blocking = async () => (await previewToken(w.ctx, MINT)).blocking;

    // A list that does not hold this pair.
    w.ctx.pairCatalogue = approvedPairs(w, Keypair.generate().publicKey.toBase58());
    expect(await blocking()).toContain("This pair is not on the checked list of Pump.fun pairs.");

    // On the list, but refused: the reason is given in words.
    const refused = (reason: "ISSUER_CONTROL" | "NOT_VERIFIED" | "NO_ROUTE_TO_SOL" | "NO_EXCHANGE") => async () => {
      const list = await approvedPairs(w, pair)();
      return { ...list, pairs: list.pairs.map((p) => ({ ...p, symbol: "TSLAx", status: "BLOCKED" as const, reason })) };
    };
    w.ctx.pairCatalogue = refused("ISSUER_CONTROL");
    expect(await blocking()).toContain("The pair token TSLAx is not supported here: its issuer can take tokens back, pause transfers or freeze accounts, also while they sit in a vault.");
    w.ctx.pairCatalogue = refused("NO_ROUTE_TO_SOL");
    expect(await blocking()).toContain("The pair token TSLAx is not supported here: no route to exchange it for SOL passed the checks.");
    await expect(registerCampaign(w.ctx, { mint: MINT, creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" })).rejects.toThrow();

    // A list that has gone unreadable or missing counts as no list.
    w.ctx.pairCatalogue = async () => null;
    expect(await blocking()).toContain("The pairs have not been checked yet. Until they are, only SOL-paired coins are supported.");

    // Approved, but nothing here can buy the coin with its pair token: the SOL adapters do not count.
    w.ctx.pairCatalogue = approvedPairs(w, pair);
    w.ctx.pairVenues = [];
    expect(await blocking()).toContain("No verified purchase route is configured for this token on this deployment.");
    expect(await database.db.campaign.count({ where: { mint: MINT } })).toBe(0);

    // Approved and buyable: nothing about the pair stands in the way any more.
    w.ctx.pairVenues = [venue];
    const ok = await previewToken(w.ctx, MINT);
    expect(ok.routeSupported).toBe(true);
    expect(ok.blocking.filter((line) => /pair|route/i.test(line))).toEqual([]);
  });

  it("during the test phase, registers a paired coin for the named wallets only", async () => {
    const w = world();
    const pair = Keypair.generate().publicKey.toBase58();
    const paired: PumpState = { ...PUMP_STATE_NOT_PUMP, venue: "PUMP_BONDING_CURVE", bondingCurve: "FixtureCurve", quoteIsSol: false, quoteMint: pair, creator: w.creator.publicKey.toBase58() };
    w.ctx.readPumpState = async () => paired;
    w.ctx.pairingEnabled = true;
    w.ctx.pairVenues = [new FixturePairVenue(w.reader, new PublicKey(pair), 6, () => w.clock.ms)];
    w.ctx.pairCatalogue = approvedPairs(w, pair);
    const register = () => registerCampaign(w.ctx, { mint: MINT, creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" });

    // Someone else is named: the coin's real creator is still refused, and nothing is created.
    w.ctx.pairCreators = new Set([Keypair.generate().publicKey.toBase58()]);
    await expect(register()).rejects.toThrow(/being tested and are not open yet/);
    expect(await database.db.campaign.count({ where: { mint: MINT } })).toBe(0);

    // Named: registered. Being named does not replace being the coin's creator of record.
    w.ctx.pairCreators = new Set([w.creator.publicKey.toBase58()]);
    expect((await register()).campaignId).toBeTruthy();
  });

  it("the test phase never stands in the way of a SOL-paired coin", async () => {
    const w = world();
    w.ctx.pairingEnabled = true;
    w.ctx.pairCreators = new Set();
    expect((await registerCampaign(w.ctx, { mint: MINT, creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" })).campaignId).toBeTruthy();
  });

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

describe("paying holders automatically, in proportion to what they hold", () => {
  /** Gives `owner` a balance of the campaign token (wSOL in the VM), in its standard token account. */
  async function hold(w: World, units: bigint, owner: PublicKey = Keypair.generate().publicKey): Promise<string> {
    const payer = Keypair.generate();
    w.reader.svm.airdrop(payer.publicKey, units + SOL);
    const ata = getAssociatedTokenAddressSync(NATIVE_MINT, owner, true);
    await sendTestTransaction(w.reader, payer, [
      createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, owner, NATIVE_MINT),
      SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: ata, lamports: units }),
      createSyncNativeInstruction(ata),
    ]);
    return owner.toBase58();
  }
  /** A holder whose tokens sit in a token account that is not the standard one. */
  async function holdElsewhere(w: World, units: bigint): Promise<string> {
    const payer = Keypair.generate();
    const owner = Keypair.generate().publicKey;
    const account = Keypair.generate();
    const rent = await w.reader.getMinimumBalanceForRentExemption(ACCOUNT_SIZE);
    w.reader.svm.airdrop(payer.publicKey, units + SOL);
    await sendTestTransaction(
      w.reader,
      payer,
      [
        SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: account.publicKey, lamports: Number(rent + units), space: ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
        createInitializeAccount3Instruction(account.publicKey, NATIVE_MINT, owner),
      ],
      [account],
    );
    return owner.toBase58();
  }
  function holderWorld(): World {
    const w = world();
    w.ctx.recipientMode = "HOLDERS";
    return w;
  }
  const rowsOf = (campaignId: string, number: number) => database.db.distributionRecipient.findMany({ where: { campaignId, round: { number } } });

  it("pays every holder its share without any sign-up, and leaves out the creator, the vault, program addresses and opt-outs", async () => {
    const w = holderWorld();
    const { campaignId, vault } = await register(w);
    const small = await hold(w, 1_000_000n);
    const medium = await hold(w, 3_000_000n);
    const large = await hold(w, 6_000_000n);
    const creator = await hold(w, 50_000_000n, w.creator.publicKey);
    const [curve] = PublicKey.findProgramAddressSync([Buffer.from("fixture-curve")], SystemProgram.programId);
    await hold(w, 500_000_000n, curve);
    const refuser = await hold(w, 4_000_000n);
    await optOutRecipient(w.ctx, { address: refuser, signedMessage: "opt out", signature: "test" });
    const before = await wsolBalances(w, [small, medium, large, creator, curve.toBase58(), refuser]);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));

    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 3 });

    const round = await database.db.distributionRound.findFirstOrThrow({ where: { campaignId }, include: { swap: true } });
    expect(round).toMatchObject({ status: "COMPLETED", confirmedRecipients: 3, selectionAlgorithm: "hf-holders-v1", amountPerRecipient: null });
    expect(round.eligibleSnapshot).toMatchObject({ mode: "HOLDERS", excluded: { CREATOR: 1, NOT_A_WALLET: 1, OPTED_OUT: 1 } });

    const bought = decToBig(round.tokensPurchased)!;
    const after = await wsolBalances(w, [small, medium, large, creator, curve.toBase58(), refuser]);
    const gained = (wallet: string) => after.get(wallet)! - before.get(wallet)!;
    // Exactly proportional to the balances held, rounded down.
    expect(gained(small)).toBe((bought * 1n) / 10n);
    expect(gained(medium)).toBe((bought * 3n) / 10n);
    expect(gained(large)).toBe((bought * 6n) / 10n);
    expect(gained(large)).toBeGreaterThan(gained(medium));
    expect(gained(creator)).toBe(0n);
    expect(gained(curve.toBase58())).toBe(0n);
    expect(gained(refuser)).toBe(0n);
    expect(decToBig(round.tokensDistributed)).toBe(gained(small) + gained(medium) + gained(large));
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("pays the same holders again in the next round, and includes a wallet that started holding in between", async () => {
    const w = holderWorld();
    const { campaignId, vault } = await register(w);
    const a = await hold(w, 2_000_000n);
    const b = await hold(w, 2_000_000n);
    await ingestSignature(w.ctx, await fund(w, vault, 2n * SOL));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 2 });
    const afterFirst = await wsolBalances(w, [a, b]);

    const newcomer = await hold(w, 5_000_000n);
    w.clock.ms += 120_000;
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 3 });

    const afterSecond = await wsolBalances(w, [a, b, newcomer]);
    expect(afterSecond.get(a)!).toBeGreaterThan(afterFirst.get(a)!);
    expect(afterSecond.get(b)!).toBeGreaterThan(afterFirst.get(b)!);
    expect(afterSecond.get(newcomer)!).toBeGreaterThan(5_000_000n);
    expect((await rowsOf(campaignId, 1)).map((r) => r.wallet).sort()).toEqual([a, b].sort());
    expect((await rowsOf(campaignId, 2)).map((r) => r.wallet).sort()).toEqual([a, b, newcomer].sort());
    // Reach counts wallets, not transfers, and balances are sampled once per wallet.
    expect((await computeCampaignAnalytics(w.ctx, campaignId)).walletsReached).toBe(3);
    expect(await snapshotRecipientBalances(w.ctx, campaignId)).toBe(3);
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("skips a holder whose share is worth less than the cost of sending it, and pays rent only when the share covers it", async () => {
    const w = holderWorld();
    const { campaignId, vault } = await register(w);
    const whale = await hold(w, 900_000_000n);
    const dust = await hold(w, 1n);
    const elsewhereBig = await holdElsewhere(w, 100_000_000n);
    const elsewhereTiny = await holdElsewhere(w, 100_000n);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));

    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 2 });
    const rows = await rowsOf(campaignId, 1);
    expect(rows.map((r) => r.wallet).sort()).toEqual([whale, elsewhereBig].sort());
    const paid = await wsolBalances(w, [dust, elsewhereBig, elsewhereTiny]);
    expect(paid.get(dust)).toBe(1n);
    expect(paid.get(elsewhereTiny)).toBe(0n); // its standard token account was never created
    expect(paid.get(elsewhereBig)).toBe(decToBig(rows.find((r) => r.wallet === elsewhereBig)!.amount));
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("pays the largest holders first when there are more holders than the campaign pays per round, across several transactions", async () => {
    const w = holderWorld();
    const { campaignId, vault } = await register(w, { maxRecipientsPerRound: 25 });
    const holders: string[] = [];
    for (let i = 1; i <= 30; i++) holders.push(await hold(w, BigInt(i) * 1_000_000n));
    await ingestSignature(w.ctx, await fund(w, vault, SOL));

    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 25 });
    const rows = await rowsOf(campaignId, 1);
    expect(rows.map((r) => r.wallet).sort()).toEqual(holders.slice(5).sort());
    expect(await database.db.blockchainTransaction.count({ where: { kind: "DISTRIBUTION_BATCH", status: "CONFIRMED" } })).toBeGreaterThan(1);
    const balances = await wsolBalances(w, holders);
    for (const row of rows) expect(balances.get(row.wallet)! - BigInt(holders.indexOf(row.wallet) + 1) * 1_000_000n).toBe(decToBig(row.amount));
    for (const skipped of holders.slice(0, 5)) expect(balances.get(skipped)).toBe(BigInt(holders.indexOf(skipped) + 1) * 1_000_000n);
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("drops a holder that opts out between the snapshot and the payout; the rest share everything", async () => {
    const w = holderWorld();
    const { campaignId, vault } = await register(w);
    const stays = await hold(w, 2_000_000n);
    const leaves = await hold(w, 2_000_000n);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    w.hooks.set("purchase:settled", async () => void (await optOutRecipient(w.ctx, { address: leaves, signedMessage: "opt out", signature: "test" })));

    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 1 });
    const round = await database.db.distributionRound.findFirstOrThrow({ where: { campaignId }, include: { swap: true } });
    const balances = await wsolBalances(w, [stays, leaves]);
    expect(balances.get(leaves)).toBe(2_000_000n);
    expect(balances.get(stays)).toBe(2_000_000n + decToBig(round.tokensPurchased)!);
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("lets a wallet that opted out come back by enrolling again", async () => {
    const w = holderWorld();
    const { campaignId, vault } = await register(w);
    const holder = await hold(w, 2_000_000n);
    await optOutRecipient(w.ctx, { address: holder, signedMessage: "opt out", signature: "test" });
    await ingestSignature(w.ctx, await fund(w, vault, 2n * SOL));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "DEFERRED", reason: "NO_ELIGIBLE_RECIPIENTS" });

    w.clock.ms += 120_000;
    await enrollRecipient(w.ctx, { address: holder, signedMessage: "test consent", signature: "test" });
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 1 });
    expect((await wsolBalances(w, [holder])).get(holder)!).toBeGreaterThan(2_000_000n);
  });

  it("never pays a holder twice for one round when the worker dies after a payout landed", async () => {
    const w = holderWorld();
    const { campaignId, vault } = await register(w);
    const holders: string[] = [];
    for (let i = 1; i <= 12; i++) holders.push(await hold(w, BigInt(i) * 1_000_000n));
    await ingestSignature(w.ctx, await fund(w, vault, SOL));

    w.crashAt.name = "distribution:broadcast";
    await expect(run(w, campaignId)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await stateOf(campaignId)).toBe("DISTRIBUTING");
    expect(await run(w, campaignId, "recovery")).toMatchObject({ outcome: "COMPLETED", recipients: 12 });

    const rows = await rowsOf(campaignId, 1);
    const balances = await wsolBalances(w, holders);
    for (const row of rows) expect(balances.get(row.wallet)! - BigInt(holders.indexOf(row.wallet) + 1) * 1_000_000n).toBe(decToBig(row.amount));
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("spends nothing while the signing service is too old to pay holders", async () => {
    const w = holderWorld();
    const { campaignId, vault } = await register(w);
    await hold(w, 2_000_000n);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    const real = w.ctx.signer;
    // A signer from before per-recipient amounts existed: it cannot say what it supports.
    w.ctx.signer = { createVault: (label, refundAddress) => real.createVault(label, refundAddress), sign: (request) => real.sign(request) };

    const sentBefore = w.reader.sent.length;
    expect(await run(w, campaignId)).toMatchObject({ outcome: "DEFERRED", reason: "SIGNER_NEEDS_UPDATE" });
    expect(w.reader.sent.length).toBe(sentBefore);
    expect(await database.db.distributionRound.count({ where: { campaignId } })).toBe(0);
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("tells a wallet plainly whether it is paid, and why not", async () => {
    const w = holderWorld();
    const { campaignId } = await register(w);
    const holder = await hold(w, 2_000_000n);
    const stranger = Keypair.generate().publicKey.toBase58();
    await hold(w, 2_000_000n, w.creator.publicKey);

    expect(await walletEligibility(w.ctx, holder)).toMatchObject({ mode: "HOLDERS", optedOut: false, campaigns: [{ campaignId, eligible: true, reasons: [] }] });
    expect((await walletEligibility(w.ctx, stranger)).campaigns[0]).toMatchObject({ eligible: false, reasons: [{ code: "DOES_NOT_HOLD" }] });
    expect((await walletEligibility(w.ctx, w.creator.publicKey.toBase58())).campaigns[0]).toMatchObject({ eligible: false, reasons: [{ code: "CREATOR" }] });

    // A wallet that never enrolled can still refuse, and the refusal is kept with its signature.
    expect(await optOutRecipient(w.ctx, { address: holder, signedMessage: "opt out", signature: "sig" })).toEqual({ revoked: 0 });
    expect(await walletEligibility(w.ctx, holder)).toMatchObject({ optedOut: true, enrolled: false, campaigns: [{ eligible: false, reasons: [{ code: "OPTED_OUT" }] }] });
    expect(await database.db.walletConsent.findFirstOrThrow({ where: { walletAddress: holder } })).toMatchObject({ status: "REVOKED", revokeMessage: "opt out", revokeSignature: "sig" });
  });

  it("the signer refuses a payout whose amounts differ from the plan", async () => {
    const w = holderWorld();
    const { campaignId, vault } = await register(w);
    const a = await hold(w, 2_000_000n);
    const b = await hold(w, 2_000_000n);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    // Something between the engine and the signer changes one planned amount: the transaction
    // the engine built no longer matches the plan the signer is shown, so nothing is signed.
    const real = w.ctx.signer;
    w.ctx.signer = {
      createVault: (label, refundAddress) => real.createVault(label, refundAddress),
      supports: async () => true,
      sign: (request) => {
        if (request.intent.kind !== "DISTRIBUTION" || !request.intent.amounts) return real.sign(request);
        const amounts = request.intent.amounts.map((x, i) => (i === 0 ? (BigInt(x) + 1n).toString() : x));
        return real.sign({ ...request, intent: { ...request.intent, amounts } });
      },
    };

    expect(await run(w, campaignId)).toMatchObject({ outcome: "FAILED" });
    const balances = await wsolBalances(w, [a, b]);
    expect(balances.get(a)).toBe(2_000_000n);
    expect(balances.get(b)).toBe(2_000_000n);
    expect(w.audit.some((entry) => JSON.stringify(entry).includes("TRANSFER_AMOUNT"))).toBe(true);
    await expectBooksMatchChain(w, campaignId, vault);
  });
});

describe("one fee payout to two vaults (a coin's own vault and the central vault)", () => {
  it("books each vault's share to its own campaign from the same transaction, once", async () => {
    const w = world();
    const first = await register(w);
    const { mint } = await createTestMint(w.reader);
    const second = await registerCampaign(w.ctx, { mint: mint.toBase58(), creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" });
    const central = new PublicKey(second.vaultAddress);
    // Stand-in for Pump.fun paying a coin's shareholders: one transaction, 70 to one vault and 30 to the other.
    const payer = Keypair.generate();
    w.reader.svm.airdrop(payer.publicKey, 2n * SOL);
    const signature = await sendTestTransaction(w.reader, payer, [
      SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: first.vault, lamports: 700_000_000n }),
      SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: central, lamports: 300_000_000n }),
    ]);
    const result = await ingestSignature(w.ctx, signature);
    expect(result.recorded.map((r) => [r.campaignId, r.amountLamports]).sort()).toEqual([[first.campaignId, 700_000_000n], [second.campaignId, 300_000_000n]].sort());
    expect((await ingestSignature(w.ctx, signature)).recorded).toEqual([]); // seen again: nothing booked twice
    expect((await ledgerBalance(database.db, first.campaignId)).sol).toBe(700_000_000n);
    expect((await ledgerBalance(database.db, second.campaignId)).sol).toBe(300_000_000n);
    expect(await w.reader.getBalance(central)).toBe(300_000_000n);
  });
});

describe("buy, lock and burn: Seal and Fracture", () => {
  /**
   * The fixture venue only "sells" wrapped SOL, which the token program refuses to burn. These
   * tests therefore use an ordinary mint and put each purchase in place by hand — real tokens
   * arrive in the vault and the purchase is recorded exactly as the engine records one — and
   * then let the engine take over. Everything after the purchase is the production path: the
   * decision, the real signing core with its burn policy, the token program, the books.
   */
  interface Igloo {
    w: World;
    campaignId: string;
    vault: PublicKey;
    mint: PublicKey;
    stock: Keypair;
  }
  async function igloo(): Promise<Igloo> {
    const w = world();
    w.ctx.recipientMode = "BURN";
    w.ctx.refundsEnabled = false;
    const stock = Keypair.generate();
    w.reader.svm.airdrop(stock.publicKey, 10n * SOL);
    const { mint } = await createTestMint(w.reader, { supplyTo: stock.publicKey, supply: 10n ** 15n });
    const result = await registerCampaign(w.ctx, { mint: mint.toBase58(), creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" });
    const vault = new PublicKey(result.vaultAddress);
    await ingestSignature(w.ctx, await fund(w, vault, SOL / 10n));
    return { w, campaignId: result.campaignId, vault, mint, stock };
  }
  /** Puts a finished purchase in place: `tokens` bought for `lamports`. */
  async function purchased(g: Igloo, lamports: bigint, tokens: bigint): Promise<void> {
    const from = getAssociatedTokenAddressSync(g.mint, g.stock.publicKey, true);
    const to = getAssociatedTokenAddressSync(g.mint, g.vault, true);
    await sendTestTransaction(g.w.reader, g.stock, [createAssociatedTokenAccountIdempotentInstruction(g.stock.publicKey, to, g.vault, g.mint), createTransferInstruction(from, to, g.stock.publicKey, tokens)]);
    const number = (await database.db.distributionRound.count({ where: { campaignId: g.campaignId } })) + 1;
    const signature = `fixture-purchase-${g.campaignId}-${number}`;
    const now = g.w.ctx.now();
    const round = await database.db.distributionRound.create({
      data: { campaignId: g.campaignId, number, status: "PURCHASED", trigger: "TEST", availableLamports: lamports, budgetLamports: lamports, purchaseLamports: lamports, solSpentLamports: lamports, tokensPurchased: bigToDec(tokens), eligibleCount: 0, plannedRecipients: 0, eligibleSnapshot: { mode: "BURN", takenAt: now.toISOString(), candidatesExamined: 0, eligible: [], excluded: {} }, startedAt: now },
    });
    await database.db.swapExecution.create({ data: { campaignId: g.campaignId, roundId: round.id, adapter: "TEST-FIXTURE-stock", inputLamports: lamports, expectedOut: bigToDec(tokens), minOut: bigToDec(tokens), actualOut: bigToDec(tokens), slippageBps: 100, quoteFetchedAt: now, routeSummary: {}, status: "CONFIRMED", signature } });
    await appendLedger(database.db, [{ campaignId: g.campaignId, roundId: round.id, type: "SWAP_TOKEN_IN", asset: "TOKEN", amount: tokens, signature, idempotencyKey: `swap:${signature}:token` }]);
    await database.db.campaign.update({ where: { id: g.campaignId }, data: { state: "PURCHASE_CONFIRMED", roundCount: number } });
  }
  const go = (g: Igloo, jobId?: string) => run(g.w, g.campaignId, jobId);
  const locked = async (g: Igloo) => (await readTokenBalances(g.w.reader, g.mint, TOKEN_PROGRAM_ID, [g.vault.toBase58()])).get(g.vault.toBase58()) ?? 0n;
  const supply = async (g: Igloo) => (await g.w.reader.getAccount(g.mint))!.data.readBigUInt64LE(36);
  const roundOf = (g: Igloo, number: number) => database.db.distributionRound.findFirstOrThrow({ where: { campaignId: g.campaignId, number } });
  /** The books must equal the chain: every lamport, and every token unit still in the vault. */
  async function expectBooks(g: Igloo) {
    const book = await ledgerBalance(database.db, g.campaignId);
    expect(await g.w.reader.getBalance(g.vault)).toBe(book.sol);
    expect(await locked(g)).toBe(book.token);
  }

  it("has analytics for a coin that never had a recipient: what the vault received and spent", async () => {
    const g = await igloo();
    await purchased(g, 1_000_000n, 500_000n);
    expect(await go(g)).toMatchObject({ outcome: "COMPLETED", recipients: 0 });
    await snapshotRecipientBalances(g.w.ctx, g.campaignId);
    const analytics = await computeCampaignAnalytics(g.w.ctx, g.campaignId);
    expect(analytics).toMatchObject({ walletsReached: 0, retainedRecipients: 0, retentionBps: null, costPerRecipientLamports: null });
    expect(analytics.solReceivedLamports.total).toBe((SOL / 10n).toString());
    expect(analytics.rounds.completed).toBe(1);
  });

  it("seals the first block: everything bought is burned, the supply falls, nobody receives anything", async () => {
    const g = await igloo();
    const supplyBefore = await supply(g);
    await purchased(g, 1_000_000n, 500_000n);
    expect(await go(g)).toMatchObject({ outcome: "COMPLETED", recipients: 0 });

    const round = await roundOf(g, 1);
    expect(round).toMatchObject({ status: "COMPLETED", selectionAlgorithm: "igloo-seal-v1", plannedRecipients: 0 });
    expect(round.eligibleSnapshot).toMatchObject({ mode: "BURN", decision: "SEAL", line: null, burnAmount: "500000" });
    expect(await tokensBurned(database.db, g.campaignId)).toBe(500_000n);
    expect(await locked(g)).toBe(0n);
    expect(await supply(g)).toBe(supplyBefore - 500_000n);
    expect(await database.db.distributionRecipient.count({ where: { campaignId: g.campaignId } })).toBe(0);
    const [tx] = await database.db.$queryRaw<Array<{ kind: string; status: string }>>`SELECT "kind"::text AS kind, "status"::text AS status FROM "BlockchainTransaction" WHERE "roundId" = ${round.id}`;
    expect(tx).toEqual({ kind: "BURN", status: "CONFIRMED" });
    expect(g.w.events.events.map((e) => e.type)).toEqual(expect.arrayContaining(["burn.confirmed", "round.completed"]));
    await expectBooks(g);
  });

  it("fractures under the line: half is burned and half stays locked; the next seal burns it all", async () => {
    const g = await igloo();
    await purchased(g, 1_000_000n, 500_000n);
    await go(g);

    // The same SOL now buys twice as many tokens: the price is under what the vault paid last time.
    await purchased(g, 1_000_000n, 1_000_001n);
    expect(await go(g)).toMatchObject({ outcome: "COMPLETED" });
    const second = await roundOf(g, 2);
    expect(second.selectionAlgorithm).toBe("igloo-fracture-v1");
    expect(second.eligibleSnapshot).toMatchObject({ decision: "FRACTURE", line: { round: 1, lamports: "1000000", tokens: "500000" }, burnAmount: "500000" });
    expect(await locked(g)).toBe(500_001n);
    expect(await tokensBurned(database.db, g.campaignId)).toBe(1_000_000n);
    await expectBooks(g);

    // The price is back at the line (the fractured purchase): sealed. The new block and the locked half both burn.
    await purchased(g, 1_000_000n, 1_000_001n);
    expect(await go(g)).toMatchObject({ outcome: "COMPLETED" });
    expect((await roundOf(g, 3)).eligibleSnapshot).toMatchObject({ decision: "SEAL", line: { round: 2 }, lockedBefore: "1500002", burnAmount: "1500002" });
    expect(await locked(g)).toBe(0n);
    expect(await tokensBurned(database.db, g.campaignId)).toBe(2_500_002n);
    await expectBooks(g);
  });

  it("never burns twice when the worker dies after the burn landed", async () => {
    const g = await igloo();
    await purchased(g, 1_000_000n, 500_000n);
    g.w.crashAt.name = "burn:broadcast";
    await expect(go(g)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await stateOf(g.campaignId)).toBe("DISTRIBUTING");
    expect(await tokensBurned(database.db, g.campaignId)).toBe(0n); // landed, not yet booked

    const sentBefore = g.w.reader.sent.length;
    expect(await go(g, "recovery")).toMatchObject({ outcome: "COMPLETED" });
    expect(g.w.reader.sent.length).toBe(sentBefore); // resolved from the stored signature, nothing resent
    expect(await tokensBurned(database.db, g.campaignId)).toBe(500_000n);
    await expectBooks(g);
  });

  it("a lost burn expires with nothing destroyed and is rebuilt on the next run", async () => {
    const g = await igloo();
    await purchased(g, 1_000_000n, 500_000n);
    g.w.hooks.set("burn:signed", async () => void (g.w.reader.dropNextSend = true));
    expect(await go(g)).toMatchObject({ outcome: "PENDING" });
    expect(await tokensBurned(database.db, g.campaignId)).toBe(0n);
    expect(await locked(g)).toBe(500_000n);
    g.w.hooks.clear();
    expect(await go(g, "recovery")).toMatchObject({ outcome: "COMPLETED" });
    expect(await locked(g)).toBe(0n);
    await expectBooks(g);
  });

  it("the signer refuses a burn of a different amount", async () => {
    const g = await igloo();
    await purchased(g, 1_000_000n, 500_000n);
    const real = g.w.ctx.signer;
    g.w.ctx.signer = {
      createVault: (label, refundAddress) => real.createVault(label, refundAddress),
      supports: async () => true,
      sign: (request) => (request.intent.kind === "BURN" ? real.sign({ ...request, intent: { ...request.intent, amount: (BigInt(request.intent.amount) - 1n).toString() } }) : real.sign(request)),
    };
    expect(await go(g)).toMatchObject({ outcome: "FAILED" });
    expect(await tokensBurned(database.db, g.campaignId)).toBe(0n);
    expect(await locked(g)).toBe(500_000n);
    expect(g.w.audit.some((entry) => JSON.stringify(entry).includes("BURN_AMOUNT"))).toBe(true);
    await expectBooks(g);
  });

  it("asks again when the signer refuses a burn only because the vault's balance moved during its check", async () => {
    const g = await igloo();
    await purchased(g, 1_000_000n, 500_000n);
    const real = g.w.ctx.signer;
    let refusals = 2;
    let asked = 0;
    // What the live signer answered on 2026-12-23 when another coin's fee share landed in the
    // Central Igloo's vault between its balance read and its simulation. Nothing is signed.
    g.w.ctx.signer = {
      createVault: (label, refundAddress) => real.createVault(label, refundAddress),
      supports: async () => true,
      sign: async (request) => {
        if (request.intent.kind === "BURN") {
          asked += 1;
          if (refusals-- > 0) throw new Error("Signing rejected: a burn would cost the vault more than a network fee");
        }
        return real.sign(request);
      },
    };
    expect(await go(g)).toMatchObject({ outcome: "COMPLETED" });
    expect(asked).toBe(3);
    // Burned once, in full, on the third ask.
    expect(await tokensBurned(database.db, g.campaignId)).toBe(500_000n);
    expect(await locked(g)).toBe(0n);
    expect(await database.db.$queryRaw<Array<{ n: number }>>`SELECT COUNT(*)::int AS n FROM "BlockchainTransaction" WHERE "campaignId" = ${g.campaignId} AND "kind"::text = 'BURN'`).toEqual([{ n: 1 }]);
    await expectBooks(g);
  });

  it("stops the coin when the signer keeps refusing a burn on cost", async () => {
    const g = await igloo();
    await purchased(g, 1_000_000n, 500_000n);
    const real = g.w.ctx.signer;
    let asked = 0;
    g.w.ctx.signer = {
      createVault: (label, refundAddress) => real.createVault(label, refundAddress),
      supports: async () => true,
      sign: async (request) => {
        if (request.intent.kind === "BURN") {
          asked += 1;
          throw new Error("Signing rejected: a burn would cost the vault more than a network fee");
        }
        return real.sign(request);
      },
    };
    expect(await go(g)).toMatchObject({ outcome: "FAILED" });
    // Three asks, no more, and nothing burned: the tokens stay in the vault.
    expect(asked).toBe(3);
    expect(await tokensBurned(database.db, g.campaignId)).toBe(0n);
    expect(await locked(g)).toBe(500_000n);
    expect(await stateOf(g.campaignId)).toBe("FAILED");
    await expectBooks(g);
  });

  it("buys nothing while the signing service is too old to burn", async () => {
    const w = world();
    w.ctx.recipientMode = "BURN";
    const { campaignId, vault } = await register(w);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    const real = w.ctx.signer;
    w.ctx.signer = { createVault: (label, refundAddress) => real.createVault(label, refundAddress), sign: (request) => real.sign(request) };
    const sentBefore = w.reader.sent.length;
    expect(await run(w, campaignId)).toMatchObject({ outcome: "DEFERRED", reason: "SIGNER_NEEDS_UPDATE" });
    expect(w.reader.sent.length).toBe(sentBefore);
  });

  it("in burn mode a real purchase is planned without recipients and its tokens stay locked when they cannot be burned", async () => {
    // wSOL is the one token that cannot be burned, so the fixture venue shows the fallback: the
    // round still completes, the tokens stay in the vault, and the books still match.
    const w = world();
    w.ctx.recipientMode = "BURN";
    const { campaignId, vault } = await register(w);
    await enroll(w, 3);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 0 });
    const round = await database.db.distributionRound.findFirstOrThrow({ where: { campaignId } });
    expect(round.selectionAlgorithm).toBe("igloo-seal-v1");
    expect(round.deferReason).toContain("stay locked");
    expect(await database.db.distributionRecipient.count({ where: { campaignId } })).toBe(0);
    expect((await wsolBalances(w, [vault.toBase58()])).get(vault.toBase58())).toBe(decToBig(round.tokensPurchased));
    await expectBooksMatchChain(w, campaignId, vault);
  });
});

describe("pair tokens: fees that arrive in something other than SOL", () => {
  /** Sends `amount` of a test token into the vault's own token account, from a wallet that holds a supply of it. */
  async function payInToken(w: World, vault: PublicKey, amount: bigint) {
    const stock = Keypair.generate();
    w.reader.svm.airdrop(stock.publicKey, SOL);
    const { mint } = await createTestMint(w.reader, { supplyTo: stock.publicKey, supply: 10n ** 12n });
    const from = getAssociatedTokenAddressSync(mint, stock.publicKey);
    const to = getAssociatedTokenAddressSync(mint, vault, true);
    const signature = await sendTestTransaction(w.reader, stock, [createAssociatedTokenAccountIdempotentInstruction(stock.publicKey, to, vault, mint), createTransferCheckedInstruction(from, mint, to, stock.publicKey, amount, 6)]);
    return { mint: mint.toBase58(), signature };
  }

  it("books a pair token per vault and mint from the transaction itself, once, and only while pairing is on", async () => {
    const w = world();
    const { campaignId, vault } = await register(w);
    const usdc = await payInToken(w, vault, 7_000_000n);

    // Pairing off: read, and nothing booked.
    expect((await ingestSignature(w.ctx, usdc.signature)).found).toBe(true);
    expect(await quoteBalances(database.db, campaignId)).toEqual(new Map());

    w.ctx.pairingEnabled = true;
    await ingestSignature(w.ctx, usdc.signature);
    await ingestSignature(w.ctx, usdc.signature); // a second reading writes nothing
    expect(await quoteBalance(database.db, campaignId, usdc.mint)).toBe(7_000_000n);

    // Another token is another balance; the two are never added together.
    const other = await payInToken(w, vault, 123n);
    await ingestSignature(w.ctx, other.signature);
    expect(Object.fromEntries(await quoteBalances(database.db, campaignId))).toEqual({ [usdc.mint]: 7_000_000n, [other.mint]: 123n });
    const rows = await database.db.$queryRaw<Array<{ type: string; source: string | null; signature: string }>>`SELECT "type", "source", "signature" FROM "QuoteLedgerEntry" WHERE "campaignId" = ${campaignId} AND "mint" = ${usdc.mint}`;
    // A plain transfer is not a creator-fee payout, and is not called one.
    expect(rows).toEqual([{ type: "DEPOSIT", source: "UNCLASSIFIED", signature: usdc.signature }]);
    // The SOL and token books did not move.
    expect(await ledgerBalance(database.db, campaignId)).toEqual({ sol: 0n, token: 0n });
  });

  it("collects nothing for a paired coin unless pairing is on, the signer knows pair tokens, and fees are waiting", async () => {
    const w = world();
    const { campaignId, vault, vaultAddress } = await register(w);
    w.pump.feeSharing = { address: "FixtureSharingConfig", version: 2, admin: w.creator.publicKey.toBase58(), adminRevoked: true, shareholders: [{ address: vaultAddress, shareBps: 10_000 }] };
    w.pump.quoteIsSol = false;
    w.pump.quoteMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    await ingestSignature(w.ctx, await fund(w, vault, SOL / 20n));
    const usdc = new PublicKey(w.pump.quoteMint);
    const waiting = { quoteMint: usdc, quoteTokenProgram: TOKEN_PROGRAM_ID, unswept: 0n, curveSide: 0n, poolSide: 0n, poolUnswept: 0n, accounts: { curveSide: usdc, poolSide: usdc } };
    let asked = 0;
    w.ctx.feeSource = {
      pending: async () => {
        throw new Error("the SOL view must not be asked about a paired coin");
      },
      pendingPair: async () => {
        asked++;
        return waiting;
      },
      instructions: async () => {
        throw new Error("nothing should be built when nothing is waiting");
      },
    };
    const collect = () => collectCreatorFees(w.ctx, campaignId, { jobId: `fees-${Math.random()}` });

    expect(await collect()).toMatchObject({ outcome: "SKIPPED", reason: expect.stringContaining("pairing is switched off") });
    w.ctx.pairingEnabled = true;
    const signer = w.ctx.signer;
    w.ctx.signer = { ...signer, createVault: signer.createVault.bind(signer), sign: signer.sign.bind(signer), supports: async (feature) => feature !== "pair-tokens" };
    expect(await collect()).toMatchObject({ outcome: "SKIPPED", reason: expect.stringContaining("too old for pair tokens") });
    w.ctx.signer = signer;
    expect(await collect()).toEqual({ outcome: "NOTHING_TO_COLLECT", pendingLamports: 0n });
    expect(asked).toBe(1);
    // Nothing was signed for any of this.
    expect(w.audit.filter((a) => a.kind === "COLLECT_FEES")).toEqual([]);
  });
});

describe("pair rounds: a coin bought with its pair token, then sealed or fractured (TEST FIXTURE venue)", () => {
  interface Paired {
    w: World;
    campaignId: string;
    vault: PublicKey;
    coin: PublicKey;
    pair: PublicKey;
    payer: Keypair;
    /** Holds the supply of the coin the fixture venues hand out. */
    stock: Keypair;
    venue: FixturePairVenue;
  }
  /** A burn-mode campaign whose coin is paired with a test token, with a stock of the coin standing in for the curve. */
  async function paired(vaultSol = SOL / 20n): Promise<Paired> {
    const w = world();
    w.ctx.recipientMode = "BURN";
    w.ctx.refundsEnabled = false;
    w.ctx.pairingEnabled = true;
    const stock = Keypair.generate();
    const payer = Keypair.generate();
    w.reader.svm.airdrop(stock.publicKey, 10n * SOL);
    w.reader.svm.airdrop(payer.publicKey, 10n * SOL);
    const { mint: coin } = await createTestMint(w.reader, { supplyTo: stock.publicKey, supply: 10n ** 15n });
    const { mint: pair } = await createTestMint(w.reader, { supplyTo: payer.publicKey, supply: 10n ** 15n });
    w.pump.quoteIsSol = false;
    w.pump.quoteMint = pair.toBase58();
    // Registration needs the pair on the checked list and a venue that can buy the coin with it.
    const venue = new FixturePairVenue(w.reader, pair, 6, () => w.clock.ms);
    w.ctx.pairVenues = [venue];
    w.ctx.pairCatalogue = approvedPairs(w, pair.toBase58());
    const result = await registerCampaign(w.ctx, { mint: coin.toBase58(), creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" });
    const vault = new PublicKey(result.vaultAddress);
    await venue.open(stock, coin, vault);
    w.ctx.signer = withFixturePairSwap(w.ctx.signer, w.keys);
    if (vaultSol > 0n) await ingestSignature(w.ctx, await fund(w, vault, vaultSol));
    return { w, campaignId: result.campaignId, vault, coin, pair, payer, stock, venue };
  }
  /** Real pair tokens into the vault's own token account. */
  async function send(p: Paired, amount: bigint): Promise<string> {
    const from = getAssociatedTokenAddressSync(p.pair, p.payer.publicKey);
    const to = getAssociatedTokenAddressSync(p.pair, p.vault, true);
    return sendTestTransaction(p.w.reader, p.payer, [createAssociatedTokenAccountIdempotentInstruction(p.payer.publicKey, to, p.vault, p.pair), createTransferCheckedInstruction(from, p.pair, to, p.payer.publicKey, amount, 6)]);
  }
  /** A payout in the pair token, read and booked from the transaction as the engine does. */
  const payIn = async (p: Paired, amount: bigint) => void (await ingestSignature(p.w.ctx, await send(p, amount)));
  const go = (p: Paired, jobId?: string) => run(p.w, p.campaignId, jobId);
  const held = async (p: Paired, mint: PublicKey) => (await readTokenBalances(p.w.reader, mint, TOKEN_PROGRAM_ID, [p.vault.toBase58()])).get(p.vault.toBase58()) ?? 0n;
  const supply = async (p: Paired) => (await p.w.reader.getAccount(p.coin))!.data.readBigUInt64LE(36);
  const roundOf = (p: Paired, number: number) => database.db.distributionRound.findFirstOrThrow({ where: { campaignId: p.campaignId, number } });
  const booked = (p: Paired) => quoteBalance(database.db, p.campaignId, p.pair.toBase58());
  /** All three books must equal the chain: SOL, the coin, and the pair token. */
  async function expectBooks(p: Paired) {
    const book = await ledgerBalance(database.db, p.campaignId);
    expect(await p.w.reader.getBalance(p.vault)).toBe(book.sol);
    expect(await held(p, p.coin)).toBe(book.token);
    expect(await held(p, p.pair)).toBe(await booked(p));
  }

  it("buys with the pair token, seals the first block and burns it; no SOL goes to the purchase", async () => {
    const p = await paired();
    const supplyBefore = await supply(p);
    await payIn(p, 4_000_000n);
    expect(await booked(p)).toBe(4_000_000n);
    expect(await go(p)).toMatchObject({ outcome: "COMPLETED", recipients: 0 });

    const round = await roundOf(p, 1);
    expect(round).toMatchObject({ status: "COMPLETED", selectionAlgorithm: "igloo-seal-v1", purchaseLamports: 0n, solSpentLamports: 0n });
    expect(decToBig(round.tokensPurchased)).toBe(2_000_000n);
    expect(round.eligibleSnapshot).toMatchObject({
      mode: "BURN",
      decision: "SEAL",
      pair: { quoteMint: p.pair.toBase58(), spend: "4000000" },
      pairLine: null,
      pairPrice: { quote: "4000000", tokens: "2000000" },
      burnAmount: "2000000",
    });
    // Pair-token amounts are never written under the lamport fields.
    expect(round.eligibleSnapshot).not.toHaveProperty("price");
    expect(round.eligibleSnapshot).not.toHaveProperty("line");

    // The pair token left the vault and its books; the coins were bought and destroyed.
    expect(await quoteTotals(database.db, p.campaignId, p.pair.toBase58())).toMatchObject({ deposited: 4_000_000n, spentOnPurchases: 4_000_000n, converted: 0n });
    expect(await held(p, p.pair)).toBe(0n);
    expect(await held(p, p.coin)).toBe(0n);
    expect(await tokensBurned(database.db, p.campaignId)).toBe(2_000_000n);
    expect(await supply(p)).toBe(supplyBefore - 2_000_000n);

    // SOL paid the network fees and the rent of the vault's coin account, and nothing else.
    const sol = await database.db.$queryRaw<Array<{ type: string; total: string }>>`SELECT "type"::text AS type, SUM("amount")::text AS total FROM "LedgerEntry" WHERE "campaignId" = ${p.campaignId} AND "asset"::text = 'SOL' GROUP BY "type" ORDER BY 1`;
    expect(sol.map((r) => r.type)).toEqual(["ACCOUNT_RENT", "DEPOSIT", "NETWORK_FEE"]);
    const swap = await database.db.swapExecution.findUniqueOrThrow({ where: { roundId: round.id } });
    expect(swap).toMatchObject({ adapter: "TEST-FIXTURE-pair-stock", inputLamports: 0n, status: "CONFIRMED", routeSummary: { quoteMint: p.pair.toBase58(), quoteSpend: "4000000" } });
    await expectBooks(p);
  });

  it("fractures when the pair token buys more coins than last time, and the next seal burns the locked half too", async () => {
    const p = await paired();
    await payIn(p, 4_000_000n);
    await go(p); // 4,000,000 of the pair token for 2,000,000 coins: the line

    // The coin got cheaper in the pair token: 3,000,000 now buys 3,000,000.
    p.venue.coinsPer1000 = 1_000n;
    p.w.clock.ms += 120_000;
    await payIn(p, 3_000_000n);
    expect(await go(p)).toMatchObject({ outcome: "COMPLETED" });
    const second = await roundOf(p, 2);
    expect(second.selectionAlgorithm).toBe("igloo-fracture-v1");
    expect(second.eligibleSnapshot).toMatchObject({ decision: "FRACTURE", pairLine: { round: 1, quote: "4000000", tokens: "2000000" }, pairPrice: { quote: "3000000", tokens: "3000000" }, burnAmount: "1500000" });
    expect(await held(p, p.coin)).toBe(1_500_000n);
    await expectBooks(p);

    // Same price as the fractured purchase: at the line, so sealed. The new block and the locked half burn.
    p.w.clock.ms += 120_000;
    await payIn(p, 1_000_000n);
    expect(await go(p)).toMatchObject({ outcome: "COMPLETED" });
    const third = await roundOf(p, 3);
    expect(third.selectionAlgorithm).toBe("igloo-seal-v1");
    expect(third.eligibleSnapshot).toMatchObject({ decision: "SEAL", pairLine: { round: 2, quote: "3000000", tokens: "3000000" }, burnAmount: "2500000" });
    expect(await held(p, p.coin)).toBe(0n);
    expect(await tokensBurned(database.db, p.campaignId)).toBe(6_000_000n);
    expect(await quoteTotals(database.db, p.campaignId, p.pair.toBase58())).toMatchObject({ deposited: 8_000_000n, spentOnPurchases: 8_000_000n });
    await expectBooks(p);
  });

  it("spends only pair tokens that are on the books, and waits when there are none", async () => {
    const p = await paired();
    expect(await go(p)).toEqual({ outcome: "DEFERRED", reason: "NO_PAIR_TOKENS_TO_SPEND" });

    // Tokens that reached the vault but were never read from a transaction are not spent.
    await send(p, 9_000_000n);
    p.w.clock.ms += 120_000;
    expect(await go(p)).toEqual({ outcome: "DEFERRED", reason: "NO_PAIR_TOKENS_TO_SPEND" });
    expect(await stateOf(p.campaignId)).toBe("AWAITING_FUNDS");

    // A booked payout wakes the campaign, and exactly that much is spent.
    await payIn(p, 1_000_000n);
    expect(await stateOf(p.campaignId)).toBe("READY");
    p.w.clock.ms += 120_000;
    expect(await go(p)).toMatchObject({ outcome: "COMPLETED" });
    expect(decToBig((await roundOf(p, 1)).tokensPurchased)).toBe(500_000n);
    expect(await held(p, p.pair)).toBe(9_000_000n);
    expect(await booked(p)).toBe(0n);
  });

  it("refuses the purchase and leaves everything in place: pairing off, no SOL for fees, price impact, a quote that overpromises", async () => {
    const p = await paired(0n);
    await payIn(p, 4_000_000n);
    const untouched = async () => {
      expect(await held(p, p.pair)).toBe(4_000_000n);
      expect(await booked(p)).toBe(4_000_000n);
      expect(await held(p, p.coin)).toBe(0n);
    };
    const next = async () => {
      p.w.clock.ms += 120_000;
      return go(p);
    };

    expect(await go(p)).toEqual({ outcome: "DEFERRED", reason: "PAIR_VAULT_NEEDS_SOL" });
    await ingestSignature(p.w.ctx, await fund(p.w, p.vault, SOL / 20n));

    p.w.ctx.pairingEnabled = false;
    expect(await next()).toEqual({ outcome: "DEFERRED", reason: "PAIRING_SWITCHED_OFF" });
    p.w.ctx.pairingEnabled = true;

    const sentBefore = p.w.reader.sent.length;
    p.venue.priceImpactBps = 900n;
    expect(await next()).toMatchObject({ outcome: "DEFERRED", reason: expect.stringContaining("price impact 900 bps is over the limit") });
    p.venue.priceImpactBps = null;
    expect(await next()).toMatchObject({ outcome: "DEFERRED", reason: expect.stringContaining("price impact is unknown") });
    p.venue.priceImpactBps = 10n;
    p.venue.overstateOutputBy = 1n;
    expect(await next()).toMatchObject({ outcome: "DEFERRED", reason: expect.stringContaining("below the minimum") });
    p.venue.overstateOutputBy = 0n;
    p.venue.quoteAgeMs = 60_000;
    expect(await next()).toMatchObject({ outcome: "DEFERRED", reason: expect.stringContaining("stale") });
    p.venue.quoteAgeMs = 0;
    // Nothing was sent for any of these, and nothing moved.
    expect(p.w.reader.sent.length).toBe(sentBefore);
    await untouched();
    const failed = await database.db.distributionRound.findMany({ where: { campaignId: p.campaignId }, orderBy: { number: "asc" } });
    expect(failed.map((r) => r.status)).toEqual(["FAILED", "FAILED", "FAILED", "FAILED"]);

    expect(await next()).toMatchObject({ outcome: "COMPLETED" });
    await expectBooks(p);
  });

  it("a purchase that landed before the worker died is recorded once and never sent again", async () => {
    const p = await paired();
    await payIn(p, 4_000_000n);
    p.w.crashAt.name = "purchase:broadcast";
    await expect(go(p)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await stateOf(p.campaignId)).toBe("PURCHASING");
    expect(await held(p, p.pair)).toBe(0n); // the purchase did land
    expect(await booked(p)).toBe(4_000_000n); // and is not on the books yet

    expect(await go(p, "recovery")).toMatchObject({ outcome: "COMPLETED" });
    expect(await database.db.blockchainTransaction.count({ where: { campaignId: p.campaignId, kind: "SWAP" } })).toBe(1);
    expect(await database.db.distributionRound.count({ where: { campaignId: p.campaignId } })).toBe(1);
    expect(await quoteTotals(database.db, p.campaignId, p.pair.toBase58())).toMatchObject({ spentOnPurchases: 4_000_000n });
    expect(await tokensBurned(database.db, p.campaignId)).toBe(2_000_000n);
    await expectBooks(p);
  });

  it("a purchase that was signed but never sent is proven dead before a new one is made", async () => {
    const p = await paired();
    await payIn(p, 4_000_000n);
    p.w.crashAt.name = "purchase:signed";
    await expect(go(p)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await stateOf(p.campaignId)).toBe("PURCHASING");
    expect(await held(p, p.pair)).toBe(4_000_000n);

    expect(await go(p, "recovery")).toMatchObject({ outcome: "DEFERRED" });
    expect(await held(p, p.pair)).toBe(4_000_000n);
    p.w.clock.ms += 120_000;
    expect(await go(p, "next")).toMatchObject({ outcome: "COMPLETED" });
    const rounds = await database.db.distributionRound.findMany({ where: { campaignId: p.campaignId }, orderBy: { number: "asc" } });
    expect(rounds.map((r) => r.status)).toEqual(["FAILED", "COMPLETED"]);
    expect(await quoteTotals(database.db, p.campaignId, p.pair.toBase58())).toMatchObject({ spentOnPurchases: 4_000_000n });
    await expectBooks(p);
  });

  it("stops with a discrepancy when the books claim more of the pair token than the vault holds", async () => {
    const p = await paired();
    await payIn(p, 4_000_000n);
    // An entry with nothing behind it on chain: the books now say 5,000,000, the vault holds 4,000,000.
    await appendQuoteLedger(database.db, [{ campaignId: p.campaignId, type: "DEPOSIT", mint: p.pair.toBase58(), amount: 1_000_000n, idempotencyKey: `phantom:${p.campaignId}`, source: "TEST" }]);

    // Only what is really there is spent, and the round then refuses to call itself reconciled.
    expect(await go(p)).toMatchObject({ outcome: "FAILED", error: expect.stringContaining(`pair token ${p.pair.toBase58()} but its books expect at least 1000000`) });
    expect(await stateOf(p.campaignId)).toBe("FAILED");
    expect(await quoteTotals(database.db, p.campaignId, p.pair.toBase58())).toMatchObject({ spentOnPurchases: 4_000_000n });
  });

  it("buys on the curve while the coin is there and in its own pool after it, and the line carries across", async () => {
    const p = await paired();
    // A second fixture venue stands in for the pool; each takes the coin only in its own state.
    const pool = new FixturePairVenue(p.w.reader, p.pair, 6, () => p.w.clock.ms, "TEST-FIXTURE-pair-pool");
    await pool.open(p.stock, p.coin, p.vault);
    p.venue.supports = (pump) => pump.venue === "PUMP_BONDING_CURVE";
    pool.supports = (pump) => pump.venue === "PUMP_SWAP";
    p.w.ctx.pairVenues = [p.venue, pool];
    const adapterOf = async (number: number) => (await database.db.swapExecution.findUniqueOrThrow({ where: { roundId: (await roundOf(p, number)).id } })).adapter;

    p.w.pump.venue = "PUMP_BONDING_CURVE";
    await payIn(p, 4_000_000n);
    expect(await go(p)).toMatchObject({ outcome: "COMPLETED" });
    expect(await adapterOf(1)).toBe("TEST-FIXTURE-pair-stock");

    // The coin leaves the curve. The same pair token now buys in the pool, at a lower price than the line.
    p.w.pump.venue = "PUMP_SWAP";
    pool.coinsPer1000 = 1_000n;
    p.w.clock.ms += 120_000;
    await payIn(p, 3_000_000n);
    expect(await go(p)).toMatchObject({ outcome: "COMPLETED" });
    expect(await adapterOf(2)).toBe("TEST-FIXTURE-pair-pool");
    expect((await roundOf(p, 2)).eligibleSnapshot).toMatchObject({ decision: "FRACTURE", pairLine: { round: 1, quote: "4000000", tokens: "2000000" }, pairPrice: { quote: "3000000", tokens: "3000000" } });
    await expectBooks(p);

    // A state no venue takes: nothing is bought, and nothing is spent.
    p.w.ctx.pairVenues = [p.venue];
    p.w.clock.ms += 120_000;
    await payIn(p, 1_000_000n);
    expect(await go(p)).toEqual({ outcome: "DEFERRED", reason: "NO_SUPPORTED_ROUTE" });
    expect(await booked(p)).toBe(1_000_000n);
  });

  it("leaves a SOL-paired coin on the SOL path, untouched by any of this", async () => {
    const w = world();
    w.ctx.pairingEnabled = true;
    const { campaignId, vault } = await register(w);
    await enroll(w, 3);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 3 });
    const round = await database.db.distributionRound.findFirstOrThrow({ where: { campaignId } });
    expect(round.solSpentLamports).toBeGreaterThan(0n);
    expect(round.eligibleSnapshot).not.toHaveProperty("pair");
  });
});

describe("pair tokens exchanged for SOL (TEST FIXTURE exchange)", () => {
  interface Exchange {
    w: World;
    campaignId: string;
    vault: PublicKey;
    coin: PublicKey;
    /** A pair token Pump.fun lists, and one it does not. */
    listed: PublicKey;
    unlisted: PublicKey;
    payer: Keypair;
    converter: FixturePairConverter;
  }
  /** A burn-mode campaign whose coin is paired with SOL (as the central vault's is), holding `vaultSol`. */
  async function exchange(vaultSol = SOL / 20n): Promise<Exchange> {
    const w = world();
    w.ctx.recipientMode = "BURN";
    w.ctx.refundsEnabled = false;
    w.ctx.pairingEnabled = true;
    const payer = Keypair.generate();
    w.reader.svm.airdrop(payer.publicKey, 10n * SOL);
    const { mint: coin } = await createTestMint(w.reader, { supplyTo: payer.publicKey, supply: 10n ** 15n });
    const { mint: listed } = await createTestMint(w.reader, { supplyTo: payer.publicKey, supply: 10n ** 15n });
    const { mint: unlisted } = await createTestMint(w.reader, { supplyTo: payer.publicKey, supply: 10n ** 15n });
    const result = await registerCampaign(w.ctx, { mint: coin.toBase58(), creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" });
    const vault = new PublicKey(result.vaultAddress);
    const converter = new FixturePairConverter(w.reader, 6, () => w.clock.ms);
    w.ctx.pairConverter = converter;
    w.ctx.pairList = async () => new Set([listed.toBase58()]);
    w.ctx.signer = withFixturePairSwap(w.ctx.signer, w.keys);
    if (vaultSol > 0n) await ingestSignature(w.ctx, await fund(w, vault, vaultSol));
    return { w, campaignId: result.campaignId, vault, coin, listed, unlisted, payer, converter };
  }
  /** A payout in a token, read and booked from the transaction as the engine does. */
  async function payIn(x: Exchange, mint: PublicKey, amount: bigint) {
    const from = getAssociatedTokenAddressSync(mint, x.payer.publicKey);
    const to = getAssociatedTokenAddressSync(mint, x.vault, true);
    const signature = await sendTestTransaction(x.w.reader, x.payer, [createAssociatedTokenAccountIdempotentInstruction(x.payer.publicKey, to, x.vault, mint), createTransferCheckedInstruction(from, mint, to, x.payer.publicKey, amount, 6)]);
    await ingestSignature(x.w.ctx, signature);
  }
  const go = (x: Exchange, jobId = `convert-${Math.random()}`) => convertPairTokens(x.w.ctx, x.campaignId, { jobId });
  const held = async (x: Exchange, mint: PublicKey) => (await readTokenBalances(x.w.reader, mint, TOKEN_PROGRAM_ID, [x.vault.toBase58()])).get(x.vault.toBase58()) ?? 0n;
  const booked = (x: Exchange, mint: PublicKey) => quoteBalance(database.db, x.campaignId, mint.toBase58());
  const sent = (x: Exchange) => database.db.$queryRaw<Array<{ status: string }>>`SELECT "status"::text AS status FROM "BlockchainTransaction" WHERE "campaignId" = ${x.campaignId} AND "kind"::text = 'PAIR_CONVERSION' ORDER BY "createdAt" ASC`;
  /** SOL, the coin and both tokens: the books must equal the chain. */
  async function expectBooks(x: Exchange) {
    const book = await ledgerBalance(database.db, x.campaignId);
    expect(await x.w.reader.getBalance(x.vault)).toBe(book.sol);
    expect(await held(x, x.coin)).toBe(book.token);
    expect(await held(x, x.listed)).toBe(await booked(x, x.listed));
    expect(await held(x, x.unlisted)).toBe(await booked(x, x.unlisted));
  }

  it("exchanges all of a listed pair token the coin is not paired with, and books the token out and the SOL in", async () => {
    const x = await exchange();
    await payIn(x, x.listed, 2_000_000n);
    const before = await x.w.reader.getBalance(x.vault);

    const result = await go(x);
    // 2,000,000 units at 5 lamports each.
    expect(result).toMatchObject({ outcome: "CONVERTED", lamports: 10_000_000n, spent: [{ mint: x.listed.toBase58(), amount: 2_000_000n }] });
    expect(await held(x, x.listed)).toBe(0n);
    expect(await quoteTotals(database.db, x.campaignId, x.listed.toBase58())).toMatchObject({ deposited: 2_000_000n, converted: 2_000_000n, spentOnPurchases: 0n });

    const rows = await database.db.$queryRaw<Array<{ type: string; amount: string; memo: string | null }>>`SELECT "type"::text AS type, "amount"::text AS amount, "memo" FROM "LedgerEntry" WHERE "campaignId" = ${x.campaignId} AND "signature" = ${(result as { signature: string }).signature} ORDER BY 1`;
    expect(rows.map((r) => r.type)).toEqual(["DEPOSIT", "NETWORK_FEE"]);
    expect(rows[0]).toMatchObject({ amount: "10000000", memo: `PAIR_CONVERSION:${x.listed.toBase58()}` });
    // The vault is richer by what the exchange paid, less the fee it paid to send it. Nothing else moved.
    expect(await x.w.reader.getBalance(x.vault)).toBe(before + 10_000_000n + BigInt(rows[1]!.amount));
    expect(await held(x, x.coin)).toBe(0n);
    expect(await sent(x)).toEqual([{ status: "CONFIRMED" }]);
    // It is not presented as a creator-fee payout: no deposit row is written for it.
    expect(await database.db.feeDeposit.count({ where: { campaignId: x.campaignId, signature: (result as { signature: string }).signature } })).toBe(0);
    await expectBooks(x);

    expect(await go(x)).toEqual({ outcome: "NOTHING_TO_CONVERT" });
  });

  it("leaves a token Pump.fun does not list where it is", async () => {
    const x = await exchange();
    await payIn(x, x.unlisted, 3_000_000n);
    expect(await go(x)).toEqual({ outcome: "NOTHING_TO_CONVERT" });
    expect(x.converter.quotes).toBe(0);
    expect(await held(x, x.unlisted)).toBe(3_000_000n);
    expect(await sent(x)).toEqual([]);
    await expectBooks(x);
  });

  it("for a coin's own pair token, exchanges only a refill of SOL, and only when the vault is under the floor", async () => {
    // Enough SOL: the coin's own pair token is kept to buy the coin with.
    const rich = await exchange();
    rich.w.pump.quoteIsSol = false;
    rich.w.pump.quoteMint = rich.listed.toBase58();
    await payIn(rich, rich.listed, 100_000_000n);
    expect(await rich.w.reader.getBalance(rich.vault)).toBeGreaterThanOrEqual(PAIR_SOL_FLOOR_LAMPORTS);
    expect(await go(rich)).toEqual({ outcome: "NOTHING_TO_CONVERT" });
    expect(rich.converter.quotes).toBe(0);

    // 0.006 SOL: under the 0.01 floor. 24,000,000 lamports are missing up to the 0.03 target.
    const poor = await exchange(6_000_000n);
    poor.w.pump.quoteIsSol = false;
    poor.w.pump.quoteMint = poor.listed.toBase58();
    await payIn(poor, poor.listed, 100_000_000n);
    const result = await go(poor);
    // A tenth more than the price says: 24,000,000 × 1.1 ÷ 5 lamports a unit, plus one unit.
    expect(result).toMatchObject({ outcome: "CONVERTED", spent: [{ mint: poor.listed.toBase58(), amount: 5_280_001n }], lamports: 26_400_005n });
    expect(await held(poor, poor.listed)).toBe(94_719_999n);
    expect(await poor.w.reader.getBalance(poor.vault)).toBeGreaterThanOrEqual(PAIR_SOL_TARGET_LAMPORTS);
    await expectBooks(poor);
    // Refilled: the rest is left to buy the coin with.
    expect(await go(poor)).toEqual({ outcome: "NOTHING_TO_CONVERT" });
    expect(await held(poor, poor.listed)).toBe(94_719_999n);
  });

  it("refuses and leaves everything in place: pairing off, price impact, a stale quote, a quote that overpromises, too little to be worth it", async () => {
    const x = await exchange();
    await payIn(x, x.listed, 2_000_000n);
    const untouched = async () => {
      expect(await held(x, x.listed)).toBe(2_000_000n);
      expect(await booked(x, x.listed)).toBe(2_000_000n);
      expect(await sent(x)).toEqual([]);
    };
    x.w.ctx.pairingEnabled = false;
    expect(await go(x)).toEqual({ outcome: "SKIPPED", reason: "pairing is switched off" });
    x.w.ctx.pairingEnabled = true;

    x.converter.priceImpactBps = 900n;
    expect(await go(x)).toMatchObject({ outcome: "REJECTED", reason: expect.stringContaining("price impact 900 bps is over the limit") });
    x.converter.priceImpactBps = null;
    expect(await go(x)).toMatchObject({ outcome: "REJECTED", reason: expect.stringContaining("price impact is unknown") });
    x.converter.priceImpactBps = 10n;
    x.converter.quoteAgeMs = 60_000;
    expect(await go(x)).toMatchObject({ outcome: "REJECTED", reason: expect.stringContaining("stale") });
    x.converter.quoteAgeMs = 0;
    x.converter.overstateBy = 50_000n;
    expect(await go(x)).toMatchObject({ outcome: "REJECTED", reason: expect.stringContaining("below the minimum") });
    x.converter.overstateBy = 0n;
    // The same tokens at a thousandth of the price would pay 10,000 lamports: not worth a transaction.
    x.converter.lamportsPer1000 = 5n;
    expect(await go(x)).toMatchObject({ outcome: "REJECTED", reason: expect.stringContaining("that makes it worth sending") });
    x.converter.lamportsPer1000 = 5_000n;
    await untouched();
    await expectBooks(x);

    expect(await go(x)).toMatchObject({ outcome: "CONVERTED" });
    await expectBooks(x);
  });

  it("an exchange that landed before the worker died is booked once and never sent again", async () => {
    const x = await exchange();
    await payIn(x, x.listed, 2_000_000n);
    x.w.crashAt.name = "pair-conversion:broadcast";
    await expect(go(x)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await held(x, x.listed)).toBe(0n); // it did land
    expect(await booked(x, x.listed)).toBe(2_000_000n); // and is not on the books yet
    expect(await sent(x)).toEqual([{ status: "SUBMITTED" }]);

    const quotesBefore = x.converter.quotes;
    expect(await go(x, "recovery")).toMatchObject({ outcome: "CONVERTED", lamports: 10_000_000n, spent: [{ mint: x.listed.toBase58(), amount: 2_000_000n }] });
    expect(x.converter.quotes).toBe(quotesBefore); // resolved from the stored signature: no new quote, nothing new sent
    expect(await sent(x)).toEqual([{ status: "CONFIRMED" }]);
    await expectBooks(x);
  });

  it("an exchange that was signed but never sent is proven dead before a new one is made", async () => {
    const x = await exchange();
    await payIn(x, x.listed, 2_000_000n);
    x.w.crashAt.name = "pair-conversion:signed";
    await expect(go(x)).rejects.toBeInstanceOf(SimulatedCrash);
    expect(await held(x, x.listed)).toBe(2_000_000n);

    expect(await go(x, "recovery")).toMatchObject({ outcome: "CONVERTED", lamports: 10_000_000n });
    expect(await sent(x)).toEqual([{ status: "EXPIRED" }, { status: "CONFIRMED" }]);
    expect(await quoteTotals(database.db, x.campaignId, x.listed.toBase58())).toMatchObject({ converted: 2_000_000n });
    await expectBooks(x);
  });

  it("does nothing for a vault with too little SOL to send an exchange", async () => {
    const x = await exchange(3_000_000n);
    await payIn(x, x.listed, 2_000_000n);
    expect(await go(x)).toEqual({ outcome: "SKIPPED", reason: "the vault holds too little SOL to pay for an exchange" });
    expect(await sent(x)).toEqual([]);
  });
});

describe("collecting creator fees into the vault (TEST FIXTURE fee source)", () => {
  /** A campaign whose coin routes all creator fees to its vault, with `lamports` of fees waiting. */
  async function scenario(lamports: bigint, vaultSol = SOL / 20n) {
    const w = world();
    const { campaignId, vault, vaultAddress } = await register(w);
    w.pump.feeSharing = { address: "FixtureSharingConfig", version: 2, admin: w.creator.publicKey.toBase58(), adminRevoked: true, shareholders: [{ address: vaultAddress, shareBps: 10_000 }] };
    const source = new FixtureFeeSource(w.reader);
    w.ctx.feeSource = source;
    w.ctx.signer = withFixtureFeeCollection(w.ctx.signer, w.keys);
    if (vaultSol > 0n) await ingestSignature(w.ctx, await fund(w, vault, vaultSol));
    if (lamports > 0n) await source.accrue(vault, lamports);
    return { w, campaignId, vault, source };
  }
  const collect = (w: World, campaignId: string) => collectCreatorFees(w.ctx, campaignId, { jobId: `fees-${Math.random()}` });

  it("brings the fees in, books what arrived and what it cost, and wakes the campaign", async () => {
    const { w, campaignId, vault } = await scenario(SOL / 2n, SOL / 50n);
    expect(await stateOf(campaignId)).toBe("AWAITING_FUNDS");
    const before = await w.reader.getBalance(vault);

    const result = await collect(w, campaignId);
    expect(result).toMatchObject({ outcome: "COLLECTED", lamports: SOL / 2n });

    // Read with SQL: the Prisma client in this build environment predates the FEE_COLLECTION kind.
    const [row] = await database.db.$queryRaw<Array<{ kind: string; status: string; feeLamports: bigint }>>`SELECT "kind"::text AS kind, "status"::text AS status, "feeLamports" FROM "BlockchainTransaction" WHERE "campaignId" = ${campaignId}`;
    expect(row).toMatchObject({ kind: "FEE_COLLECTION", status: "CONFIRMED" });
    const fee = row!.feeLamports;
    expect(await w.reader.getBalance(vault)).toBe(before + SOL / 2n - fee);
    const deposit = await database.db.feeDeposit.findFirstOrThrow({ where: { campaignId, source: "VERIFIED_CREATOR_FEE" } });
    expect(deposit.amountLamports).toBe(SOL / 2n);
    await expectBooksMatchChain(w, campaignId, vault);
    expect(await stateOf(campaignId)).toBe("READY");
    expect(w.events.events.filter((e) => e.type === "deposit.confirmed")).toHaveLength(2);

    // The fees then pay for a round like any other deposit.
    await enroll(w, 3);
    expect(await run(w, campaignId)).toMatchObject({ outcome: "COMPLETED", recipients: 3 });
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("sends nothing when too little is waiting, when fees are not routed to the vault, or while execution is blocked", async () => {
    const { w, campaignId, vault } = await scenario(3_000_000n);
    const sentBefore = w.reader.sent.length;
    // 30% of 0.003 SOL is 0.0009 SOL for the vault: under the 0.001 SOL floor.
    const everything = w.pump.feeSharing!.shareholders;
    w.pump.feeSharing!.shareholders = [{ address: everything[0]!.address, shareBps: 3_000 }, { address: Keypair.generate().publicKey.toBase58(), shareBps: 7_000 }];
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "NOTHING_TO_COLLECT", pendingLamports: 900_000n });
    expect(w.reader.sent.length).toBe(sentBefore);

    w.pump.feeSharing = null;
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "SKIPPED" });

    w.blocks.push("GLOBAL_PAUSE");
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "SKIPPED" });
    expect(w.reader.sent.length).toBe(sentBefore);
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("books only the vault's own share when it is one of several shareholders", async () => {
    const { w, campaignId } = await scenario(3_000_000n);
    w.pump.feeSharing!.shareholders = [{ address: w.pump.feeSharing!.shareholders[0]!.address, shareBps: 2_500 }, { address: Keypair.generate().publicKey.toBase58(), shareBps: 7_500 }];
    // A quarter of 0.003 SOL is below the collection minimum: not worth a transaction yet.
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "NOTHING_TO_COLLECT", pendingLamports: 750_000n });
  });

  it("collects as soon as the vault's share reaches 0.001 SOL, and not one lamport earlier", async () => {
    expect(MIN_FEE_COLLECTION_LAMPORTS).toBe(1_000_000n);
    const { w, campaignId, vault } = await scenario(3_000_000n);
    const all = w.pump.feeSharing!.shareholders[0]!.address;
    const other = Keypair.generate().publicKey.toBase58();
    // 33.33% of 0.003 SOL is 999,900 lamports: one step under the floor.
    w.pump.feeSharing!.shareholders = [{ address: all, shareBps: 3_333 }, { address: other, shareBps: 6_667 }];
    expect(await collect(w, campaignId)).toEqual({ outcome: "NOTHING_TO_COLLECT", pendingLamports: 999_900n });
    // The whole 0.003 SOL is the vault's: collected.
    w.pump.feeSharing!.shareholders = [{ address: all, shareBps: 10_000 }];
    const before = await w.reader.getBalance(vault);
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "COLLECTED" });
    expect(await w.reader.getBalance(vault)).toBeGreaterThan(before);
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("never collects twice when the worker dies after the collection landed", async () => {
    const { w, campaignId, vault } = await scenario(SOL / 2n);
    w.crashAt.name = "fee-collection:broadcast";
    await expect(collect(w, campaignId)).rejects.toBeInstanceOf(SimulatedCrash);
    // It landed, but nothing is booked yet.
    expect(await database.db.feeDeposit.count({ where: { campaignId, source: "VERIFIED_CREATOR_FEE" } })).toBe(0);

    const sentBefore = w.reader.sent.length;
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "COLLECTED", lamports: SOL / 2n });
    expect(w.reader.sent.length).toBe(sentBefore); // resolved from the stored signature, nothing resent
    expect(await database.db.feeDeposit.count({ where: { campaignId, source: "VERIFIED_CREATOR_FEE" } })).toBe(1);
    await expectBooksMatchChain(w, campaignId, vault);
    // The indexer later walks the same signature: it is the vault's own transaction, not a new deposit.
    const signature = (await database.db.feeDeposit.findFirstOrThrow({ where: { campaignId, source: "VERIFIED_CREATOR_FEE" } })).signature;
    expect((await ingestSignature(w.ctx, signature)).recorded).toHaveLength(0);
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("a lost broadcast expires with nothing paid and nothing booked, and the next attempt collects", async () => {
    const { w, campaignId, vault } = await scenario(SOL / 2n);
    w.hooks.set("fee-collection:signed", async () => void (w.reader.dropNextSend = true));
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "NOTHING_TO_COLLECT" });
    await expectBooksMatchChain(w, campaignId, vault);
    w.hooks.clear();
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "COLLECTED", lamports: SOL / 2n });
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("does not broadcast a collection that fails in simulation", async () => {
    const { w, campaignId, vault, source } = await scenario(SOL / 2n);
    source.broken = true;
    const sentBefore = w.reader.sent.length;
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "FAILED" });
    expect(w.reader.sent.length).toBe(sentBefore);
    await expectBooksMatchChain(w, campaignId, vault);
  });

  it("stays out of the way of a round in flight and of a signer that is too old", async () => {
    const { w, campaignId } = await scenario(SOL / 2n);
    await database.db.campaign.update({ where: { id: campaignId }, data: { state: "DISTRIBUTING" } });
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "SKIPPED", reason: "campaign is DISTRIBUTING" });
    await database.db.campaign.update({ where: { id: campaignId }, data: { state: "READY" } });
    const real = w.ctx.signer;
    w.ctx.signer = { createVault: (label, refundAddress) => real.createVault(label, refundAddress), sign: (request) => real.sign(request) };
    expect(await collect(w, campaignId)).toMatchObject({ outcome: "SKIPPED" });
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

  it("where vault funds stay in the coin, a campaign cannot be closed and nothing is ever paid to the creator", async () => {
    const w = world();
    w.ctx.refundsEnabled = false;
    const { campaignId, vault } = await register(w);
    await ingestSignature(w.ctx, await fund(w, vault, SOL));
    const creatorBefore = await w.reader.getBalance(w.creator.publicKey);

    await expect(closeAs(w, campaignId)).rejects.toMatchObject({ code: "CLOSING_DISABLED" });
    await expect(applyCampaignAction(w.ctx, campaignId, "close", { wallet: "Owner", role: "OWNER" })).rejects.toMatchObject({ code: "CLOSING_DISABLED" });
    expect(await stateOf(campaignId)).toBe("READY");
    // Pausing still works; it stops rounds and releases nothing.
    expect(await applyCampaignAction(w.ctx, campaignId, "pause", { wallet: w.creator.publicKey.toBase58(), role: "CREATOR" })).toMatchObject({ state: "PAUSED" });

    // Even a campaign that is somehow CLOSED gets nothing back.
    await database.db.campaign.update({ where: { id: campaignId }, data: { state: "CLOSED" } });
    const sentBefore = w.reader.sent.length;
    expect(await refund(w, campaignId)).toMatchObject({ outcome: "SKIPPED", reason: expect.stringContaining("stay in the coin") });
    expect(w.reader.sent.length).toBe(sentBefore);
    expect(await w.reader.getBalance(w.creator.publicKey)).toBe(creatorBefore);
    await expectBooksMatchChain(w, campaignId, vault);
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

describe("the checked pair list (real mainnet pair tokens; TEST FIXTURE exchange quotes)", () => {
  /** Answers route questions from a script instead of asking Jupiter. It never builds anything that could be sent. */
  class ScriptedConverter implements PairConverter {
    readonly name = "TEST FIXTURE scripted quotes";
    readonly asked: PairConvertRequest[] = [];
    answers = new Map<string, Partial<ConvertQuote> | Error>();
    breaks = new Set<string>();
    async quote(request: PairConvertRequest): Promise<ConvertQuote> {
      this.asked.push(request);
      const answer = this.answers.get(request.quoteMint.toBase58());
      if (!answer || answer instanceof Error) throw answer ?? new Error("TEST FIXTURE: no route found");
      return { converter: this.name, quoteMint: request.quoteMint, spend: request.spend, expectedLamports: 30_000_000n, minLamports: 29_000_000n, priceImpactBps: 12n, fetchedAtMs: 0, instructions: [], lookupTables: [], venuePrograms: [], route: "TEST FIXTURE route", ...answer };
    }
    validate(quote: ConvertQuote) {
      return this.breaks.has(quote.quoteMint.toBase58()) ? [{ index: 2, rule: "PROGRAM_NOT_ALLOWED", detail: "TEST FIXTURE" }] : [];
    }
  }
  const NOT_A_MINT = "6z6GDdfb2AjR9ZhJmAUQ5cipJCVxQvLJhB2H8mCwTFBP";
  const { USDC, PUMP, GLDX, ZCAT } = RECORDED_PAIRS;

  /** The real recorded mints in the local chain, a central vault, and a scripted exchange. */
  async function checked() {
    const w = world();
    w.ctx.recipientMode = "BURN";
    w.ctx.refundsEnabled = false;
    w.ctx.pairingEnabled = true;
    const main = await registerCampaign(w.ctx, { mint: MINT, creatorWallet: w.creator.publicKey.toBase58(), settings: settings(), riskDisclosureVersion: "test" });
    w.ctx.central = { mainMint: MINT, shareBps: 3000 };
    for (const [address, account] of recordedPairAccounts()) w.reader.svm.setAccount(new PublicKey(address), { lamports: Number(account.lamports), data: account.data, owner: account.owner, executable: false });
    const converter = new ScriptedConverter();
    w.ctx.pairConverter = converter;
    const pauses: number[] = [];
    w.ctx.sleep = async (ms) => void pauses.push(ms);
    const listed = [...recordedPairList(), { mint: NOT_A_MINT, source: "quoteControl" as const, initialVirtualQuoteReserves: 500n }];
    const entry = (catalogue: PairCatalogue, mint: string) => catalogue.pairs.find((p) => p.mint === mint)!;
    return { w, converter, pauses, listed, entry, centralVault: main.vaultAddress };
  }

  it("reads each pair's name and issuer powers from its real mint, and never asks for a route for one the rules already refuse", async () => {
    const c = await checked();
    c.converter.answers.set(USDC, {});
    c.converter.answers.set(PUMP, {});
    const catalogue = await checkPairs(c.w.ctx, c.listed, { pauseMs: 1500 });

    expect(catalogue.pairs.map((p) => [p.symbol, p.name, p.decimals, p.status, p.reason, p.risks.join("+")])).toEqual([
      ["USDC", "USD Coin", 6, "AVAILABLE", null, "FREEZE_AUTHORITY"],
      ["PUMP", "Pump", 6, "AVAILABLE", null, "TRANSFER_HOOK"],
      ["GLDx", "Gold xStock", 8, "BLOCKED", "ISSUER_CONTROL", "FREEZE_AUTHORITY+PERMANENT_DELEGATE+PAUSABLE+TRANSFER_HOOK"],
      ["ZCAT", "Anonymous Cat", 9, "BLOCKED", "NOT_VERIFIED", "TRANSFER_FEE"],
      ["6z6G…TFBP", "6z6G…TFBP", null, "BLOCKED", "NOT_A_TOKEN", ""],
    ]);
    expect(c.entry(catalogue, GLDX).detail).toBe("PERMANENT_DELEGATE, PAUSABLE");
    expect(catalogue.builtAt).toBe(new Date(c.w.clock.ms).toISOString());

    // Only the two candidates were priced: a thousandth of Pump.fun's starting reserves, for the central vault, never moving its own coin.
    expect(c.converter.asked.map((r) => [r.quoteMint.toBase58(), r.spend, r.vault.toBase58(), r.mint.toBase58(), r.quoteTokenProgram.toBase58()])).toEqual([
      [USDC, 4_292_000n, c.centralVault, MINT, TOKEN_PROGRAM_ID.toBase58()],
      [PUMP, 1_312_979_781n, c.centralVault, MINT, "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"],
    ]);
    // One pause, between the two route questions.
    expect(c.pauses).toEqual([1500]);
  });

  it("refuses a token with a program attached to its transfers, before any route is asked for", async () => {
    const c = await checked();
    c.converter.answers.set(PUMP, {});
    // The real PUMP mint with a program written into its empty transfer-hook extension (a built case: no listed pair has one today).
    const real = recordedPairAccounts().get(PUMP)!;
    const bytes = Buffer.from(real.data);
    let offset = 166;
    while (bytes.readUInt16LE(offset) !== 14) offset += 4 + bytes.readUInt16LE(offset + 2);
    const program = Keypair.generate().publicKey;
    program.toBuffer().copy(bytes, offset + 4 + 32);
    c.w.reader.svm.setAccount(new PublicKey(PUMP), { lamports: Number(real.lamports), data: bytes, owner: real.owner, executable: false });

    const e = c.entry(await checkPairs(c.w.ctx, c.listed), PUMP);
    expect([e.status, e.reason, e.detail]).toEqual(["BLOCKED", "NOT_VERIFIED", `transfer program ${program.toBase58()}`]);
    expect(c.converter.asked.some((r) => r.quoteMint.toBase58() === PUMP)).toBe(false);
  });

  it("offers a pair only when a route to SOL exists, passes the exchange rules, pays enough and moves the price little", async () => {
    const c = await checked();
    const verdictOf = async (mint: string) => {
      const e = c.entry(await checkPairs(c.w.ctx, c.listed), mint);
      return [e.status, e.reason, e.detail];
    };

    // No route at all.
    expect(await verdictOf(USDC)).toEqual(["BLOCKED", "NO_ROUTE_TO_SOL", "TEST FIXTURE: no route found"]);
    // A route that breaks the exchange rules.
    c.converter.answers.set(USDC, {});
    c.converter.breaks.add(USDC);
    expect(await verdictOf(USDC)).toEqual(["BLOCKED", "NO_ROUTE_TO_SOL", "the route breaks the exchange rules: PROGRAM_NOT_ALLOWED"]);
    c.converter.breaks.clear();
    // A route that pays less than an exchange is worth.
    c.converter.answers.set(USDC, { expectedLamports: 999_999n });
    expect((await verdictOf(USDC)).slice(0, 2)).toEqual(["BLOCKED", "NO_ROUTE_TO_SOL"]);
    // A route that moves the price more than the limit.
    c.converter.answers.set(USDC, { priceImpactBps: c.w.ctx.limits.maxPriceImpactBps + 1n });
    expect((await verdictOf(USDC)).slice(0, 2)).toEqual(["BLOCKED", "NO_ROUTE_TO_SOL"]);
    // Exactly at both limits: offered.
    c.converter.answers.set(USDC, { expectedLamports: 1_000_000n, priceImpactBps: c.w.ctx.limits.maxPriceImpactBps });
    expect(await verdictOf(USDC)).toEqual(["AVAILABLE", null, "TEST FIXTURE route: 4292000 base units -> 1000000 lamports"]);
    // An exchange that does not report price impact is judged on the rest.
    c.converter.answers.set(USDC, { priceImpactBps: null });
    expect((await verdictOf(USDC))[0]).toBe("AVAILABLE");
  });

  it("keeps a pair through an exchange outage for a day after its route last passed, but never one whose route is answered and fails", async () => {
    const c = await checked();
    c.converter.answers.set(USDC, {});
    c.converter.answers.set(PUMP, {});
    const first = await checkPairs(c.w.ctx, c.listed);
    const passedAt = new Date(c.w.clock.ms).toISOString();
    expect([c.entry(first, USDC).routeCheckedAt, c.entry(first, GLDX).routeCheckedAt]).toEqual([passedAt, null]);

    // An hour later the exchange cannot be asked about USDC, and answers that PUMP's route now breaks the rules.
    c.w.clock.ms += 3_600_000;
    c.converter.answers.set(USDC, new Error("TEST FIXTURE: exchange unreachable"));
    c.converter.breaks.add(PUMP);
    const second = await checkPairs(c.w.ctx, c.listed, { previous: first });
    expect([c.entry(second, USDC).status, c.entry(second, USDC).routeCheckedAt]).toEqual(["AVAILABLE", passedAt]);
    expect(c.entry(second, USDC).detail).toContain("exchange unreachable");
    expect([c.entry(second, PUMP).status, c.entry(second, PUMP).reason]).toEqual(["BLOCKED", "NO_ROUTE_TO_SOL"]);
    // Without the earlier list there is nothing to keep.
    expect(c.entry(await checkPairs(c.w.ctx, c.listed), USDC).status).toBe("BLOCKED");

    // Still unreachable a day after the route last passed: kept at exactly a day, dropped a moment later.
    c.w.clock.ms = Date.parse(passedAt) + PAIR_CATALOGUE_MAX_AGE_MS;
    const third = await checkPairs(c.w.ctx, c.listed, { previous: second });
    expect(c.entry(third, USDC).status).toBe("AVAILABLE");
    c.w.clock.ms += 1;
    expect(c.entry(await checkPairs(c.w.ctx, c.listed, { previous: third }), USDC).status).toBe("BLOCKED");
    // A pair that was refused before is never brought back by an outage.
    c.w.clock.ms = Date.parse(passedAt) + 2 * 3_600_000;
    c.converter.breaks.clear();
    c.converter.answers.set(PUMP, new Error("TEST FIXTURE: exchange unreachable"));
    expect(c.entry(await checkPairs(c.w.ctx, c.listed, { previous: second }), PUMP).status).toBe("BLOCKED");
  });

  it("adds a logo, market cap and liquidity from DexScreener to approved pairs only, and changes no verdict when it cannot be asked", async () => {
    const c = await checked();
    c.converter.answers.set(USDC, {});
    c.converter.answers.set(PUMP, {});
    // The shape of a real answer of GET /tokens/v1/solana/{addresses} (read 2026-12-22), cut to the fields used, with extra pools added.
    const cdn = "https://cdn.dexscreener.com/cms/images/913e72ef4901644569197a61dd198656ab488e9cd648a326fc2fca21b0d2521d?width=800&height=800&quality=95&format=auto";
    const asked: string[] = [];
    let answer: unknown = [
      { baseToken: { address: USDC, symbol: "USDC" }, liquidity: { usd: 449_260.06 }, marketCap: 69_161_991_356, info: { imageUrl: cdn } },
      // A second, smaller pool of the same token: the larger one speaks for it.
      { baseToken: { address: USDC, symbol: "USDC" }, liquidity: { usd: 12.5 }, marketCap: 1, info: { imageUrl: "https://cdn.dexscreener.com/other" } },
      // A logo from somewhere else is dropped; the figures are kept.
      { baseToken: { address: PUMP, symbol: "PUMP" }, liquidity: { usd: 18_083_349.11 }, marketCap: 868_367_111, info: { imageUrl: "https://evil.example/logo.png" } },
      // A pool where the token is on the other side, a token nobody asked about, and rubbish.
      { baseToken: { address: Keypair.generate().publicKey.toBase58() }, quoteToken: { address: USDC }, liquidity: { usd: 9e9 }, marketCap: 9e9 },
      { baseToken: { address: GLDX }, liquidity: { usd: 5 }, marketCap: 5 },
      null,
    ];
    let status = 200;
    c.w.ctx.pairMarket = new DexScreenerPairMarket({ fetch: (async (url: string) => (asked.push(url), { ok: status === 200, status, json: async () => answer })) as unknown as typeof fetch });

    const first = await checkPairs(c.w.ctx, c.listed);
    // One request, for the approved pairs only: a refused token is never looked up.
    expect(asked).toEqual([`https://api.dexscreener.com/tokens/v1/solana/${USDC},${PUMP}`]);
    const at = new Date(c.w.clock.ms).toISOString();
    expect(c.entry(first, USDC).market).toEqual({ marketCapUsd: 69_161_991_356, liquidityUsd: 449_260, imageUrl: cdn, at });
    expect(c.entry(first, PUMP).market).toEqual({ marketCapUsd: 868_367_111, liquidityUsd: 18_083_349, imageUrl: null, at });
    expect(c.entry(first, GLDX).market).toBeUndefined();

    // Later the service is down: every verdict stands and the earlier figures are kept, with their own time.
    c.w.clock.ms += 3 * 3_600_000;
    status = 503;
    const second = await checkPairs(c.w.ctx, c.listed, { previous: first });
    expect(second.pairs.map((p) => p.status)).toEqual(first.pairs.map((p) => p.status));
    expect(c.entry(second, USDC).market).toEqual(c.entry(first, USDC).market);
    // With nothing earlier to keep, there are simply no figures.
    expect(c.entry(await checkPairs(c.w.ctx, c.listed), USDC).market).toBeNull();
    // Nonsense figures are left out, never shown.
    status = 200;
    answer = [{ baseToken: { address: USDC }, liquidity: { usd: -4 }, marketCap: "a lot", info: { imageUrl: "javascript:alert(1)" } }];
    expect(c.entry(await checkPairs(c.w.ctx, c.listed), USDC).market).toEqual({ marketCapUsd: null, liquidityUsd: null, imageUrl: null, at: new Date(c.w.clock.ms).toISOString() });
  });

  it("offers nothing when there is no exchange, or no central vault to check a route for", async () => {
    const c = await checked();
    c.converter.answers.set(USDC, {});
    c.w.ctx.central = { mainMint: null, shareBps: 3000 };
    const noVault = await checkPairs(c.w.ctx, c.listed);
    expect(noVault.pairs.filter((p) => p.status === "AVAILABLE")).toEqual([]);
    expect([c.entry(noVault, USDC).reason, c.entry(noVault, GLDX).reason]).toEqual(["NO_EXCHANGE", "ISSUER_CONTROL"]);
    expect(c.converter.asked).toEqual([]);

    c.w.ctx.central = { mainMint: MINT, shareBps: 3000 };
    delete c.w.ctx.pairConverter;
    const noExchange = await checkPairs(c.w.ctx, c.listed);
    expect(noExchange.pairs.filter((p) => p.status === "AVAILABLE")).toEqual([]);
    expect(c.entry(noExchange, PUMP).reason).toBe("NO_EXCHANGE");
  });

  it("is used as stored for a day and not a moment longer, and anything unreadable counts as no list", async () => {
    const c = await checked();
    c.converter.answers.set(USDC, {});
    const stored = JSON.stringify(await checkPairs(c.w.ctx, c.listed));
    const built = c.w.clock.ms;
    c.w.ctx.pairCatalogue = async () => parsePairCatalogue(stored, new Date(c.w.clock.ms));

    expect(await pairVerdict(c.w.ctx, USDC)).toMatchObject({ allowed: true, pair: { symbol: "USDC" } });
    expect(await pairVerdict(c.w.ctx, ZCAT)).toEqual({ allowed: false, message: "The pair token ZCAT is not supported here: it withholds a fee on transfers or runs an issuer's program on them, which has not been verified with this mechanism." });
    expect(await pairVerdict(c.w.ctx, Keypair.generate().publicKey.toBase58())).toEqual({ allowed: false, message: "This pair is not on the checked list of Pump.fun pairs." });

    c.w.clock.ms = built + PAIR_CATALOGUE_MAX_AGE_MS;
    expect((await pairVerdict(c.w.ctx, USDC)).allowed).toBe(true);
    c.w.clock.ms = built + PAIR_CATALOGUE_MAX_AGE_MS + 1;
    expect(await pairVerdict(c.w.ctx, USDC)).toEqual({ allowed: false, message: "The pairs have not been checked yet. Until they are, only SOL-paired coins are supported." });

    for (const raw of [null, "", "not json", "{}", JSON.stringify({ builtAt: "yesterday", pairs: [] }), JSON.stringify({ builtAt: new Date(built).toISOString(), pairs: "all" })]) expect(parsePairCatalogue(raw, new Date(built))).toBeNull();

    // Switched off, an approved list changes nothing.
    c.w.clock.ms = built;
    c.w.ctx.pairingEnabled = false;
    expect(await pairVerdict(c.w.ctx, USDC)).toEqual({ allowed: false, message: "Only SOL-paired Pump.fun coins are supported." });
  });
});
