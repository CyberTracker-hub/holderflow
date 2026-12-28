/**
 * API integration tests: the real Fastify app against a real PostgreSQL (embedded) and a
 * local Solana VM. Redis/BullMQ are replaced by in-process implementations of the same
 * interfaces; the liquidity venue and Pump state are labeled fixtures (see engine tests).
 */
import { SigningCore, type PumpState } from "@holderflow/blockchain";
import { FixturePairConverter, FixturePairVenue, LiteSvmChainReader, MEMO_PROGRAM_ID, MemoryKeyStore, MemorySpendLog, PUMP_STATE_NOT_PUMP, WrapFixtureAdapter, createTestMint, sendTestTransaction, withFixturePairSwap } from "@holderflow/blockchain/testing";
import { loadEnv } from "@holderflow/config";
import { startTestDatabase, type TestDatabase } from "@holderflow/database/testing";
import { appendLedger, appendTokenBurn } from "@holderflow/database";
import { DEFAULT_LIMITS, computeCampaignAnalytics, convertPairTokens, ingestSignature, runCampaignRound, silentLogger, type EngineContext } from "@holderflow/engine";
import { MemoryNonceStore } from "@holderflow/security";
import { DEFAULT_CAMPAIGN_SETTINGS, RISK_DISCLOSURE_VERSION, type AuthAction } from "@holderflow/types";
import { NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import bs58 from "bs58";
import type { FastifyInstance } from "fastify";
import nacl from "tweetnacl";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app";
import type { ApiDeps } from "./deps";
import { creditFor, sweepResidents } from "./residents";
import { dice, outcomeOf } from "./routes/village";
import { MemoryCache, MemoryHub, MemoryQueue, memoryHealth } from "./memory";
import { PinataMetadataStorage, sniffImage } from "./metadata";

const SOL = 1_000_000_000n;
const MINT = NATIVE_MINT.toBase58();
const WEBHOOK_SECRET = "Bearer webhook-secret-0123456789";
const csrf = { "x-hf-csrf": "1" };

let database: TestDatabase;
let app: FastifyInstance;
/** What the app was built with, for the parts of the API that run on a timer in production. */
let apiDeps: ApiDeps;
let ctx: EngineContext;
let keys: MemoryKeyStore;
let reader: LiteSvmChainReader;
/** The API's cache runs on this clock, so a test can let cached chain readings expire. */
const cacheClock = { ms: Date.now() };
/** Makes the local chain report `supply` for a mint, as a burn (or a mint) by anyone would. */
function setChainSupply(mint: string, supply: bigint): void {
  const key = new PublicKey(mint);
  const account = reader.svm.getAccount(key);
  if (!account) throw new Error("the fixture mint does not exist on the local chain");
  const data = Buffer.from(account.data);
  data.writeBigUInt64LE(supply, 36);
  reader.svm.setAccount(key, { ...account, data });
}
let queue: MemoryQueue;
let hub: MemoryHub;
let creator: Keypair;
const owner = Keypair.generate();
const operator = Keypair.generate();

async function boot() {
  reader = new LiteSvmChainReader();
  queue = new MemoryQueue();
  hub = new MemoryHub();
  creator = Keypair.generate();
  const signer = new SigningCore({
    reader,
    keys: (keys = new MemoryKeyStore()),
    spendLog: new MemorySpendLog(),
    limits: { maxLamportsPerTransaction: 2n * SOL, maxLamportsPerDay: 20n * SOL, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, allowedVenuePrograms: new Set([MEMO_PROGRAM_ID.toBase58()]) },
    killSwitch: () => false,
    audit: () => {},
  });
  // FIXTURE: Pump state naming `creator` as creator of record for the test token.
  const pump: PumpState = { ...PUMP_STATE_NOT_PUMP, venue: "PUMP_BONDING_CURVE", bondingCurve: "FixtureCurve", quoteIsSol: true, quoteMint: null, creator: creator.publicKey.toBase58() };
  const env = loadEnv({
    NODE_ENV: "test",
    // Closing and refunds are off by default; this suite covers them, so they are switched on here.
    CREATOR_REFUNDS_ENABLED: "true",
    DATABASE_URL: database.url,
    REDIS_URL: "redis://unused",
    SOLANA_RPC_URL: "http://localhost:8899",
    NEXT_PUBLIC_SOLANA_NETWORK: "localnet",
    SESSION_SECRET: "s".repeat(48),
    HELIUS_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ADMIN_WALLETS: `${owner.publicKey.toBase58()}:OWNER,${operator.publicKey.toBase58()}:OPERATOR`,
  });
  ctx = {
    db: database.db,
    reader,
    signer,
    adapters: [new WrapFixtureAdapter({ reader, signer, sleep: async () => reader.advanceBlocks(200) })],
    events: hub,
    limits: { ...DEFAULT_LIMITS, operationalReserveLamports: SOL / 50n, globalMaxRoundLamports: SOL, globalMaxDailyLamports: 5n * SOL, maxSlippageBps: 300n, maxPriceImpactBps: 500n, maxPriorityFeeMicroLamports: 200_000n },
    network: "localnet",
    refundsEnabled: true,
    executionBlocks: async () => [],
    readPumpState: async () => pump,
    now: () => new Date(),
    sleep: async () => reader.advanceBlocks(200),
    logger: silentLogger,
  };
  apiDeps = { env, ctx, nonces: new MemoryNonceStore(), queue, hub, cache: new MemoryCache(() => cacheClock.ms), metadata: null, health: memoryHealth, adminWallets: new Map([[owner.publicKey.toBase58(), "OWNER"], [operator.publicKey.toBase58(), "OPERATOR"]]), inactive: ["test"] };
  app = await buildApp(apiDeps);
}

/** Requests a challenge and signs it with the wallet, exactly as a browser wallet would. */
async function proofFor(wallet: Keypair, action: AuthAction, resource?: string) {
  const address = wallet.publicKey.toBase58();
  const challenge = await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: { address, action, resource } });
  expect(challenge.statusCode).toBe(200);
  const { message } = challenge.json() as { message: string };
  return { address, message, signature: bs58.encode(nacl.sign.detached(new TextEncoder().encode(message), wallet.secretKey)) };
}

async function signIn(wallet: Keypair, action: "SIGN_IN" | "ADMIN_SIGN_IN" = "SIGN_IN"): Promise<Record<string, string>> {
  const response = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: await proofFor(wallet, action) });
  expect(response.statusCode).toBe(200);
  const cookie = response.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  return { cookie, ...csrf };
}

async function registerCampaign(wallet = creator, mint = MINT) {
  const proof = await proofFor(wallet, "REGISTER_CAMPAIGN", mint);
  return app.inject({ method: "POST", url: "/v1/campaigns", payload: { mint, settings: { ...DEFAULT_CAMPAIGN_SETTINGS, eligibility: { minTransactionCount: 0, minWalletAgeDays: 0, activeWithinDays: 0 }, intervalSeconds: 60 }, acceptedRiskDisclosureVersion: RISK_DISCLOSURE_VERSION, proof } });
}

beforeAll(async () => {
  database = await startTestDatabase();
}, 120_000);
afterAll(async () => {
  await app?.close();
  await database?.stop();
});
beforeEach(async () => {
  await app?.close();
  await database.reset();
  await boot();
});

describe("health and documentation", () => {
  it("reports component health and that execution is a separate switch", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "ok", network: "localnet", checks: { database: true, redis: true, rpc: true }, demoMode: false });
  });

  it("serves an OpenAPI document covering the public surface", async () => {
    const doc = (await app.inject({ method: "GET", url: "/v1/openapi.json" })).json() as { paths: Record<string, unknown> };
    for (const path of ["/v1/stats", "/v1/tokens/{mint}", "/v1/auth/challenge", "/v1/campaigns", "/v1/recipients/enroll", "/v1/launch/prepare", "/v1/leaderboard"]) expect(doc.paths[path]).toBeDefined();
  });

  it("sets security headers and a JSON 404 without leaking internals", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/nope" });
    expect(response.statusCode).toBe(404);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(response.json()).toEqual({ error: { code: "NOT_FOUND", message: "Route not found." } });
  });
});

describe("authentication", () => {
  it("signs a wallet in with a domain-bound, single-use challenge", async () => {
    const wallet = Keypair.generate();
    const proof = await proofFor(wallet, "SIGN_IN");
    expect(proof.message).toContain("localhost:3000 asks you to approve this request with your Solana wallet:");
    expect(proof.message).toMatch(/Nonce: \S+\nIssued At: .+\nExpiration Time: .+\nAction: SIGN_IN/);

    const ok = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: proof });
    expect(ok.statusCode).toBe(200);
    const cookie = ok.cookies.find((c) => c.name === "hf_session")!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Strict" });

    const session = await app.inject({ method: "GET", url: "/v1/auth/session", headers: { cookie: `hf_session=${cookie.value}` } });
    expect(session.json()).toMatchObject({ address: wallet.publicKey.toBase58() });

    // Replaying the same signed message fails: the nonce is gone.
    const replay = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: proof });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe("CHALLENGE_UNKNOWN_OR_USED_NONCE");
  });

  it("rejects a signature by another key and records the failed attempt", async () => {
    const wallet = Keypair.generate();
    const proof = await proofFor(wallet, "SIGN_IN");
    const forged = bs58.encode(nacl.sign.detached(new TextEncoder().encode(proof.message), Keypair.generate().secretKey));
    const response = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: { ...proof, signature: forged } });
    expect(response.statusCode).toBe(401);
    expect(await database.db.auditLog.count({ where: { action: "AUTH_FAILED" } })).toBe(1);
  });

  it("rate-limits challenge requests", async () => {
    const address = Keypair.generate().publicKey.toBase58();
    const codes: number[] = [];
    for (let i = 0; i < 25; i++) codes.push((await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: { address, action: "SIGN_IN" } })).statusCode);
    expect(codes.filter((c) => c === 200)).toHaveLength(20);
    expect(codes.at(-1)).toBe(429);
  });

  it("validates input and never echoes it back", async () => {
    const response = await app.inject({ method: "POST", url: "/v1/auth/challenge", payload: { address: "<script>alert(1)</script>", action: "SIGN_IN" } });
    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain("<script>");
  });

  it("names the site the wallet is on in the message: the Igloo site for a visitor there, never a site it does not serve", async () => {
    const both = await buildApp({ ...apiDeps, env: { ...apiDeps.env, IGLOO_DOMAIN: "igloo.example" } });
    const wallet = Keypair.generate();
    const address = wallet.publicKey.toBase58();
    const ask = async (origin?: string) => ((await both.inject({ method: "POST", url: "/v1/auth/challenge", headers: origin ? { origin } : {}, payload: { address, action: "SIGN_IN" } })).json() as { message: string }).message;
    const main = new URL(apiDeps.env.NEXT_PUBLIC_APP_URL).host;
    expect(await ask("https://igloo.example")).toMatch(/^igloo\.example asks you/);
    expect(await ask()).toMatch(new RegExp(`^${main.replace(/\./g, "\\.")} asks you`));
    expect(await ask("https://elsewhere.example")).not.toContain("elsewhere.example");
    // The message signed on the Igloo site signs the visitor in.
    const message = await ask("https://igloo.example");
    const verify = await both.inject({ method: "POST", url: "/v1/auth/verify", payload: { address, message, signature: bs58.encode(nacl.sign.detached(new TextEncoder().encode(message), wallet.secretKey)) } });
    expect(verify.statusCode).toBe(200);
    await both.close();
  });
});

describe("campaign registration and creator controls", () => {
  it("registers only for the on-chain creator, with a proof bound to the mint", async () => {
    // A wallet that can sign but is not the creator of record.
    const impostor = await registerCampaign(Keypair.generate());
    expect(impostor.statusCode).toBe(403);
    expect(impostor.json().error.code).toBe("CREATOR_NOT_VERIFIED");

    // A creator proof for a different mint cannot be used for this one.
    const wrongMint = await proofFor(creator, "REGISTER_CAMPAIGN", Keypair.generate().publicKey.toBase58());
    const bound = await app.inject({ method: "POST", url: "/v1/campaigns", payload: { mint: MINT, settings: DEFAULT_CAMPAIGN_SETTINGS, acceptedRiskDisclosureVersion: RISK_DISCLOSURE_VERSION, proof: wrongMint } });
    expect(bound.json().error.code).toBe("CHALLENGE_RESOURCE_MISMATCH");

    // A plain sign-in proof is not a registration proof.
    const signInProof = await proofFor(creator, "SIGN_IN");
    const wrongAction = await app.inject({ method: "POST", url: "/v1/campaigns", payload: { mint: MINT, settings: DEFAULT_CAMPAIGN_SETTINGS, acceptedRiskDisclosureVersion: RISK_DISCLOSURE_VERSION, proof: signInProof } });
    expect(wrongAction.json().error.code).toBe("CHALLENGE_ACTION_MISMATCH");

    const ok = await registerCampaign();
    expect(ok.statusCode).toBe(201);
    const { campaignId, vaultAddress } = ok.json() as { campaignId: string; vaultAddress: string };
    expect(new PublicKey(vaultAddress).toBase58()).toBe(vaultAddress);
    expect((await registerCampaign()).statusCode).toBe(409);

    const detail = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}` })).json();
    expect(detail).toMatchObject({ campaignId, state: "AWAITING_FUNDS", vault: { address: vaultAddress, custody: "CUSTODIAL_ISOLATED_SIGNER" }, feeRouting: { status: "NOT_CONFIGURED" } });
    expect(detail.vault.custodyExplanation).toContain("Custodial");
    expect(hub.log.map((e) => e.type)).toContain("campaign.registered");
  });

  it("requires acceptance of the current risk disclosure", async () => {
    const proof = await proofFor(creator, "REGISTER_CAMPAIGN", MINT);
    const response = await app.inject({ method: "POST", url: "/v1/campaigns", payload: { mint: MINT, settings: DEFAULT_CAMPAIGN_SETTINGS, acceptedRiskDisclosureVersion: "1999-01-01", proof } });
    expect(response.statusCode).toBe(409);
  });

  it("previews a token with blocking reasons instead of accepting it silently", async () => {
    const preview = (await app.inject({ method: "GET", url: `/v1/campaigns/preview/${Keypair.generate().publicKey.toBase58()}` })).json();
    expect(preview.registrable).toBe(false);
    expect(preview.blocking[0]).toContain("No account exists");
  });

  it("protects creator endpoints: session, CSRF header, ownership — and audits changes", async () => {
    const { campaignId } = (await registerCampaign()).json() as { campaignId: string };
    const url = `/v1/campaigns/${campaignId}`;
    expect((await app.inject({ method: "POST", url: `${url}/pause` })).statusCode).toBe(401);

    const mine = await signIn(creator);
    const noCsrf = await app.inject({ method: "POST", url: `${url}/pause`, headers: { cookie: mine.cookie! } });
    expect(noCsrf.json().error.code).toBe("CSRF");

    const stranger = await signIn(Keypair.generate());
    expect((await app.inject({ method: "POST", url: `${url}/pause`, headers: stranger })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url, headers: stranger })).statusCode).toBe(403);

    expect((await app.inject({ method: "POST", url: `${url}/pause`, headers: mine })).json()).toEqual({ state: "PAUSED", pauseRequested: true });
    expect((await app.inject({ method: "POST", url: `${url}/resume`, headers: mine })).json()).toEqual({ state: "AWAITING_FUNDS", pauseRequested: false });
    expect(queue.rounds).toEqual([{ campaignId, trigger: "MANUAL" }]);

    const patch = await app.inject({ method: "PATCH", url: `${url}/settings`, headers: mine, payload: { ...DEFAULT_CAMPAIGN_SETTINGS, maxRecipientsPerRound: 7 } });
    expect(patch.statusCode).toBe(200);
    expect(patch.json()).toMatchObject({ maxRecipientsPerRound: 7, version: 2 });
    const tooLoose = await app.inject({ method: "PATCH", url: `${url}/settings`, headers: mine, payload: { ...DEFAULT_CAMPAIGN_SETTINGS, slippageBps: 4_000 } });
    expect(tooLoose.statusCode).toBe(422);

    const view = (await app.inject({ method: "GET", url, headers: mine })).json();
    expect(view.audit.map((a: { action: string }) => a.action)).toEqual(expect.arrayContaining(["CAMPAIGN_REGISTERED", "CAMPAIGN_PAUSE", "CAMPAIGN_RESUME", "CAMPAIGN_SETTINGS_UPDATED"]));
  });
});

describe("routing creator fees to the vault from the site", () => {
  it("builds the one permitted transaction for the creator and relays nothing else", async () => {
    const { campaignId, vaultAddress } = (await registerCampaign()).json() as { campaignId: string; vaultAddress: string };
    const url = `/v1/campaigns/${campaignId}/fee-routing`;
    const mine = await signIn(creator);
    const stranger = await signIn(Keypair.generate());

    expect((await app.inject({ method: "POST", url: `${url}/prepare`, headers: stranger })).statusCode).toBe(403);
    const prepared = await app.inject({ method: "POST", url: `${url}/prepare`, headers: mine });
    expect(prepared.statusCode).toBe(200);
    const body = prepared.json() as { transaction: string; simulationError: string | null };
    // The local VM has no Pump programs, so the simulation reports a failure instead of pretending.
    expect(body.simulationError).toBeTruthy();

    const { VersionedTransaction, TransactionMessage } = await import("@solana/web3.js");
    const transaction = VersionedTransaction.deserialize(Buffer.from(body.transaction, "base64"));
    expect(transaction.message.staticAccountKeys[0]!.toBase58()).toBe(creator.publicKey.toBase58());
    // The vault is named inside the instruction itself, as the one shareholder.
    expect(Buffer.from(transaction.message.serialize()).includes(new PublicKey(vaultAddress).toBuffer())).toBe(true);
    transaction.sign([creator]);
    const wire = Buffer.from(transaction.serialize()).toString("base64");

    // Someone else cannot use the creator's signed transaction, and the creator cannot send something else through this door.
    expect((await app.inject({ method: "POST", url: `${url}/send`, headers: stranger, payload: { transaction: wire } })).statusCode).toBe(403);
    const { blockhash } = await reader.getLatestBlockhash();
    const other = new VersionedTransaction(new TransactionMessage({ payerKey: creator.publicKey, recentBlockhash: blockhash, instructions: [SystemProgram.transfer({ fromPubkey: creator.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })] }).compileToV0Message());
    other.sign([creator]);
    const refused = await app.inject({ method: "POST", url: `${url}/send`, headers: mine, payload: { transaction: Buffer.from(other.serialize()).toString("base64") } });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ error: { code: "NOT_FEE_ROUTING" } });

    // The right transaction passes the check and is then stopped by simulation (no Pump program here): nothing is broadcast.
    const sentBefore = reader.sent.length;
    const stopped = await app.inject({ method: "POST", url: `${url}/send`, headers: mine, payload: { transaction: wire } });
    expect(stopped.statusCode).toBe(422);
    expect(stopped.json()).toMatchObject({ error: { code: "WOULD_FAIL" } });
    expect(reader.sent.length).toBe(sentBefore);
  });
});

describe("pairs a new coin can be launched with", () => {
  const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const stock = "Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re";
  /** TEST FIXTURE list: production builds it from chain and real route checks. */
  const catalogue = () => ({
    builtAt: "2026-12-22T12:00:00.000Z",
    pairs: [
      { mint: usdc, symbol: "USDC", name: "USD Coin", decimals: 6, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", source: "global" as const, mintable: true, risks: ["FREEZE_AUTHORITY" as const], status: "AVAILABLE" as const, reason: null, detail: "operator-only route text", routeCheckedAt: "2026-12-22T12:00:00.000Z", market: { marketCapUsd: 69_161_991_356, liquidityUsd: 449_260, imageUrl: "https://cdn.dexscreener.com/cms/images/x", at: "2026-12-22T12:00:00.000Z" } },
      { mint: stock, symbol: "GLDx", name: "Gold xStock", decimals: 8, tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", source: "quoteControl" as const, mintable: true, risks: ["PERMANENT_DELEGATE" as const, "PAUSABLE" as const], status: "BLOCKED" as const, reason: "ISSUER_CONTROL" as const, detail: "PERMANENT_DELEGATE, PAUSABLE", routeCheckedAt: null },
    ],
  });
  const launch = (quoteMint?: string) => ({ name: "Paired", symbol: "PAIR", uri: "https://example.org/m.json", mint: Keypair.generate().publicKey.toBase58(), ...(quoteMint ? { quoteMint } : {}) });

  it("lists nothing while pairing is off or unchecked, then the approved pairs and the refused ones with a reason", async () => {
    try {
      ctx.pairCatalogue = async () => catalogue();
      // Off: an existing list changes nothing.
      expect((await app.inject({ method: "GET", url: "/v1/pairs" })).json()).toEqual({ enabled: false, testPhase: false, checkedAt: null, pairs: [], marketSource: null, notOffered: [] });
      // On, but nothing checked yet.
      ctx.pairingEnabled = true;
      ctx.pairCatalogue = async () => null;
      expect((await app.inject({ method: "GET", url: "/v1/pairs" })).json()).toEqual({ enabled: true, testPhase: false, checkedAt: null, pairs: [], marketSource: null, notOffered: [] });
      // On and checked.
      ctx.pairCatalogue = async () => catalogue();
      const listed = await app.inject({ method: "GET", url: "/v1/pairs" });
      expect(listed.json()).toEqual({
        enabled: true,
        testPhase: false,
        checkedAt: "2026-12-22T12:00:00.000Z",
        pairs: [{ mint: usdc, symbol: "USDC", name: "USD Coin", decimals: 6, mintable: true, risks: ["FREEZE_AUTHORITY"], marketCapUsd: 69_161_991_356, liquidityUsd: 449_260, imageUrl: "https://cdn.dexscreener.com/cms/images/x" }],
        // The figures are named after where they come from; without a market service there is no name to give.
        marketSource: null,
        notOffered: [{ mint: stock, symbol: "GLDx", reason: "ISSUER_CONTROL" }],
      });
      // The operator's notes on each route never leave the server.
      expect(listed.body).not.toContain("operator-only");
    } finally {
      delete ctx.pairingEnabled;
      delete ctx.pairCatalogue;
    }
  });

  it("during the test phase, shows the selector to and builds a paired launch for the owner wallet only", async () => {
    const mine = await signIn(creator);
    const boss = await signIn(owner);
    const prepare = async (headers: Record<string, string>) => (await app.inject({ method: "POST", url: "/v1/launch/prepare", headers, payload: launch(usdc) })).json() as { error?: { code: string; message: string } };
    const enabledFor = async (headers?: Record<string, string>) => ((await app.inject({ method: "GET", url: "/v1/pairs", ...(headers ? { headers } : {}) })).json() as { enabled: boolean; testPhase: boolean; pairs: unknown[] });
    try {
      ctx.pairingEnabled = true;
      ctx.pairCatalogue = async () => catalogue();
      ctx.pairCreators = new Set([owner.publicKey.toBase58()]);
      // Nobody signed in, and an ordinary creator: no selector, though the checked list itself is public.
      expect(await enabledFor()).toMatchObject({ enabled: false, testPhase: true, pairs: [expect.objectContaining({ symbol: "USDC" })] });
      expect((await enabledFor(mine)).enabled).toBe(false);
      expect((await enabledFor(boss)).enabled).toBe(true);
      // The server decides, not the form: a paired launch from anyone else is refused before anything is built.
      expect((await prepare(mine)).error).toEqual(expect.objectContaining({ code: "PAIR_TEST_PHASE" }));
      expect((await prepare(boss)).error?.code).toBe("LAUNCH_PREPARE_FAILED");
      // Opened to everyone.
      ctx.pairCreators = null;
      expect(await enabledFor()).toMatchObject({ enabled: true, testPhase: false });
      expect((await prepare(mine)).error?.code).toBe("LAUNCH_PREPARE_FAILED");
      // Pairing off: the owner list means nothing.
      ctx.pairingEnabled = false;
      ctx.pairCreators = new Set([owner.publicKey.toBase58()]);
      expect((await enabledFor(boss)).enabled).toBe(false);
      expect((await prepare(boss)).error?.code).toBe("PAIR_NOT_SUPPORTED");
    } finally {
      delete ctx.pairingEnabled;
      delete ctx.pairCatalogue;
      delete ctx.pairCreators;
    }
  });

  it("builds a paired launch only for an approved pair", async () => {
    const mine = await signIn(creator);
    const prepare = async (quoteMint?: string) => (await app.inject({ method: "POST", url: "/v1/launch/prepare", headers: mine, payload: launch(quoteMint) })).json() as { error?: { code: string; message: string } };
    try {
      // Pairing off: a pair is refused before anything is built.
      expect((await prepare(usdc)).error).toEqual(expect.objectContaining({ code: "PAIR_NOT_SUPPORTED", message: "Only SOL-paired Pump.fun coins are supported." }));
      ctx.pairingEnabled = true;
      // No checked list.
      expect((await prepare(usdc)).error?.code).toBe("PAIR_NOT_SUPPORTED");
      ctx.pairCatalogue = async () => catalogue();
      // A pair the list refuses, and one it has never seen.
      expect((await prepare(stock)).error).toEqual(expect.objectContaining({ code: "PAIR_NOT_SUPPORTED", message: expect.stringContaining("GLDx is not supported here") }));
      expect((await prepare(Keypair.generate().publicKey.toBase58())).error?.code).toBe("PAIR_NOT_SUPPORTED");
      // An approved pair gets past the list. (The local VM has no Pump program, so building stops at the next step instead of pretending.)
      expect((await prepare(usdc)).error?.code).toBe("LAUNCH_PREPARE_FAILED");
      // A SOL launch never touches the list and is built as before.
      expect(await prepare()).toMatchObject({ pair: null, transaction: expect.any(String) });
      delete ctx.pairCatalogue;
      expect(await prepare()).toMatchObject({ pair: null, transaction: expect.any(String) });
    } finally {
      delete ctx.pairingEnabled;
      delete ctx.pairCatalogue;
    }
  });
});

describe("a coin paired with something other than SOL, shown from real rounds (TEST FIXTURE venue and exchange)", () => {
  /**
   * A main token with its central vault, and a coin paired with a test token. One payout pays
   * the coin's vault 7 and the central vault 3 of the pair token in a single transaction; the
   * coin's vault then builds a block with its share and the central vault exchanges its share for SOL.
   */
  async function pairedWorld() {
    ctx.recipientMode = "BURN";
    ctx.refundsEnabled = false;
    ctx.pairingEnabled = true;
    const stock = Keypair.generate();
    const payer = Keypair.generate();
    reader.svm.airdrop(stock.publicKey, 10n * SOL);
    reader.svm.airdrop(payer.publicKey, 10n * SOL);
    const { mint: main } = await createTestMint(reader);
    const { mint: coin } = await createTestMint(reader, { supplyTo: stock.publicKey, supply: 10n ** 15n });
    const { mint: pair } = await createTestMint(reader, { supplyTo: payer.publicKey, supply: 10n ** 15n });
    const sol = ctx.readPumpState;
    ctx.readPumpState = async (mint) => (mint === coin.toBase58() ? { ...(await sol(mint)), quoteIsSol: false, quoteMint: pair.toBase58() } : sol(mint));
    const venue = new FixturePairVenue(reader, pair, 6, () => Date.now());
    ctx.pairVenues = [venue];
    const listed = () => ({ builtAt: new Date().toISOString(), pairs: [{ mint: pair.toBase58(), symbol: "TPAIR", name: "Test pair", decimals: 6, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", source: "quoteControl" as const, mintable: true, risks: [], status: "AVAILABLE" as const, reason: null, detail: null, routeCheckedAt: new Date().toISOString() }] });
    ctx.pairCatalogue = async () => listed();
    ctx.pairList = async () => new Set([pair.toBase58()]);
    ctx.pairConverter = new FixturePairConverter(reader, 6, () => Date.now());

    const central = (await registerCampaign(creator, main.toBase58())).json() as { campaignId: string; vaultAddress: string };
    ctx.central = { mainMint: main.toBase58(), shareBps: 3_000 };
    // Through the API, as a creator would: the pair has to be on the checked list and buyable.
    const registered = await registerCampaign(creator, coin.toBase58());
    expect(registered.statusCode).toBe(201);
    const own = registered.json() as { campaignId: string; vaultAddress: string };
    await venue.open(stock, coin, new PublicKey(own.vaultAddress));
    ctx.signer = withFixturePairSwap(ctx.signer, keys);

    for (const vault of [own.vaultAddress, central.vaultAddress]) {
      const funder = Keypair.generate();
      reader.svm.airdrop(funder.publicKey, SOL);
      await ingestSignature(ctx, await sendTestTransaction(reader, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: new PublicKey(vault), lamports: SOL / 20n })]));
    }
    // One payout, two vaults, in the pair token.
    const from = getAssociatedTokenAddressSync(pair, payer.publicKey);
    const pay = (vault: string, amount: bigint) => {
      const to = getAssociatedTokenAddressSync(pair, new PublicKey(vault), true);
      return [createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, to, new PublicKey(vault), pair), createTransferCheckedInstruction(from, pair, to, payer.publicKey, amount, 6)];
    };
    await ingestSignature(ctx, await sendTestTransaction(reader, payer, [...pay(own.vaultAddress, 7_000_000n), ...pay(central.vaultAddress, 3_000_000n)]));
    return { main: main.toBase58(), coin: coin.toBase58(), pair: pair.toBase58(), own, central };
  }
  const get = async (url: string) => (await app.inject({ method: "GET", url })).json();
  const later = () => void (cacheClock.ms += 120_000);

  it("shows the pair, what the vault received, spent and holds in it, and each block's price in the pair token", async () => {
    const p = await pairedWorld();
    const token = { mint: p.pair, symbol: "TPAIR", name: "Test pair", decimals: 6 };

    // Before the first block: the share is in the vault, in the pair token.
    const before = await get(`/v1/tokens/${p.coin}`);
    expect(before.pair).toEqual(token);
    expect(before.pairTokens).toEqual([{ ...token, isOwnPair: true, received: "7000000", spentOnCoin: "0", exchangedForSol: "0", held: "7000000" }]);
    expect(before.exchangedSol).toEqual({ lamports: "0", exchanges: 0 });

    expect(await runCampaignRound(ctx, p.own.campaignId, { trigger: "DEPOSIT", jobId: "pair-1" })).toMatchObject({ outcome: "COMPLETED" });
    later();
    const after = await get(`/v1/tokens/${p.coin}`);
    expect(after.pairTokens).toEqual([{ ...token, isOwnPair: true, received: "7000000", spentOnCoin: "7000000", exchangedForSol: "0", held: "0" }]);
    expect(after.blocksBuilt).toBe(1);

    const rounds = await get(`/v1/tokens/${p.coin}/rounds?limit=10`);
    expect(rounds.items).toHaveLength(1);
    const [round] = rounds.items;
    // The block's own receipt is the same row, with the burn as a share of the registered supply.
    const receipt = await get(`/v1/tokens/${p.coin}/blocks/1`);
    expect(receipt.block).toEqual(round);
    expect(receipt.built).toBe(1);
    expect(receipt).toMatchObject({ previous: null, next: null, milestones: ["FIRST_BLOCK"], burnedThrough: receipt.block.burn.burned });
    expect(receipt.breakdown).toEqual({ purchased: round.tokensPurchased, previouslyLocked: "0", burned: receipt.block.burn.burned, remainingLocked: receipt.block.burn.lockedAfter });
    // A paired coin buys with its pair token: its SOL balance is not a condition.
    expect((await get(`/v1/tokens/${p.coin}`)).purchaseStatus).toMatchObject({ requiredBalanceLamports: null, minimumReached: null });
    expect(BigInt(receipt.block.burn.burned)).toBeGreaterThan(0n);
    expect(receipt.burnedPpm).toMatch(/^\d+$/);
    // No SOL went to the purchase, and nothing in the pair token is written under a SOL field.
    expect(round).toMatchObject({ number: 1, status: "COMPLETED", solSpentLamports: "0", pair: { ...token, spent: "7000000" } });
    expect(round.burn).toMatchObject({ decision: "SEAL", line: null, price: null, pairLine: null, pairPrice: { quote: "7000000", tokens: round.tokensPurchased } });
    expect(BigInt(round.burn.burned)).toBe(BigInt(round.tokensPurchased));

    // The lock button builds the paired lock: it opens pair-token accounts, which a SOL coin's lock never does.
    const mine = await signIn(creator);
    const lockUrl = `/v1/campaigns/${p.own.campaignId}/fee-routing/prepare`;
    const lock = await app.inject({ method: "POST", url: lockUrl, headers: mine });
    expect(lock.statusCode).toBe(200);
    const { VersionedTransaction } = await import("@solana/web3.js");
    const programsOf = (wire: string) => { const m = VersionedTransaction.deserialize(Buffer.from(wire, "base64")).message; return m.compiledInstructions.map((ix) => m.staticAccountKeys[ix.programIdIndex]!.toBase58()); };
    const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
    expect(programsOf((lock.json() as { transaction: string }).transaction).filter((program) => program === ATA_PROGRAM)).toHaveLength(2);
    expect(lock.json()).toMatchObject({ split: { ownShareBps: 7_000, centralShareBps: 3_000, centralVault: p.central.vaultAddress } });
    // The vault already holds 0.05 SOL here, so no starter is added; the page is told what the lock would send to an empty one.
    expect((lock.json() as { starterLamports: string }).starterLamports).toBe("0");
    expect((await get(`/v1/tokens/${p.coin}`)).vaultStarter).toEqual({ lamports: "30000000", below: "15000000" });
    expect((await get(`/v1/tokens/${p.main}`)).vaultStarter).toEqual({ lamports: "10000000", below: "5000000" });
    // During the test phase the same button refuses a wallet that is not named, with the reason in words.
    ctx.pairCreators = new Set([Keypair.generate().publicKey.toBase58()]);
    const closed = await app.inject({ method: "POST", url: lockUrl, headers: mine });
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toMatchObject({ error: { code: "NOT_SUPPORTED", message: expect.stringContaining("not switched on here") } });
    delete ctx.pairCreators;

    // The checked list is gone (a restart, say): the token is still shown, with decimals read from its mint and its address for a name.
    ctx.pairCatalogue = async () => null;
    later();
    const short = `${p.pair.slice(0, 4)}…${p.pair.slice(-4)}`;
    expect((await get(`/v1/tokens/${p.coin}`)).pair).toEqual({ mint: p.pair, symbol: short, name: short, decimals: 6 });
  });

  it("shows the central vault's share in the pair token, the SOL it was exchanged for, and who sent it, without mixing it into SOL figures", async () => {
    const p = await pairedWorld();
    const token = { mint: p.pair, symbol: "TPAIR", name: "Test pair", decimals: 6 };

    const waiting = await get(`/v1/tokens/${p.main}`);
    expect(waiting.pair).toBeNull();
    expect(waiting.pairTokens).toEqual([{ ...token, isOwnPair: false, received: "3000000", spentOnCoin: "0", exchangedForSol: "0", held: "3000000" }]);

    const contributors = await get("/v1/central/contributors");
    expect(contributors).toMatchObject({ totalLamports: "0", coins: 1, pairTotals: [{ ...token, amount: "3000000" }] });
    expect(contributors.items).toEqual([expect.objectContaining({ rank: null, mint: p.coin, lamports: "0", sharePpm: null, payouts: 1, pairTokens: [{ ...token, amount: "3000000", payouts: 1 }] })]);

    expect(await convertPairTokens(ctx, p.central.campaignId, { jobId: "convert-1" })).toMatchObject({ outcome: "CONVERTED" });
    later();
    const exchanged = await get(`/v1/tokens/${p.main}`);
    expect(exchanged.pairTokens).toEqual([{ ...token, isOwnPair: false, received: "3000000", spentOnCoin: "0", exchangedForSol: "3000000", held: "0" }]);
    expect(exchanged.exchangedSol.exchanges).toBe(1);
    // Exactly what the SOL books say arrived, and it is real: the fixture pays 5,000 lamports per 1,000 units.
    const booked = await database.db.ledgerEntry.findFirstOrThrow({ where: { campaignId: p.central.campaignId, idempotencyKey: { startsWith: "convert:" }, asset: "SOL" } });
    expect(exchanged.exchangedSol.lamports).toBe(booked.amount.toFixed(0));
    expect(BigInt(exchanged.exchangedSol.lamports)).toBe(15_000_000n);
    // The paired coin's own page says nothing about an exchange: its vault did none.
    expect((await get(`/v1/tokens/${p.coin}`)).exchangedSol).toEqual({ lamports: "0", exchanges: 0 });
  });
});

describe("the central vault: 70% to the coin's own vault, 30% to the main token's vault", () => {
  const updateData = async (url: string, headers: Record<string, string>) => {
    const prepared = await app.inject({ method: "POST", url: `${url}/prepare`, headers });
    expect(prepared.statusCode).toBe(200);
    const body = prepared.json() as { transaction: string; split: { ownShareBps: number; centralShareBps: number; centralVault: string | null } };
    const { VersionedTransaction } = await import("@solana/web3.js");
    const transaction = VersionedTransaction.deserialize(Buffer.from(body.transaction, "base64"));
    const update = transaction.message.compiledInstructions.map((ix) => Buffer.from(ix.data)).find((data) => data.length >= 46 && data.readUInt32LE(8) <= 2 && data[0] === 111)!;
    return { body, transaction, update };
  };

  it("refuses to lock anything while the central vault does not exist, then locks 70/30, and 100% for the main token", async () => {
    const { campaignId, vaultAddress } = (await registerCampaign()).json() as { campaignId: string; vaultAddress: string };
    const url = `/v1/campaigns/${campaignId}/fee-routing`;
    const mine = await signIn(creator);

    // A lock is permanent, so with a central share configured and no central vault the button does nothing.
    ctx.central = { mainMint: null, shareBps: 3_000 };
    const early = await app.inject({ method: "POST", url: `${url}/prepare`, headers: mine });
    expect(early.statusCode).toBe(409);
    expect(early.json()).toMatchObject({ error: { code: "CENTRAL_NOT_READY" } });
    const { mint: mainMint } = await createTestMint(reader);
    ctx.central = { mainMint: mainMint.toBase58(), shareBps: 3_000 };
    expect((await app.inject({ method: "POST", url: `${url}/prepare`, headers: mine })).json()).toMatchObject({ error: { code: "CENTRAL_NOT_READY" } });
    expect(((await app.inject({ method: "GET", url: `/v1/tokens/${MINT}` })).json() as { feePlan: unknown }).feePlan).toMatchObject({ isMain: false, ownShareBps: 7_000, centralShareBps: 3_000, centralVault: null });

    // The main token gets a campaign: its vault is the central vault.
    const main = (await registerCampaign(creator, mainMint.toBase58())).json() as { campaignId: string; vaultAddress: string };
    expect(main.vaultAddress).toBeTruthy();

    const other = await updateData(url, mine);
    expect(other.body.split).toEqual({ ownShareBps: 7_000, centralShareBps: 3_000, centralVault: main.vaultAddress });
    // The coin's vault has never held SOL, so the same transaction carries the fixed starter amount to it.
    expect((other.body as unknown as { starterLamports: string }).starterLamports).toBe("10000000");
    const transfers = other.transaction.message.compiledInstructions.filter((ix) => other.transaction.message.staticAccountKeys[ix.programIdIndex]!.toBase58() === "11111111111111111111111111111111");
    expect(transfers).toHaveLength(1);
    expect(other.transaction.message.staticAccountKeys[transfers[0]!.accountKeyIndexes[1]!]!.toBase58()).toBe(vaultAddress);
    expect(other.update.readUInt32LE(8)).toBe(2);
    expect([new PublicKey(other.update.subarray(12, 44)).toBase58(), other.update.readUInt16LE(44)]).toEqual([vaultAddress, 7_000]);
    expect([new PublicKey(other.update.subarray(46, 78)).toBase58(), other.update.readUInt16LE(78)]).toEqual([main.vaultAddress, 3_000]);

    const own = await updateData(`/v1/campaigns/${main.campaignId}/fee-routing`, mine);
    expect(own.body.split).toEqual({ ownShareBps: 10_000, centralShareBps: 0, centralVault: null });
    expect(own.update.readUInt32LE(8)).toBe(1);
    expect([new PublicKey(own.update.subarray(12, 44)).toBase58(), own.update.readUInt16LE(44)]).toEqual([main.vaultAddress, 10_000]);

    // The relay holds the coin to its own split: the main token's 100% transaction is not accepted for another coin,
    // and a 100%-to-own-vault transaction built without the central share is not accepted either.
    const { blockhash } = await reader.getLatestBlockhash();
    const { VersionedTransaction, TransactionMessage } = await import("@solana/web3.js");
    const { buildFeeRoutingInstructions } = await import("@holderflow/blockchain");
    const pump = await ctx.readPumpState(MINT);
    const all = await buildFeeRoutingInstructions(pump, { mint: MINT, creator: creator.publicKey.toBase58(), vault: vaultAddress });
    const greedy = new VersionedTransaction(new TransactionMessage({ payerKey: creator.publicKey, recentBlockhash: blockhash, instructions: all }).compileToV0Message());
    greedy.sign([creator]);
    const refused = await app.inject({ method: "POST", url: `${url}/send`, headers: mine, payload: { transaction: Buffer.from(greedy.serialize()).toString("base64") } });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ error: { code: "NOT_FEE_ROUTING" } });

    expect(((await app.inject({ method: "GET", url: `/v1/tokens/${mainMint.toBase58()}` })).json() as { isMain: boolean; feePlan: unknown })).toMatchObject({ isMain: true, feePlan: { isMain: true, ownShareBps: 10_000 } });
    expect((await app.inject({ method: "GET", url: "/v1/health" })).json()).toMatchObject({ centralShareBps: 3_000 });
  });
});

describe("closing a campaign", () => {
  it("where vault funds stay in the coin, refuses to close and tells the page so", async () => {
    const { campaignId } = (await registerCampaign()).json() as { campaignId: string };
    const mine = await signIn(creator);
    ctx.refundsEnabled = false;
    try {
      const closed = await app.inject({ method: "POST", url: `/v1/campaigns/${campaignId}/close`, headers: mine });
      expect(closed.statusCode).toBe(409);
      expect(closed.json()).toMatchObject({ error: { code: "CLOSING_DISABLED" } });
      expect(queue.refunds).toEqual([]);
      expect((await database.db.campaign.findUniqueOrThrow({ where: { id: campaignId } })).state).not.toBe("CLOSED");
      // Pausing is still the creator's to use.
      expect((await app.inject({ method: "POST", url: `/v1/campaigns/${campaignId}/pause`, headers: mine })).statusCode).toBe(200);
    } finally {
      ctx.refundsEnabled = true;
    }
  });

  it("queues the return of the vault to the creator, and takes no destination from anyone", async () => {
    const { campaignId } = (await registerCampaign()).json() as { campaignId: string };
    const url = `/v1/campaigns/${campaignId}`;
    const mine = await signIn(creator);
    const stranger = await signIn(Keypair.generate());

    // Nothing is returned while the campaign is open.
    expect((await app.inject({ method: "POST", url: `${url}/refund`, headers: mine })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `${url}/close`, headers: stranger })).statusCode).toBe(403);
    expect(queue.refunds).toEqual([]);

    expect((await app.inject({ method: "POST", url: `${url}/close`, headers: mine })).json()).toMatchObject({ state: "CLOSED" });
    expect(queue.refunds).toEqual([{ campaignId, trigger: "CLOSE" }]);

    expect((await app.inject({ method: "POST", url: `${url}/refund`, headers: stranger })).statusCode).toBe(403);
    const thief = Keypair.generate().publicKey.toBase58();
    const manual = await app.inject({ method: "POST", url: `${url}/refund`, headers: mine, payload: { destination: thief, creatorWallet: thief } });
    expect(manual.statusCode).toBe(202);
    expect(manual.json()).toEqual({ status: "QUEUED", destination: creator.publicKey.toBase58() });
    // The queued job carries a campaign id and nothing else: there is no field a destination could travel in.
    expect(queue.refunds.at(-1)).toEqual({ campaignId, trigger: "MANUAL" });
    expect((await app.inject({ method: "GET", url: `${url}/refunds`, headers: mine })).json()).toEqual({ destination: creator.publicKey.toBase58(), items: [] });
    // Closed is final.
    expect((await app.inject({ method: "POST", url: `${url}/resume`, headers: mine })).statusCode).toBe(409);
  });
});

describe("recipient enrollment", () => {
  it("enrolls and opts out with wallet-signed consent", async () => {
    const wallet = Keypair.generate();
    const address = wallet.publicKey.toBase58();
    const enroll = await app.inject({ method: "POST", url: "/v1/recipients/enroll", payload: { proof: await proofFor(wallet, "ENROLL_RECIPIENT") } });
    expect(enroll.statusCode).toBe(201);
    const consent = await database.db.walletConsent.findFirstOrThrow({ where: { walletAddress: address } });
    expect(consent.signedMessage).toContain("I agree to receive token distributions");
    expect((await app.inject({ method: "GET", url: `/v1/recipients/eligibility?address=${address}` })).json()).toMatchObject({ enrolled: true });

    // An enrollment proof cannot be used to opt someone out, and vice versa.
    const crossed = await app.inject({ method: "POST", url: "/v1/recipients/opt-out", payload: { proof: await proofFor(wallet, "ENROLL_RECIPIENT") } });
    expect(crossed.statusCode).toBe(401);

    const out = await app.inject({ method: "POST", url: "/v1/recipients/opt-out", payload: { proof: await proofFor(wallet, "OPT_OUT_RECIPIENT") } });
    expect(out.json()).toEqual({ enrolled: false, revokedConsents: 1 });
    expect((await app.inject({ method: "GET", url: `/v1/wallets/${address}` })).json()).toMatchObject({ enrolled: false, distributions: [] });
  });

  it("records a signed opt-out from a wallet that never enrolled, and lets it come back", async () => {
    const wallet = Keypair.generate();
    const address = wallet.publicKey.toBase58();
    expect((await app.inject({ method: "GET", url: "/v1/health" })).json()).toMatchObject({ recipientMode: "enrolled" });
    expect((await app.inject({ method: "GET", url: `/v1/wallets/${address}` })).json()).toMatchObject({ mode: "ENROLLED", optedOut: false });

    const out = await app.inject({ method: "POST", url: "/v1/recipients/opt-out", payload: { proof: await proofFor(wallet, "OPT_OUT_RECIPIENT") } });
    expect(out.json()).toEqual({ enrolled: false, revokedConsents: 0 });
    const record = await database.db.walletConsent.findFirstOrThrow({ where: { walletAddress: address } });
    expect(record).toMatchObject({ status: "REVOKED" });
    expect(record.revokeMessage).toContain("Stop all future token distributions");
    expect(record.revokeSignature).toBeTruthy();
    expect((await app.inject({ method: "GET", url: `/v1/wallets/${address}` })).json()).toMatchObject({ enrolled: false, optedOut: true });

    await app.inject({ method: "POST", url: "/v1/recipients/enroll", payload: { proof: await proofFor(wallet, "ENROLL_RECIPIENT") } });
    expect((await app.inject({ method: "GET", url: `/v1/wallets/${address}` })).json()).toMatchObject({ enrolled: true, optedOut: false });
  });

  it("cannot enroll someone else's wallet", async () => {
    const victim = Keypair.generate();
    const attacker = Keypair.generate();
    const proof = await proofFor(attacker, "ENROLL_RECIPIENT");
    const response = await app.inject({ method: "POST", url: "/v1/recipients/enroll", payload: { proof: { ...proof, address: victim.publicKey.toBase58() } } });
    expect(response.statusCode).toBe(401);
    expect(await database.db.walletConsent.count()).toBe(0);
  });
});

describe("webhook ingestion", () => {
  const signature = bs58.encode(Buffer.alloc(64, 3));

  it("rejects deliveries without the configured Authorization header", async () => {
    expect((await app.inject({ method: "POST", url: "/v1/webhooks/helius", payload: [{ signature }] })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/v1/webhooks/helius", headers: { authorization: "Bearer guess" }, payload: [{ signature }] })).statusCode).toBe(401);
    expect(queue.signatures).toHaveLength(0);
  });

  it("queues each valid signature once and ignores everything else in the payload", async () => {
    const payload = [{ signature, nativeTransfers: [{ amount: 9e18, toUserAccount: "attacker-controlled" }] }, { signature }, { signature: "not base58 !!" }, null, { transaction: { signatures: [bs58.encode(Buffer.alloc(64, 4))] } }];
    const response = await app.inject({ method: "POST", url: "/v1/webhooks/helius", headers: { authorization: WEBHOOK_SECRET }, payload });
    expect(response.json()).toEqual({ accepted: 2 });
    expect(queue.signatures.map((s) => s.hint)).toEqual(["HELIUS_WEBHOOK", "HELIUS_WEBHOOK"]);
    // Nothing is written from the webhook body: amounts only ever come from RPC.
    expect(await database.db.feeDeposit.count()).toBe(0);
  });
});

describe("operator console", () => {
  it("denies wallets without a role and enforces role levels on emergency switches", async () => {
    const nobody = Keypair.generate();
    const denied = await app.inject({ method: "POST", url: "/v1/auth/verify", payload: await proofFor(nobody, "ADMIN_SIGN_IN") });
    expect(denied.statusCode).toBe(403);

    // An app session is not an admin session.
    const appSession = await signIn(operator);
    expect((await app.inject({ method: "GET", url: "/v1/admin/overview", headers: appSession })).statusCode).toBe(401);

    const op = await signIn(operator, "ADMIN_SIGN_IN");
    expect((await app.inject({ method: "GET", url: "/v1/admin/overview", headers: op })).statusCode).toBe(200);
    const pause = await app.inject({ method: "POST", url: "/v1/admin/switches", headers: op, payload: { key: "globalPause", value: true, reason: "incident drill" } });
    expect(pause.json()).toMatchObject({ globalPause: true });
    const mainnet = await app.inject({ method: "POST", url: "/v1/admin/switches", headers: op, payload: { key: "mainnetAuthorized", value: true, reason: "go live" } });
    expect(mainnet.statusCode).toBe(403);

    const own = await signIn(owner, "ADMIN_SIGN_IN");
    const authorized = await app.inject({ method: "POST", url: "/v1/admin/switches", headers: own, payload: { key: "mainnetAuthorized", value: true, reason: "pilot approved" } });
    expect(authorized.json()).toMatchObject({ mainnetAuthorizedBy: owner.publicKey.toBase58() });
    expect((await database.db.auditLog.findMany({ where: { action: { startsWith: "SWITCH_" } } })).length).toBe(2);
  });

  it("has no route that sends funds to a chosen address or changes a vault", async () => {
    const routes = app.printRoutes({ commonPrefix: false });
    expect(routes).not.toMatch(/withdraw|transfer|sweep|vault/i);
  });

  it("lets only the owner wind a campaign down, which refunds the campaign's own creator", async () => {
    const { campaignId } = (await registerCampaign()).json() as { campaignId: string };
    const op = await signIn(operator, "ADMIN_SIGN_IN");
    expect((await app.inject({ method: "POST", url: `/v1/admin/campaigns/${campaignId}/close`, headers: op })).statusCode).toBe(403);
    expect(queue.refunds).toEqual([]);
    const own = await signIn(owner, "ADMIN_SIGN_IN");
    const closed = await app.inject({ method: "POST", url: `/v1/admin/campaigns/${campaignId}/close`, headers: own, payload: { destination: owner.publicKey.toBase58() } });
    expect(closed.json()).toMatchObject({ state: "CLOSED" });
    expect(queue.refunds).toEqual([{ campaignId, trigger: "CLOSE" }]);
    const audit = await database.db.auditLog.findFirstOrThrow({ where: { action: "CAMPAIGN_CLOSE", targetId: campaignId } });
    expect(audit).toMatchObject({ actorWallet: owner.publicKey.toBase58(), actorRole: "OWNER" });
  });

  it("lets only the owner hide a coin from the lists, and leaves its page and the totals alone", async () => {
    const { campaignId } = (await registerCampaign()).json() as { campaignId: string };
    const get = async (url: string) => (await app.inject({ method: "GET", url })).json();
    const fresh = () => void (cacheClock.ms += 60_000);
    const listing = (headers: Record<string, string>, hidden: boolean) => app.inject({ method: "POST", url: `/v1/admin/campaigns/${campaignId}/listing`, headers, payload: { hidden } });
    fresh();
    expect((await get("/v1/tokens")).items.map((i: { mint: string }) => i.mint)).toEqual([MINT]);
    expect(await get(`/v1/tokens/${MINT}`)).toMatchObject({ listed: true });
    const registered = (await get("/v1/stats")).registeredTokens;

    // Not without the owner's session, and not as an operator.
    expect((await app.inject({ method: "POST", url: `/v1/admin/campaigns/${campaignId}/listing`, payload: { hidden: true } })).statusCode).toBe(401);
    expect((await listing(await signIn(operator, "ADMIN_SIGN_IN"), true)).statusCode).toBe(403);
    const own = await signIn(owner, "ADMIN_SIGN_IN");
    expect((await listing(own, true)).json()).toEqual({ campaignId, mint: MINT, hidden: true });
    expect((await listing(own, true)).json()).toMatchObject({ hidden: true }); // hiding twice keeps one entry
    expect((await database.db.systemConfiguration.findUniqueOrThrow({ where: { key: "listing.hiddenMints" } })).value).toEqual([MINT]);
    fresh();

    // Gone from every list...
    expect((await get("/v1/tokens")).items).toEqual([]);
    expect((await get(`/v1/tokens?search=${MINT}`)).items).toEqual([]);
    expect((await get("/v1/igloos/leaderboard")).items).toEqual([]);
    expect((await get("/v1/leaderboard")).items).toEqual([]);
    expect((await get("/v1/activity")).items.filter((i: { mint: string }) => i.mint === MINT)).toEqual([]);
    // ...while its own page, its rounds and the totals are as before.
    expect(await get(`/v1/tokens/${MINT}`)).toMatchObject({ mint: MINT, listed: false });
    expect((await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/rounds` })).statusCode).toBe(200);
    expect((await get("/v1/stats")).registeredTokens).toBe(registered);
    const consoleList = (await app.inject({ method: "GET", url: "/v1/admin/campaigns", headers: own })).json();
    expect(consoleList.items.find((c: { id: string }) => c.id === campaignId)).toMatchObject({ hidden: true });
    expect(await database.db.auditLog.findFirstOrThrow({ where: { action: "CAMPAIGN_HIDE", targetId: campaignId } })).toMatchObject({ actorWallet: owner.publicKey.toBase58(), actorRole: "OWNER" });

    // And back again.
    expect((await listing(own, false)).json()).toMatchObject({ hidden: false });
    fresh();
    expect((await get("/v1/tokens")).items.map((i: { mint: string }) => i.mint)).toEqual([MINT]);
    expect(await get(`/v1/tokens/${MINT}`)).toMatchObject({ listed: true });
    expect(await database.db.auditLog.count({ where: { action: "CAMPAIGN_SHOW", targetId: campaignId } })).toBe(1);
  });
});

describe("public data after a real round", () => {
  it("serves stats, rounds, recipients, leaderboard, network and activity from recorded data", async () => {
    const { campaignId, vaultAddress } = (await registerCampaign()).json() as { campaignId: string; vaultAddress: string };
    const wallets = Array.from({ length: 5 }, () => Keypair.generate());
    for (const wallet of wallets) await app.inject({ method: "POST", url: "/v1/recipients/enroll", payload: { proof: await proofFor(wallet, "ENROLL_RECIPIENT") } });

    const funder = Keypair.generate();
    reader.svm.airdrop(funder.publicKey, 3n * SOL);
    const deposit = await sendTestTransaction(reader, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: new PublicKey(vaultAddress), lamports: SOL })]);
    await ingestSignature(ctx, deposit);
    expect(await runCampaignRound(ctx, campaignId, { trigger: "DEPOSIT", jobId: "t1" })).toMatchObject({ outcome: "COMPLETED", recipients: 5 });
    await computeCampaignAnalytics(ctx, campaignId);

    const stats = (await app.inject({ method: "GET", url: "/v1/stats" })).json();
    expect(stats).toMatchObject({ uniqueWalletsReached: 5, registeredTokens: 1, completedRounds: 1, totalSolReceivedLamports: SOL.toString(), distributionValueUsdMicros: null });
    expect(BigInt(stats.totalSolSpentLamports)).toBeGreaterThan(0n);

    const tokens = (await app.inject({ method: "GET", url: "/v1/tokens?search=So11111111111111111111111111111111111111112" })).json();
    expect(tokens.items).toHaveLength(1);
    expect(tokens.items[0]).toMatchObject({ walletsReached: 5, marketCapUsd: null });

    const rounds = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/rounds` })).json();
    expect(rounds.items[0]).toMatchObject({ number: 1, status: "COMPLETED", recipients: 5 });
    // One block on its own is the same row.
    expect((await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/blocks/1` })).json().block).toEqual(rounds.items[0]);
    expect(rounds.items[0].purchase.solscan).toContain("solscan.io/tx/");
    expect(rounds.items[0].selection.seed).toMatch(/^[0-9a-f]{64}$/);

    const recipients = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/recipients?limit=2` })).json();
    expect(recipients.items).toHaveLength(2);
    expect(recipients.nextCursor).toBeTruthy();
    const page2 = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/recipients?limit=10&cursor=${recipients.nextCursor}` })).json();
    expect(page2.items).toHaveLength(3);
    expect(new Set([...recipients.items, ...page2.items].map((r: { wallet: string }) => r.wallet)).size).toBe(5);

    const board = (await app.inject({ method: "GET", url: "/v1/leaderboard?window=24h" })).json();
    expect(board.items[0]).toMatchObject({ rank: 1, walletsReached: 5, completedRounds: 1 });
    expect(board.note).toContain("Organic purchasers are not identified");

    const network = (await app.inject({ method: "GET", url: "/v1/network?limit=10" })).json();
    expect(network.edges).toHaveLength(5);
    expect(network.coverage).toMatchObject({ returned: 5, total: 5, sampled: false });

    const activity = (await app.inject({ method: "GET", url: "/v1/activity" })).json();
    expect(activity.items.map((i: { type: string }) => i.type)).toEqual(expect.arrayContaining(["deposit.confirmed", "swap.confirmed", "distribution.confirmed", "campaign.registered"]));
    expect(activity.items.filter((i: { signature: string | null }) => i.signature).every((i: { solscan: string }) => i.solscan.includes("solscan.io/tx/"))).toBe(true);

    const lookup = (await app.inject({ method: "GET", url: `/v1/wallets/${wallets[0]!.publicKey.toBase58()}` })).json();
    expect(lookup.distributions).toHaveLength(1);
    expect(lookup.campaigns[0].reasons.map((r: { code: string }) => r.code)).toEqual(expect.arrayContaining(["ALREADY_HOLDS_TOKEN", "ALREADY_RECEIVED"]));

    const analytics = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/analytics` })).json();
    expect(analytics.series.recipientGrowth).toEqual([expect.objectContaining({ round: 1, recipients: 5, cumulative: 5 })]);
    expect(analytics.unavailable).toEqual(["tokenPrice", "tradingVolume"]);

    const session = await signIn(creator);
    const csv = await app.inject({ method: "GET", url: `/v1/campaigns/${campaignId}/ledger?format=csv`, headers: session });
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body.split("\n")[0]).toBe("createdAt,type,asset,amount_base_units,signature,memo");
    expect(csv.body).toContain("DEPOSIT,SOL,1000000000");
  });
});

/** One finished block in the books, the way the engine records it: bought, then burned. */
async function appendTokenBurnWithPurchase(campaignId: string, roundId: string, tokens: bigint): Promise<void> {
  const tag = `${campaignId}-${roundId}`;
  await appendLedger(database.db, [
    { campaignId, roundId, type: "SWAP_SOL_OUT", asset: "SOL", amount: -(SOL / 2n), signature: `fixture-buy-${tag}`, idempotencyKey: `swap:fixture-buy-${tag}:sol` },
    { campaignId, roundId, type: "SWAP_TOKEN_IN", asset: "TOKEN", amount: tokens, signature: `fixture-buy-${tag}`, idempotencyKey: `swap:fixture-buy-${tag}:token` },
  ]);
  await appendTokenBurn(database.db, { campaignId, roundId, amount: tokens, signature: `fixture-burn-${tag}` });
  await database.db.campaign.update({ where: { id: campaignId }, data: { roundCount: 1, lastRoundAt: new Date() } });
}

describe("burn feed, igloo leaderboard and creator page", () => {
  it("serves them from the ledger and from Pump.fun's accounts, and invents nothing for an unknown wallet", async () => {
    const { campaignId, vaultAddress } = (await registerCampaign()).json() as { campaignId: string; vaultAddress: string };

    // Before anything happened: an empty feed, and the coin on the board with nothing built.
    expect((await app.inject({ method: "GET", url: "/v1/burns" })).json()).toMatchObject({ items: [], totals: { burns: 0, coins: 0 } });
    // The fixture mint reports no supply; give the coin one so that shares of supply can be checked.
    await database.db.token.update({ where: { mint: MINT }, data: { supply: 1_000_000_000 } });
    setChainSupply(MINT, 1_000_000_000n);
    cacheClock.ms += 60_000;
    const empty = (await app.inject({ method: "GET", url: "/v1/igloos/leaderboard?limit=7" })).json();
    expect(empty.items).toEqual([expect.objectContaining({ rank: 1, mint: MINT, blocksBuilt: 0, tokensBurned: "0", supplyBurned: "0", burnedByOthers: "0", frozenPpm: "0", buybackLamports: "0" })]);

    // One finished block, recorded the way the engine records it (the engine's own tests cover the purchase and
    // the burn against a real token program): 0.5 SOL bought 2,000,000 units, and the first block is sealed.
    const round = await database.db.distributionRound.create({
      data: { campaignId, number: 1, status: "COMPLETED", trigger: "TEST", availableLamports: SOL, budgetLamports: SOL / 2n, purchaseLamports: SOL / 2n, solSpentLamports: SOL / 2n, tokensPurchased: 2_000_000, eligibleCount: 0, plannedRecipients: 0, selectionAlgorithm: "igloo-seal-v1", startedAt: new Date(), completedAt: new Date() },
    });
    await appendLedger(database.db, [
      { campaignId, roundId: round.id, type: "SWAP_SOL_OUT", asset: "SOL", amount: -(SOL / 2n), signature: "fixture-buy-1", idempotencyKey: "swap:fixture-buy-1:sol" },
      { campaignId, roundId: round.id, type: "SWAP_TOKEN_IN", asset: "TOKEN", amount: 2_000_000n, signature: "fixture-buy-1", idempotencyKey: "swap:fixture-buy-1:token" },
    ]);
    await appendTokenBurn(database.db, { campaignId, roundId: round.id, amount: 2_000_000n, signature: "fixture-burn-1" });
    await database.db.campaign.update({ where: { id: campaignId }, data: { roundCount: 1, lastRoundAt: new Date() } });
    // What that burn does on chain: the supply falls by the same amount.
    setChainSupply(MINT, 998_000_000n);
    cacheClock.ms += 60_000;

    const ledger = await database.db.$queryRaw<Array<{ total: string; signature: string }>>`SELECT (-"amount")::text AS total, "signature" FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN'`;
    expect(ledger).toHaveLength(1);
    const supply = (await database.db.token.findUniqueOrThrow({ where: { mint: MINT } })).supply.toFixed(0);

    const burns = (await app.inject({ method: "GET", url: "/v1/burns?limit=5" })).json();
    expect(burns.totals).toEqual({ burns: 1, coins: 1 });
    // The first purchase has no earlier price to compare with, so it is sealed: everything bought is burned.
    expect(burns.items).toEqual([expect.objectContaining({ mint: MINT, amount: ledger[0]!.total, decision: "SEAL", block: 1, signature: ledger[0]!.signature })]);
    // Hidden by the owner: its burn leaves the feed and the leaderboard, and the totals still count it.
    await database.db.systemConfiguration.create({ data: { key: "listing.hiddenMints", value: [MINT], updatedBy: "test" } });
    cacheClock.ms += 60_000;
    const whileHidden = (await app.inject({ method: "GET", url: "/v1/burns?limit=5" })).json();
    expect(whileHidden.items).toEqual([]);
    expect(whileHidden.totals).toEqual({ burns: 1, coins: 1 });
    expect((await app.inject({ method: "GET", url: "/v1/igloos/leaderboard" })).json().items).toEqual([]);
    expect((await app.inject({ method: "GET", url: "/v1/race/week" })).json().items).toEqual([]);
    expect((await app.inject({ method: "GET", url: "/v1/stats" })).json()).toMatchObject({ confirmedBurns: 1 });
    await database.db.systemConfiguration.delete({ where: { key: "listing.hiddenMints" } });
    cacheClock.ms += 60_000;

    // The same block as a receipt, on the coin's burn calendar and in the week's race.
    const receipt = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/blocks/1` })).json();
    // This fixture wrote the burn straight into the ledger, without the round's own decision record, so the receipt shows the purchase and no burn.
    expect(receipt).toMatchObject({ mint: MINT, isMain: false, burnedPpm: null, block: { number: 1, status: "COMPLETED", tokensPurchased: "2000000", burn: null, purchase: null } });
    expect((await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/blocks/2` })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/blocks/0` })).statusCode).toBe(400);
    const calendar = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/burn-days` })).json();
    expect(calendar).toMatchObject({ mint: MINT, timezone: "UTC", days: [{ day: new Date().toISOString().slice(0, 10), burns: 1, amount: ledger[0]!.total }] });
    expect((await app.inject({ method: "GET", url: `/v1/tokens/${MINT}/burn-days?days=3` })).statusCode).toBe(400);
    const race = (await app.inject({ method: "GET", url: "/v1/race/week" })).json();
    expect(race.items).toEqual([expect.objectContaining({ rank: 1, mint: MINT, blocks: 1, tokensBurned: ledger[0]!.total })]);
    expect(race).toMatchObject({ central: null, coins: 1, previous: { podium: [] } });

    // The calendar's day carries what its blocks spent and which blocks they were.
    expect(calendar.days[0]).toMatchObject({ solSpentLamports: (SOL / 2n).toString(), blocks: [1] });
    expect(calendar).toMatchObject({ tokenSupply: "1000000000" });
    // The receipt knows its neighbours. Without the round's own decision record there is no breakdown and no milestone.
    expect(receipt).toMatchObject({ built: 1, previous: null, next: null, breakdown: null, milestones: [], burnedThrough: "0" });

    // Since an hour ago: one block, one burn, one new igloo, and first place in the week's race.
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const since = (await app.inject({ method: "GET", url: `/v1/village/since?since=${encodeURIComponent(hourAgo)}` })).json();
    expect(since).toMatchObject({ scope: "village", blocks: 1, burns: 1, newIgloos: 1 });
    expect(since.coins).toEqual([expect.objectContaining({ mint: MINT, blocks: 1, burns: 1, tokensBurned: ledger[0]!.total, placeNow: 1, registeredSince: true })]);
    const followedOnly = (await app.inject({ method: "GET", url: `/v1/village/since?since=${encodeURIComponent(hourAgo)}&mints=${MINT},not-an-address` })).json();
    expect(followedOnly).toMatchObject({ scope: "followed", blocks: 1, newIgloos: 0 });
    // A time in the future is read as now, and a time that is not a time is refused. (Blocks only: this test database stamps
    // ledger rows with its own clock, which need not agree with the test's to the second.)
    const nothing = (await app.inject({ method: "GET", url: `/v1/village/since?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}` })).json();
    expect(nothing).toMatchObject({ blocks: 0, newIgloos: 0 });
    expect(new Date(nothing.since).getTime()).toBeLessThanOrEqual(Date.now());
    expect((await app.inject({ method: "GET", url: "/v1/village/since?since=yesterday" })).statusCode).toBe(400);
    // No main token is set in this test, so there is no Great Freeze to report.
    expect((await app.inject({ method: "GET", url: "/v1/great-freeze" })).statusCode).toBe(404);

    // The vault's way to its next purchase: the balance it really needs is the round minimum plus the fee reserve.
    const status = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}` })).json();
    expect(status.requiredBalanceLamports).toBe((BigInt(status.minRoundLamports) + ctx.limits.operationalReserveLamports).toString());
    expect(status.purchaseStatus).toMatchObject({ requiredBalanceLamports: status.requiredBalanceLamports, cooldownSeconds: expect.any(Number) });
    expect(["GATHERING_FEES", "COOLDOWN_ACTIVE", "WAITING_FOR_NEXT_CHECK", "BURN_CONFIRMED", "TEMPORARILY_UNAVAILABLE"]).toContain(status.purchaseStatus.status);
    expect(typeof status.purchaseStatus.reason).toBe("string");
    // A coin that stopped itself says so, instead of looking ready to buy.
    await database.db.campaign.update({ where: { id: campaignId }, data: { state: "FAILED" } });
    cacheClock.ms += 120_000;
    const stopped = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}` })).json();
    expect(stopped.purchaseStatus).toMatchObject({ status: "TEMPORARILY_UNAVAILABLE", reason: expect.stringContaining("stopped after its last block") });
    await database.db.campaign.update({ where: { id: campaignId }, data: { state: "AWAITING_FUNDS" } });
    cacheClock.ms += 120_000;

    // V2: the same block as the Village's weather, in the Terminal and as the igloo's Wrapped.
    expect((await app.inject({ method: "GET", url: "/v1/village/weather" })).json()).toMatchObject({ kind: "SNOW", seals: 1, fractures: 0, blocks: 1 });
    const terminal = (await app.inject({ method: "GET", url: "/v1/terminal?window=24h" })).json();
    expect(terminal.totals).toMatchObject({ igloos: 1, active: 1, blocks: 1, seals: 1, fractures: 0, burns: 1, solSpentLamports: (SOL / 2n).toString() });
    expect(terminal.items).toEqual([expect.objectContaining({ mint: MINT, blocks: 1, seals: 1, solSpentLamports: (SOL / 2n).toString(), tokensBurned: "2000000", burnedPpm: "2000" })]);
    // What this deployment has no source for is named, not filled in.
    expect(terminal.unavailable.map((u: { key: string }) => u.key)).toEqual(["price", "volume", "holders"]);
    expect((await app.inject({ method: "GET", url: "/v1/terminal?window=all" })).json().totals.blocks).toBe(1);
    expect((await app.inject({ method: "GET", url: "/v1/terminal?window=2w" })).statusCode).toBe(400);
    const wrapped = (await app.inject({ method: "GET", url: `/v1/wrapped/igloo/${MINT}` })).json();
    expect(wrapped).toMatchObject({ mint: MINT, blocks: 1, seals: 1, fractures: 0, burns: 1, tokensBurned: "2000000", burnedPpm: "2000", biggestBurn: { amount: "2000000", block: 1 }, busiestDay: { blocks: 1 }, crowns: 0 });
    expect((await app.inject({ method: "GET", url: `/v1/wrapped/igloo/${Keypair.generate().publicKey.toBase58()}` })).statusCode).toBe(404);

    // No week has finished with a block in it, so nobody is King of the Igloo yet.
    expect((await app.inject({ method: "GET", url: "/v1/race/hall-of-fame" })).json()).toMatchObject({ king: null, weeks: [], crowns: [] });
    expect(new Date(race.week.start).getUTCDay()).toBe(1);
    expect(new Date(race.week.start).getTime()).toBeLessThanOrEqual(Date.now());
    expect(new Date(race.week.end).getTime() - new Date(race.week.start).getTime()).toBe(7 * 86_400_000);
    expect(supply).toBe("1000000000");
    // 2,000,000 of 1,000,000,000 is 0.2%: 2,000 millionths.
    expect(burns.items[0].supplyPpm).toBe("2000");
    expect(burns.items[0].solscan).toContain("solscan.io/tx/");

    for (const by of ["frozen", "blocks", "spent"]) {
      const board = (await app.inject({ method: "GET", url: `/v1/igloos/leaderboard?by=${by}` })).json();
      expect(board).toMatchObject({ by, coins: 1 });
      expect(board.items[0]).toMatchObject({ rank: 1, mint: MINT, blocksBuilt: 1, tokensBurned: ledger[0]!.total, frozenPpm: burns.items[0].supplyPpm });
      expect(BigInt(board.items[0].buybackLamports)).toBeGreaterThan(0n);
      expect(board.note).toContain("says nothing about a coin's future price");
    }
    expect((await app.inject({ method: "GET", url: "/v1/igloos/leaderboard?by=price" })).statusCode).toBe(400);

    const mine = (await app.inject({ method: "GET", url: `/v1/creators/${creator.publicKey.toBase58()}` })).json();
    expect(mine.totals).toMatchObject({ coins: 1, blocksBuilt: 1 });
    expect(mine.coins[0]).toMatchObject({ mint: MINT, vaultAddress, blocksBuilt: 1, tokensBurned: ledger[0]!.total });
    expect(mine.note).toContain("a wallet is not a person");
    // A wallet that registered nothing here has no page.
    expect((await app.inject({ method: "GET", url: `/v1/creators/${Keypair.generate().publicKey.toBase58()}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/creators/not-a-wallet" })).statusCode).toBe(400);

    const detail = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}` })).json();
    const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
    expect(detail.vault.tokenAccount).toBe(getAssociatedTokenAddressSync(new PublicKey(MINT), new PublicKey(vaultAddress), true, new PublicKey(detail.tokenProgram)).toBase58());
    // So far every burn was the vault's own, and the chain agrees with its books.
    expect(detail).toMatchObject({ tokensBurned: "2000000", supplyNow: "998000000", supplyBurned: "2000000", burnedByOthers: "0", frozenPpm: "2000" });

    // A block from the middle of last week: that week has a winner, and the winner wears the crown this week.
    const monday = new Date();
    monday.setUTCHours(0, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const lastWeek = new Date(monday.getTime() - 4 * 86_400_000);
    await database.db.distributionRound.create({
      data: { campaignId, number: 2, status: "COMPLETED", trigger: "TEST", availableLamports: SOL, budgetLamports: SOL / 4n, purchaseLamports: SOL / 4n, solSpentLamports: SOL / 4n, tokensPurchased: 1_000_000, eligibleCount: 0, plannedRecipients: 0, selectionAlgorithm: "igloo-fracture-v1", startedAt: lastWeek, completedAt: lastWeek },
    });
    cacheClock.ms += 120_000;
    const hall = (await app.inject({ method: "GET", url: "/v1/race/hall-of-fame" })).json();
    expect(hall.king).toMatchObject({ mint: MINT, blocks: 1 });
    expect(hall.weeks).toEqual([expect.objectContaining({ start: new Date(monday.getTime() - 7 * 86_400_000).toISOString(), podium: [expect.objectContaining({ place: 1, mint: MINT, blocks: 1 })] })]);
    expect(hall.crowns).toEqual([expect.objectContaining({ mint: MINT, crowns: 1 })]);
    expect((await app.inject({ method: "GET", url: `/v1/wrapped/igloo/${MINT}` })).json()).toMatchObject({ blocks: 2, seals: 1, fractures: 1, crowns: 1, podiums: 1 });
    // The last 24 hours are unchanged by a block from last week; the whole history counts it.
    expect((await app.inject({ method: "GET", url: "/v1/terminal?window=24h" })).json().totals.blocks).toBe(1);
    expect((await app.inject({ method: "GET", url: "/v1/terminal?window=all" })).json().totals).toMatchObject({ blocks: 2, fractures: 1 });
  });

  it("reports the supply that is really gone from Solana: the vault's burns and everyone else's, kept apart", async () => {
    const { campaignId } = (await registerCampaign()).json() as { campaignId: string };
    await database.db.token.update({ where: { mint: MINT }, data: { supply: 1_000_000_000 } });
    const round = await database.db.distributionRound.create({
      data: { campaignId, number: 1, status: "COMPLETED", trigger: "TEST", availableLamports: SOL, budgetLamports: SOL / 2n, purchaseLamports: SOL / 2n, solSpentLamports: SOL / 2n, tokensPurchased: 2_000_000, eligibleCount: 0, plannedRecipients: 0, selectionAlgorithm: "igloo-seal-v1", completedAt: new Date() },
    });
    await appendTokenBurnWithPurchase(campaignId, round.id, 2_000_000n);
    const read = async () => {
      cacheClock.ms += 60_000; // past every cached reading
      const detail = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}` })).json();
      const [listed] = (await app.inject({ method: "GET", url: "/v1/tokens" })).json().items;
      const [ranked] = (await app.inject({ method: "GET", url: "/v1/igloos/leaderboard" })).json().items;
      const [mine] = (await app.inject({ method: "GET", url: `/v1/creators/${creator.publicKey.toBase58()}` })).json().coins;
      const pick = (o: Record<string, unknown>) => ({ tokensBurned: o.tokensBurned, supplyBurned: o.supplyBurned, burnedByOthers: o.burnedByOthers, frozenPpm: o.frozenPpm });
      // The same four figures wherever the coin is shown.
      expect(pick(listed)).toEqual(pick(detail));
      expect(pick(ranked)).toEqual(pick(detail));
      expect(pick(mine)).toEqual(pick(detail));
      return { ...pick(detail), supplyNow: detail.supplyNow as string | null };
    };

    // The vault burned 2,000,000 and somebody else burned 3,000,000: 5,000,000 of 1,000,000,000 is gone.
    setChainSupply(MINT, 995_000_000n);
    expect(await read()).toEqual({ tokensBurned: "2000000", supplyNow: "995000000", supplyBurned: "5000000", burnedByOthers: "3000000", frozenPpm: "5000" });

    // A reading up to 30 seconds old is served again without asking the chain.
    setChainSupply(MINT, 990_000_000n);
    const again = (await app.inject({ method: "GET", url: `/v1/tokens/${MINT}` })).json();
    expect(again.supplyBurned).toBe("5000000");
    expect((await read()).supplyBurned).toBe("10000000");

    // A reading that is behind the books (the vault just burned): the total is at least what the vault burned.
    setChainSupply(MINT, 999_000_000n);
    expect(await read()).toMatchObject({ tokensBurned: "2000000", supplyBurned: "2000000", burnedByOthers: "0", frozenPpm: "2000" });

    // More supply than at registration: nothing can be said from the chain, so only the vault's own burns are reported.
    setChainSupply(MINT, 1_500_000_000n);
    expect(await read()).toEqual({ tokensBurned: "2000000", supplyNow: "1500000000", supplyBurned: null, burnedByOthers: null, frozenPpm: "2000" });

    // The chain cannot be read at all: the same fallback, and no error.
    const real = reader.getMultipleAccounts.bind(reader);
    reader.getMultipleAccounts = async () => {
      throw new Error("RPC is down");
    };
    try {
      expect(await read()).toEqual({ tokensBurned: "2000000", supplyNow: null, supplyBurned: null, burnedByOthers: null, frozenPpm: "2000" });
    } finally {
      reader.getMultipleAccounts = real;
    }
  });
});

describe("the last 24 hours, and who built the central igloo", () => {
  it("counts only what was recorded in the last day, and attributes each shared payout to the coin it came from", async () => {
    const { campaignId } = (await registerCampaign()).json() as { campaignId: string };
    // No main token: there is no central vault to contribute to.
    expect((await app.inject({ method: "GET", url: "/v1/central/contributors" })).statusCode).toBe(404);

    const MAIN = Keypair.generate().publicKey.toBase58();
    await database.db.token.create({ data: { mint: MAIN, name: "Main", symbol: "MAIN", decimals: 6, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", supply: "1000000000000000", venue: "PUMP_BONDING_CURVE", validatedAt: new Date() } });
    const main = await database.db.campaign.create({ data: { mint: MAIN, creatorWallet: owner.publicKey.toBase58(), state: "READY", creatorEvidence: {}, riskDisclosureVersion: "test" } });
    ctx.central = { mainMint: MAIN, shareBps: 3_000 };

    const deposit = (id: string, signature: string, amountLamports: bigint, processedAt = new Date()) =>
      database.db.feeDeposit.create({ data: { campaignId: id, signature, source: "VERIFIED_CREATOR_FEE", amountLamports, slot: 1n, commitment: "FINALIZED", processedAt } });
    // Two payouts of the coin's fees, split 70/30 in one transaction each; and the main token's own fees, which are not a contribution.
    await deposit(campaignId, "payout-1", 700n);
    await deposit(main.id, "payout-1", 300n);
    await deposit(campaignId, "payout-2", 1_400n);
    await deposit(main.id, "payout-2", 600n);
    await deposit(main.id, "own-fees", 5_000n);
    // Older than a day: part of the totals, not of the last 24 hours.
    await deposit(campaignId, "old", 100n, new Date(Date.now() - 2 * 86_400_000));

    const contributors = (await app.inject({ method: "GET", url: "/v1/central/contributors" })).json();
    expect(contributors).toMatchObject({ totalLamports: "900", coins: 1 });
    expect(contributors.items).toEqual([expect.objectContaining({ rank: 1, mint: MINT, lamports: "900", payouts: 2, sharePpm: "1000000" })]);

    const stats = (await app.inject({ method: "GET", url: "/v1/stats" })).json();
    expect(stats.creatorFeesLamports).toBe("8100");
    expect(stats.last24h).toEqual({ blocksBuilt: 0, confirmedBurns: 0, buybackLamports: "0", creatorFeesLamports: "8000" });
  });
});

describe("live events (SSE)", () => {
  it("streams events with ids and replays missed ones on reconnect", async () => {
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    await hub.publish({ type: "system.status", data: { n: 1 } });
    await hub.publish({ type: "system.status", data: { n: 2 } });

    const controller = new AbortController();
    const response = await fetch(`${address}/v1/events`, { headers: { "last-event-id": "1" }, signal: controller.signal });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const stream = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const readUntil = async (needle: string) => {
      while (!text.includes(needle)) {
        const { value, done } = await stream.read();
        if (done) break;
        text += decoder.decode(value);
      }
    };
    await readUntil('"n":2');
    expect(text).toContain("retry: 3000");
    expect(text).toContain("id: 2\nevent: system.status");
    expect(text).not.toContain('"n":1'); // already seen by this client

    await hub.publish({ type: "deposit.confirmed", amount: "5", amountKind: "LAMPORTS" });
    await readUntil("deposit.confirmed");
    expect(text).toContain("id: 3\nevent: deposit.confirmed");
    controller.abort();
  });
});

describe("upload protection", () => {
  it("identifies images by content and rejects SVG, HTML and disguised files", () => {
    expect(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBe("image/png");
    expect(sniffImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12)]))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from("<!doctype html><html></html>"))).toBeNull();
    expect(sniffImage(Buffer.from("MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00"))).toBeNull();
  });
});

describe("IPFS metadata storage (Pinata request and response shape from their API reference; no live call)", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
  const CID_IMAGE = "bafkreih5aznjvttude6c3wbvqeebb6rlx5wkbzyppv7garjiubll2ceym4";
  const CID_JSON = "bafkreidvbhs33ighmljlvr7zbv2ywwzcmp5adtf4kqvlly67cy56bdtmve";

  it("pins the image, then a document that points at it, and returns gateway links", async () => {
    const seen: Array<{ url: string; auth: string | null; network: unknown; file: Blob }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const form = init!.body as FormData;
      seen.push({ url: String(url), auth: new Headers(init!.headers).get("authorization"), network: form.get("network"), file: form.get("file") as Blob });
      return new Response(JSON.stringify({ data: { id: "x", cid: seen.length === 1 ? CID_IMAGE : CID_JSON } }), { status: 200 });
    }) as typeof fetch;
    const storage = new PinataMetadataStorage({ jwt: "jwt-token", gatewayUrl: "https://ipfs.io/ipfs/", fetchImpl });
    const stored = await storage.put({ image: png, contentType: "image/png", document: { name: "Test", symbol: "TST" } });

    expect(stored).toEqual({ uri: `https://ipfs.io/ipfs/${CID_JSON}`, imageUri: `https://ipfs.io/ipfs/${CID_IMAGE}` });
    expect(seen.map((s) => s.url)).toEqual(["https://uploads.pinata.cloud/v3/files", "https://uploads.pinata.cloud/v3/files"]);
    expect(seen.every((s) => s.auth === "Bearer jwt-token" && s.network === "public")).toBe(true);
    expect(seen[0]!.file.type).toBe("image/png");
    expect(JSON.parse(await seen[1]!.file.text())).toEqual({ name: "Test", symbol: "TST", image: `https://ipfs.io/ipfs/${CID_IMAGE}` });
  });

  it("fails loudly on a refused upload or a response without a usable content identifier", async () => {
    const answering = (status: number, body: unknown) => new PinataMetadataStorage({ jwt: "j", gatewayUrl: "https://ipfs.io/ipfs", fetchImpl: (async () => new Response(JSON.stringify(body), { status })) as typeof fetch });
    const input = { image: png, contentType: "image/png", document: {} };
    await expect(answering(401, {}).put(input)).rejects.toThrow(/HTTP 401/);
    await expect(answering(200, { data: {} }).put(input)).rejects.toThrow(/no content identifier/);
    await expect(answering(200, { data: { cid: "../../evil?x=<script>" } }).put(input)).rejects.toThrow(/no content identifier/);
  });
});

describe("Igloo Residents", () => {
  const HOUR = 3_600_000;
  type Me = { resident: null | { number: number; label: string; rank: string; days: number; qualifiedSeconds: number; qualifies: boolean; pausedAt: string | null; wallet: string | null; showWallet: boolean; balance: string; cosmetics: Record<string, string>; achievements: Array<{ key: string }>; nextRank: { key: string; secondsLeft: number } | null }; balance: string; requiredBalance: string; qualifies: boolean };

  it("adds time only between two checks that both found enough tokens", () => {
    const at = new Date("2027-01-10T00:00:00.000Z");
    const later = new Date(at.getTime() + 2 * HOUR);
    expect(creditFor({ qualifies: true, lastCheckedAt: at }, later, 100n, 100n, 21_600)).toEqual({ seconds: 7_200, qualifies: true, change: null });
    // A long silence between two checks counts up to the cap and no further.
    expect(creditFor({ qualifies: true, lastCheckedAt: at }, new Date(at.getTime() + 48 * HOUR), 100n, 100n, 21_600).seconds).toBe(21_600);
    expect(creditFor({ qualifies: true, lastCheckedAt: at }, later, 99n, 100n, 21_600)).toEqual({ seconds: 0, qualifies: false, change: "PAUSED" });
    expect(creditFor({ qualifies: false, lastCheckedAt: at }, later, 100n, 100n, 21_600)).toEqual({ seconds: 0, qualifies: true, change: "RESUMED" });
    expect(creditFor({ qualifies: false, lastCheckedAt: at }, later, 0n, 100n, 21_600)).toEqual({ seconds: 0, qualifies: false, change: null });
    // A clock that went backwards adds nothing.
    expect(creditFor({ qualifies: true, lastCheckedAt: later }, at, 100n, 100n, 21_600).seconds).toBe(0);
  });

  it("makes a holder a Resident, counts days on the server, pauses on a sale and keeps what was earned", async () => {
    const holder = Keypair.generate();
    const visitor = Keypair.generate();
    let clock = new Date("2026-12-24T10:00:00.000Z");
    ctx.now = () => clock;
    const get = async (url: string, headers?: Record<string, string>) => app.inject({ method: "GET", url, headers });
    const me = async (headers: Record<string, string>) => (await get("/v1/residents/me", headers)).json() as Me;
    const sweepAfter = async (hours: number) => {
      clock = new Date(clock.getTime() + hours * HOUR);
      return sweepResidents(apiDeps);
    };

    // Closed until a main token is registered: nobody's balance is read.
    ctx.central = { mainMint: null, shareBps: 3_000 };
    expect((await get("/v1/residents/config")).json()).toMatchObject({ enabled: false, requiredBalance: null });
    expect((await get("/v1/residents")).json()).toMatchObject({ error: { code: "RESIDENTS_CLOSED" } });

    const { mint } = await createTestMint(reader, { supplyTo: holder.publicKey, supply: 250_000n * 10n ** 6n });
    ctx.central = { mainMint: mint.toBase58(), shareBps: 3_000 };
    expect((await registerCampaign(creator, mint.toBase58())).statusCode).toBe(201);
    expect((await get("/v1/residents/config")).json()).toMatchObject({ enabled: true, mint: mint.toBase58(), decimals: 6, requiredBalance: "100000000000" });

    // No session, no Resident. A wallet that holds too little is told what it holds and what it needs.
    expect((await app.inject({ method: "POST", url: "/v1/residents", headers: csrf })).statusCode).toBe(401);
    const theirs = await signIn(visitor);
    const refused = await app.inject({ method: "POST", url: "/v1/residents", headers: theirs });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: "NOT_ENOUGH", details: { balance: "0", requiredBalance: "100000000000" } } });
    expect(await me(theirs)).toMatchObject({ resident: null, balance: "0", qualifies: false });

    let mine = await signIn(holder);
    expect(await me(mine)).toMatchObject({ resident: null, balance: "250000000000", qualifies: true });
    const joined = await app.inject({ method: "POST", url: "/v1/residents", headers: mine });
    expect(joined.statusCode).toBe(200);
    const first = (joined.json() as { resident: NonNullable<Me["resident"]> }).resident;
    expect(first).toMatchObject({ number: 1, label: "Resident #0001", rank: "SNOWFLAKE", days: 0, qualifiedSeconds: 0, qualifies: true, wallet: holder.publicKey.toBase58(), showWallet: false, balance: "250000000000" });
    expect(first.achievements.map((a) => a.key).sort()).toEqual(["FIRST_HUNDRED", "MOVED_IN", "WINTER_ARRIVAL"]);
    // Asking again changes nothing: same Resident, same number.
    expect(((await app.inject({ method: "POST", url: "/v1/residents", headers: mine })).json() as { resident: { number: number } }).resident.number).toBe(1);

    // A second igloo to vote for and to throw at. A Resident with no counted day cannot vote yet.
    expect((await registerCampaign()).statusCode).toBe(201);
    const vote = (headers: Record<string, string>, mint: string) => app.inject({ method: "POST", url: "/v1/community-pick", headers, payload: { mint } });
    const throwAt = (headers: Record<string, string>, target: string) => app.inject({ method: "POST", url: "/v1/battles/throw", headers, payload: { target } });
    expect((await vote(mine, MINT)).json()).toMatchObject({ error: { code: "TOO_NEW" } });
    expect((await vote(theirs, MINT)).json()).toMatchObject({ error: { code: "NOT_RESIDENT" } });
    expect((await throwAt(theirs, MINT)).json()).toMatchObject({ error: { code: "NOT_RESIDENT" } });

    // The public profile leaves the wallet address out until its owner chooses to show it.
    expect((await get("/v1/residents/1")).json()).toMatchObject({ number: 1, wallet: null, rank: "SNOWFLAKE" });
    expect((await get("/v1/residents/2")).statusCode).toBe(404);

    // The look: only pieces the rank has unlocked, and only known slots.
    const patch = (payload: Record<string, unknown>) => app.inject({ method: "PATCH", url: "/v1/residents/me", headers: mine, payload });
    expect((await patch({ cosmetics: { hat: "crown" } })).json()).toMatchObject({ error: { code: "LOCKED" } });
    expect((await patch({ cosmetics: { hat: "top-hat" } })).json()).toMatchObject({ error: { code: "LOCKED" } });
    expect((await patch({ cosmetics: { cape: "red" } })).statusCode).toBe(400);
    expect((await patch({ qualifiedSeconds: 9_999_999 })).statusCode).toBe(400);
    expect((await patch({ cosmetics: { scarf: "none" }, showWallet: true })).json()).toMatchObject({ resident: { cosmetics: { scarf: "none", hat: "none" }, showWallet: true } });
    expect((await get("/v1/residents/1")).json()).toMatchObject({ wallet: holder.publicKey.toBase58(), cosmetics: { scarf: "none" } });

    // Time is counted between checks. A check that is not due yet does nothing.
    expect(await sweepAfter(0)).toEqual({ checked: 0, paused: 0, resumed: 0 });
    expect(await sweepAfter(2)).toEqual({ checked: 1, paused: 0, resumed: 0 });
    expect((await get("/v1/residents/1")).json()).toMatchObject({ qualifiedSeconds: 7_200, days: 0 });
    // Ten hours of silence count as six.
    await sweepAfter(10);
    expect((await get("/v1/residents/1")).json()).toMatchObject({ qualifiedSeconds: 28_800 });
    for (let i = 0; i < 12; i++) await sweepAfter(6);
    expect((await get("/v1/residents/1")).json()).toMatchObject({ qualifiedSeconds: 288_000, days: 3, rank: "EXPLORER", nextRank: { key: "BUILDER" } });
    mine = await signIn(holder);
    expect((await app.inject({ method: "PATCH", url: "/v1/residents/me", headers: mine, payload: { cosmetics: { hat: "beanie" } } })).json()).toMatchObject({ resident: { cosmetics: { hat: "beanie" } } });

    // The Community Pick: one vote a day, for a listed igloo that is not the main token.
    expect((await get("/v1/features")).json()).toMatchObject({ residents: true, map: true, communityPick: true, battles: true, terminal: true, wrapped: true });
    expect((await get("/v1/community-pick", mine)).json()).toMatchObject({ candidates: [{ mint: MINT }], tally: [], mine: { resident: true, vote: null, canVote: true } });
    expect((await vote(mine, mint.toBase58())).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/v1/community-pick", headers: csrf, payload: { mint: MINT } })).statusCode).toBe(401);
    expect((await vote(mine, MINT)).json()).toMatchObject({ vote: MINT });
    expect((await vote(mine, MINT)).json()).toMatchObject({ error: { code: "ALREADY_VOTED" } });
    const pick = (await get("/v1/community-pick", mine)).json();
    expect(pick).toMatchObject({ votes: 1, tally: [{ mint: MINT, votes: 1 }], mine: { vote: MINT, canVote: false } });
    expect(pick.day).toBe(clock.toISOString().slice(0, 10));

    // Snowball Battles: three free snowballs a day, the result rolled by the server.
    expect([0, 49, 50, 84, 85, 99].map((roll) => outcomeOf(roll).outcome)).toEqual(["HIT", "HIT", "SPLASH", "SPLASH", "MISS", "MISS"]);
    const rolls = [10, 60, 95];
    dice.roll = () => rolls.shift() ?? 0;
    expect((await throwAt(mine, Keypair.generate().publicKey.toBase58())).statusCode).toBe(404);
    expect((await throwAt(mine, MINT)).json()).toMatchObject({ outcome: "HIT", points: 2, slot: 1, left: 2 });
    expect((await throwAt(mine, MINT)).json()).toMatchObject({ outcome: "SPLASH", points: 1, slot: 2, left: 1 });
    expect((await throwAt(mine, mint.toBase58())).json()).toMatchObject({ outcome: "MISS", points: 0, slot: 3, left: 0 });
    expect((await throwAt(mine, MINT)).json()).toMatchObject({ error: { code: "NO_SNOWBALLS" } });
    // A client cannot send its own result.
    expect((await app.inject({ method: "POST", url: "/v1/battles/throw", headers: mine, payload: { target: MINT, outcome: "HIT", points: 99 } })).statusCode).toBe(400);
    const battle = (await get("/v1/battles", mine)).json();
    expect(battle).toMatchObject({ snowballsPerDay: 3, snowed: [{ mint: MINT, hits: 2, throws: 2 }, { mint: mint.toBase58(), hits: 0, throws: 1 }], mine: { left: 0, canThrow: false } });
    expect(battle.throwers).toEqual([expect.objectContaining({ points: 3, throws: 3, resident: expect.objectContaining({ number: 1, wallet: null }) })]);
    // Wrapped never carries the wallet address, even where the profile shows it.
    expect((await get("/v1/wrapped/resident/1")).json()).toMatchObject({ votes: 1, snowballs: 3, directHits: 1, snowPoints: 3, resident: { number: 1, wallet: null } });

    // A sale below the line: the count stops, and the rank and the hat stay.
    const account = getAssociatedTokenAddressSync(mint, holder.publicKey, true);
    const setBalance = (amount: bigint) => {
      const info = reader.svm.getAccount(account);
      if (!info) throw new Error("the holder's token account is missing");
      const data = Buffer.from(info.data);
      data.writeBigUInt64LE(amount, 64);
      reader.svm.setAccount(account, { ...info, data });
    };
    setBalance(1_000_000n);
    expect(await sweepAfter(1)).toEqual({ checked: 1, paused: 1, resumed: 0 });
    await sweepAfter(5);
    // The next UTC day: yesterday's pick is on record, and a paused Resident can neither vote nor throw.
    expect((await get("/v1/community-pick")).json()).toMatchObject({ tally: [], yesterday: { pick: { mint: MINT, votes: 1 } }, mine: null });
    expect((await vote(mine, MINT)).json()).toMatchObject({ error: { code: "PAUSED" } });
    expect((await throwAt(mine, MINT)).json()).toMatchObject({ error: { code: "PAUSED" } });
    const paused = (await me(mine)).resident!;
    expect(paused).toMatchObject({ qualifies: false, qualifiedSeconds: 288_000, rank: "EXPLORER", balance: "1000000", cosmetics: { hat: "beanie" } });
    expect(paused.pausedAt).toBe(new Date(clock.getTime() - 5 * HOUR).toISOString());

    // Back over the line: the count starts again from the next check, not from the time away.
    setBalance(100_000n * 10n ** 6n);
    expect(await sweepAfter(1)).toEqual({ checked: 1, paused: 0, resumed: 1 });
    await sweepAfter(1);
    const back = (await me(mine)).resident!;
    expect(back).toMatchObject({ qualifies: true, pausedAt: null, qualifiedSeconds: 291_600 });
    expect(back.achievements.map((a) => a.key)).toContain("CAME_BACK");
    expect(back.achievements.map((a) => a.key)).not.toContain("UNBROKEN_WEEK");

    // A refresh right after a check reads nothing new and adds nothing.
    const again = await app.inject({ method: "POST", url: "/v1/residents/me/refresh", headers: mine });
    expect((again.json() as { resident: { qualifiedSeconds: number } }).resident.qualifiedSeconds).toBe(291_600);

    expect((await get("/v1/residents?sort=newest")).json()).toMatchObject({ total: 1, holdingNow: 1, items: [{ number: 1, label: "Resident #0001" }] });
    const history = await database.db.$queryRaw<Array<{ type: string }>>`SELECT "type" FROM "ResidentEvent" ORDER BY "id"`;
    expect(history.map((h) => h.type)).toEqual(["JOINED", "PAUSED", "RESUMED"]);

    // Switched off: the routes close and the timer reads nothing.
    apiDeps.env.V2_DISABLED_FEATURES = "battles, terminal";
    expect((await get("/v1/features")).json()).toMatchObject({ battles: false, terminal: false, communityPick: true });
    expect((await get("/v1/battles")).json()).toMatchObject({ error: { code: "FEATURE_OFF" } });
    expect((await get("/v1/terminal")).statusCode).toBe(404);
    apiDeps.env.V2_DISABLED_FEATURES = "";
    apiDeps.env.RESIDENTS_ENABLED = false;
    expect((await get("/v1/residents/config")).json()).toMatchObject({ enabled: false });
    expect((await get("/v1/residents/1")).statusCode).toBe(404);
    expect(await sweepAfter(24)).toEqual({ checked: 0, paused: 0, resumed: 0 });
    apiDeps.env.RESIDENTS_ENABLED = true;
  });
});
