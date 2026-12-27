import { createReader } from "@holderflow/dam";
import type { DamDetailDto, DamSummaryDto, EventLineDto, ReceiptDto } from "@holderflow/dam/dto";
import { buildWorld, type World } from "@holderflow/dam/sim";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerDamRoutes, type DamApi } from "./routes/dam";
import { DemoV2State, registerDamV2Routes } from "./routes/damV2";

/**
 * The V2 routes, served from the deterministic simulation: Explorer, Terminal, Intelligence,
 * Shield, Rewards and Connect. And the same routes on a "live" server with no market data, no
 * wallet, no reward pot and no Shield key, where each says what is missing instead of inventing it.
 */
const SOL = 1_000_000_000n;
let now = Date.UTC(2026, 11, 27, 12, 0, 0);
let world: World;
let app: FastifyInstance;
let live: FastifyInstance;
const state = new DemoV2State();

async function build(mode: "demo" | "live"): Promise<FastifyInstance> {
  const instance = Fastify({ logger: false });
  const api: DamApi = {
    reader: createReader(world.store, { executionEnabled: mode === "demo" }),
    mode,
    network: mode === "demo" ? "simulation" : "mainnet-beta",
    newLaunchSplit: { ownBps: 8_000, bigDamBps: 2_000 },
    executionEnabled: mode === "demo",
    now: () => now,
    demo: mode === "demo" ? { world: () => world, reset: async () => undefined, saved: () => undefined } : null,
  };
  registerDamRoutes(instance, api);
  registerDamV2Routes(instance, { ...api, demoV2: mode === "demo" ? state : null, events: async (mint) => ((await world.store.getConfig(mint)) ? world.store.events(mint) : null), config: (mint) => world.store.getConfig(mint) });
  await instance.ready();
  return instance;
}
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const get = async (path: string, on: FastifyInstance = app) => {
  const response = await on.inject({ method: "GET", url: path });
  return { status: response.statusCode, body: response.json() as Json };
};
const post = async (path: string, payload: unknown = {}, on: FastifyInstance = app) => {
  const response = await on.inject({ method: "POST", url: path, payload: payload as object });
  return { status: response.statusCode, body: response.json() as Json };
};
const dams = async () => (await get("/v1/dam/river")).body.items as DamSummaryDto[];
const named = async (name: string) => (await dams()).find((d) => d.name === name)!;

beforeAll(async () => {
  world = await buildWorld(now);
  app = await build("demo");
  live = await build("live");
});
afterAll(async () => {
  await app.close();
  await live.close();
});

describe("explorer", () => {
  it("lists every dam's events newest first, and the same id opens the same receipt", async () => {
    const page = await get("/v1/dam/explorer?limit=20");
    expect(page.status).toBe(200);
    const items = page.body.items as Array<EventLineDto & { mint: string }>;
    expect(items).toHaveLength(20);
    for (let i = 1; i < items.length; i++) expect(items[i - 1]!.at >= items[i]!.at).toBe(true);
    const receipt = await get(`/v1/dam/tokens/${items[0]!.mint}/receipts/${items[0]!.id}`);
    expect((receipt.body as ReceiptDto).id).toBe(items[0]!.id);
    expect(page.body.simulated).toBe(true);
  });

  it("finds a token by mint, vault, event reference and cycle id, and says so when nothing matches", async () => {
    const timber = await named("Timber");
    const detail = (await get(`/v1/dam/tokens/${timber.mint}`)).body as DamDetailDto;
    expect((await get(`/v1/dam/explorer?q=${timber.mint}`)).body.match).toEqual({ type: "MINT", mint: timber.mint });
    expect((await get(`/v1/dam/explorer?q=${detail.vault}`)).body.match).toMatchObject({ type: "VAULT", mint: timber.mint });
    const section = ((await get(`/v1/dam/explorer?mint=${timber.mint}&kinds=PERMANENT_SECTION`)).body.items as EventLineDto[])[0]!;
    expect(section.tone).toBe("PERMANENT_SECTION");
    expect((await get(`/v1/dam/explorer?q=${encodeURIComponent(section.simRef!)}`)).body.match).toEqual({ type: "TRANSACTION", mint: timber.mint, receiptId: section.id });
    expect((await get(`/v1/dam/explorer?q=${encodeURIComponent(`cycle:${timber.mint}:1`)}`)).body.match).toEqual({ type: "CYCLE", mint: timber.mint, cycle: 1 });
    const none = await get("/v1/dam/explorer?q=definitely-not-here");
    expect(none.body).toMatchObject({ match: { type: "NONE" }, items: [], total: 0 });
    // No simulated event carries a transaction signature anywhere in the explorer.
    expect(((await get("/v1/dam/explorer?limit=100")).body.items as EventLineDto[]).every((i) => i.signature === null)).toBe(true);
  });

  it("works on a real deployment too, from the same books", async () => {
    const page = await get("/v1/dam/explorer?limit=5", live);
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ simulated: false, network: "mainnet-beta" });
  });
});

describe("terminal", () => {
  it("shows price, volume, liquidity, the four changes, migration and candles for a migrated token", async () => {
    const timber = await named("Timber");
    const m = (await get(`/v1/dam/tokens/${timber.mint}/market?interval=5m`)).body;
    expect(m).toMatchObject({ available: true, venue: "POOL", simulated: true, delayed: false, migration: { progressBps: 10_000 } });
    expect(BigInt(m.priceE12)).toBeGreaterThan(0n);
    expect(BigInt(m.volume24h)).toBeGreaterThan(0n);
    expect(BigInt(m.liquidity)).toBeGreaterThan(0n);
    expect(Object.keys(m.changePpm)).toEqual(["m5", "h1", "h4", "h24"]);
    // Market cap leaves out what the dam holds; the fully diluted value does not. Neither counts burned tokens.
    expect(BigInt(m.fullyDiluted)).toBeGreaterThanOrEqual(BigInt(m.marketCap));
    expect(BigInt(m.supply.total) - BigInt(m.supply.burned) - BigInt(m.supply.heldByDam)).toBe(BigInt(m.supply.circulating));
    expect(m.candles.length).toBeGreaterThan(50);
    expect((await get(`/v1/dam/tokens/${timber.mint}/market?interval=2h`)).status).toBe(400);
    for (const interval of ["1m", "15m", "1h", "4h", "1d"]) expect((await get(`/v1/dam/tokens/${timber.mint}/market?interval=${interval}`)).body.candles.length).toBeGreaterThan(0);
  });

  it("marks a token still on the curve: progress under 100%, no pool liquidity, unknown changes left unknown", async () => {
    const sapling = await named("Sapling");
    const m = (await get(`/v1/dam/tokens/${sapling.mint}/market`)).body;
    expect(m).toMatchObject({ available: true, venue: "CURVE", liquidity: null, migration: { migratedAt: null } });
    expect(m.migration.progressBps).toBeLessThan(10_000);
    const young = (await post("/v1/dam/demo/launch", { launchKey: "v2-young-token", name: "Just Born", symbol: "BORN" })).body;
    const born = (await get(`/v1/dam/tokens/${young.mint}/market`)).body;
    expect(born.changePpm.h24).toBeNull();
  });

  it("returns the 50 newest trades without a duplicate, and the same ones when asked again", async () => {
    const timber = await named("Timber");
    const a = (await get(`/v1/dam/tokens/${timber.mint}/trades`)).body.items as Array<{ id: string; at: string }>;
    const b = (await get(`/v1/dam/tokens/${timber.mint}/trades`)).body.items as Array<{ id: string }>;
    expect(a).toHaveLength(50);
    expect(new Set(a.map((t) => t.id)).size).toBe(50);
    expect(b.map((t) => t.id)).toEqual(a.map((t) => t.id));
    for (let i = 1; i < a.length; i++) expect(a[i - 1]!.at >= a[i]!.at).toBe(true);
  });

  it("lists the 20 largest holders, the top-10 share and the creator, and says what is left out", async () => {
    const timber = await named("Timber");
    const h = (await get(`/v1/dam/tokens/${timber.mint}/holders`)).body;
    expect(h.items).toHaveLength(20);
    expect(h.top10ShareBps).toBeGreaterThan(0);
    expect(h.top10ShareBps).toBeLessThanOrEqual(10_000);
    expect(h.creator.shareBps).toBeGreaterThan(0);
    expect(h.excluded.map((e: Json) => e.label)).toEqual(["Pool", "Burned", "This token's dam"]);
    expect(h.items.filter((i: Json) => i.excluded).every((i: Json) => i.shareBps === null)).toBe(true);
  });

  it("previews a buy with everything a signer needs to see, then fills it once in the simulated wallet", async () => {
    const timber = await named("Timber");
    const quote = await post(`/v1/dam/tokens/${timber.mint}/quote`, { side: "BUY", amount: (2n * SOL).toString(), slippageBps: 100 });
    expect(quote.status).toBe(200);
    const q = quote.body;
    expect(Object.keys(q)).toEqual(expect.arrayContaining(["quoteId", "expectedOut", "minOut", "impactPpm", "slippageBps", "tradeFee", "networkFee", "expiresAt", "fetchedAt"]));
    expect(BigInt(q.minOut)).toBe((BigInt(q.expectedOut) * 9_900n) / 10_000n);
    // Double click: both requests are the same trade.
    const [first, second] = await Promise.all([post("/v1/dam/demo/trade", { quoteId: q.quoteId }), post("/v1/dam/demo/trade", { quoteId: q.quoteId })]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect([first.body.repeated, second.body.repeated].sort()).toEqual([false, true]);
    expect(first.body).toMatchObject({ status: "SIMULATED", signature: null, simulated: true });
    const wallet = (await get("/v1/dam/demo/wallet")).body;
    expect(BigInt(wallet.sol)).toBe(100n * SOL - 2n * SOL - BigInt(q.networkFee));
    expect(wallet.holdings).toHaveLength(1);
    expect(wallet.holdings[0]).toMatchObject({ mint: timber.mint, balance: first.body.received });
    // The trade is on the tape once, marked as the visitor's own.
    const mine = ((await get(`/v1/dam/tokens/${timber.mint}/trades`)).body.items as Json[]).filter((t) => t.mine);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.id).toBe(first.body.tradeId);
    // And the visitor is among the holders, with the list still adding up.
    const holders = (await get(`/v1/dam/tokens/${timber.mint}/holders`)).body;
    expect(holders.holders).toBeGreaterThan(20);
  });

  it("sells back, and refuses an expired quote, a price that moved, an unknown quote and an order the wallet cannot cover", async () => {
    const timber = await named("Timber");
    const held = BigInt(((await get("/v1/dam/demo/wallet")).body.holdings as Json[])[0]!.balance);
    const sell = (await post(`/v1/dam/tokens/${timber.mint}/quote`, { side: "SELL", amount: (held / 2n).toString() })).body;
    const sold = await post("/v1/dam/demo/trade", { quoteId: sell.quoteId });
    expect(sold.body).toMatchObject({ status: "SIMULATED", side: "SELL" });
    expect(BigInt(((await get("/v1/dam/demo/wallet")).body.holdings as Json[])[0]!.balance)).toBe(held - held / 2n);

    const stale = (await post(`/v1/dam/tokens/${timber.mint}/quote`, { side: "BUY", amount: SOL.toString() })).body;
    now += 21_000;
    const expired = await post("/v1/dam/demo/trade", { quoteId: stale.quoteId });
    expect(expired).toMatchObject({ status: 409, body: { error: { code: "QUOTE_EXPIRED" } } });

    // Someone else trades between the quote and the fill: the minimum is no longer met.
    const tight = (await post(`/v1/dam/tokens/${timber.mint}/quote`, { side: "BUY", amount: SOL.toString(), slippageBps: 1 })).body;
    const other = (await post(`/v1/dam/tokens/${timber.mint}/quote`, { side: "BUY", amount: (40n * SOL).toString(), slippageBps: 5_000 })).body;
    expect((await post("/v1/dam/demo/trade", { quoteId: other.quoteId })).status).toBe(200);
    expect(await post("/v1/dam/demo/trade", { quoteId: tight.quoteId })).toMatchObject({ status: 409, body: { error: { code: "PRICE_MOVED" } } });

    expect((await post("/v1/dam/demo/trade", { quoteId: "00000000-0000-4000-8000-000000000000" })).body.error.code).toBe("UNKNOWN_QUOTE");
    const big = (await post(`/v1/dam/tokens/${timber.mint}/quote`, { side: "BUY", amount: (500n * SOL).toString(), slippageBps: 5_000 })).body;
    expect((await post("/v1/dam/demo/trade", { quoteId: big.quoteId })).body.error.code).toBe("INSUFFICIENT_FUNDS");
    expect((await post(`/v1/dam/tokens/${timber.mint}/quote`, { side: "BUY", amount: "0" })).status).toBe(400);
    expect((await post(`/v1/dam/tokens/${timber.mint}/quote`, { side: "HOLD", amount: "1" })).status).toBe(400);
  });

  it("keeps a token with the same ticker apart: a quote is for a mint, not a name", async () => {
    const twins = (await dams()).filter((d) => d.symbol === "LOG");
    expect(twins).toHaveLength(2);
    const a = (await post(`/v1/dam/tokens/${twins[0]!.mint}/quote`, { side: "BUY", amount: SOL.toString() })).body;
    expect(a.mint).toBe(twins[0]!.mint);
    await post("/v1/dam/demo/trade", { quoteId: a.quoteId });
    const wallet = (await get("/v1/dam/demo/wallet")).body.holdings as Json[];
    expect(wallet.some((h) => h.mint === twins[0]!.mint)).toBe(true);
    expect(wallet.some((h) => h.mint === twins[1]!.mint)).toBe(false);
  });

  it("says what is missing on a real deployment and fills nothing", async () => {
    const timber = await named("Timber");
    expect((await get(`/v1/dam/tokens/${timber.mint}/market`, live)).body).toMatchObject({ available: false, simulated: false });
    expect((await get(`/v1/dam/tokens/${timber.mint}/trades`, live)).body).toMatchObject({ available: false, items: [] });
    const quote = await post(`/v1/dam/tokens/${timber.mint}/quote`, { side: "BUY", amount: SOL.toString() }, live);
    expect(quote).toMatchObject({ status: 501, body: { error: { code: "TRADING_NOT_CONNECTED" } } });
    expect((await post("/v1/dam/demo/trade", { quoteId: "00000000-0000-4000-8000-000000000000" }, live)).status).toBe(404);
    expect((await get("/v1/dam/demo/wallet", live)).status).toBe(404);
    expect((await get("/v1/dam/markets", live)).body).toMatchObject({ available: false, items: [] });
  });
});

describe("intelligence", () => {
  it("explains the last decisions, scores liquidity with its parts and prices several order sizes", async () => {
    const tide = await named("Low Tide");
    const i = (await get(`/v1/dam/tokens/${tide.mint}/intelligence`)).body;
    expect(i.regime).toBe("LOW");
    expect(i.health.parts.map((p: Json) => p.name)).toEqual(["Depth", "Price impact", "Stability"]);
    expect(i.health.disclaimer).toContain("not a statement about safety");
    expect(i.depth).toHaveLength(5);
    expect(i.depth.every((d: Json) => d.impactPpm > 0)).toBe(true);
    expect(i.decisions.length).toBeGreaterThan(0);
    expect(i.decisions.every((d: Json) => typeof d.reason === "string" && d.reason.length > 0)).toBe(true);
    // Every decision that has a receipt opens it under the same id.
    const withReceipt = i.decisions.find((d: Json) => d.receiptId);
    expect((await get(`/v1/dam/tokens/${tide.mint}/receipts/${withReceipt.receiptId}`)).status).toBe(200);
    expect(i.execution).toMatchObject({ cycle: 1, regime: "LOW" });
    expect(i.execution.orders).toBeGreaterThan(0);
    expect(typeof i.execution.vsReferenceBps).toBe("number");
    expect(i.volatility.measured).toBe(true);
  });

  it("says insufficient data for a token with no pool, and never scores it", async () => {
    const sapling = await named("Sapling");
    const i = (await get(`/v1/dam/tokens/${sapling.mint}/intelligence`)).body;
    expect(i.health).toMatchObject({ status: "INSUFFICIENT_DATA", score: null });
    expect(i.depth.every((d: Json) => d.impactPpm === null)).toBe(true);
  });

  it("simulates a market from volume to both levels on any deployment, and the figures reconcile", async () => {
    const body = { volume: (10_000n * SOL).toString(), creatorFeeBps: 100, poolQuote: (1_375n * SOL).toString(), volatilityPpm: 8_000 };
    for (const on of [app, live]) {
      const r = (await post("/v1/dam/simulate/market", body, on)).body;
      expect(r).toMatchObject({ creatorFees: (100n * SOL).toString(), own: (80n * SOL).toString(), bigDam: (20n * SOL).toString(), regime: "LOW", buyback: (20n * SOL).toString(), liquidity: (52n * SOL).toString(), reservoir: (8n * SOL).toString(), reconciles: true, simulated: true });
      expect(r.plan).toMatchObject({ decision: "SPLIT" });
    }
    expect((await post("/v1/dam/simulate/market", { ...body, poolQuote: null })).body).toMatchObject({ liquidityStatus: "WAITING_FOR_POOL", plan: { decision: "WAIT" } });
    expect((await post("/v1/dam/simulate/market", { ...body, forceRegime: "EXTREME_VOLATILITY" })).body).toMatchObject({ regime: "EXTREME_VOLATILITY", reservoir: (56n * SOL).toString() });
    expect((await post("/v1/dam/simulate/market", { ...body, volume: "-1" })).status).toBe(400);
  });
});

describe("shield", () => {
  it("verifies a launch's signed terms, sets them against the registered setup, and calls it what it is", async () => {
    const timber = await named("Timber");
    const s = (await get(`/v1/dam/shield/${timber.mint}`)).body;
    expect(s).toMatchObject({ available: true, tampered: null, enforcement: "OFF_CHAIN_ATTESTATION", enforcementLabel: "Off-chain attestation", checks: { signatureValid: true, keyValidAtIssue: true, validAsRecord: true, setupMatches: true, enforcedOnChain: false }, key: { label: "Test key", test: true, algorithm: "ML-DSA-65", standard: "NIST FIPS 204" } });
    expect(s.attestation.terms.recipients.map((r: Json) => r.shareBps).sort()).toEqual([2_000, 8_000]);
    // The approval is long expired and was used once: still a valid record, never usable for a new launch.
    expect(s).toMatchObject({ expired: true, usableForNewLaunch: false });
    expect(JSON.parse(s.signedText).mint).toBe(timber.mint);
    // Found by one of its events' references as well as by its mint.
    const line = ((await get(`/v1/dam/explorer?mint=${timber.mint}&limit=1`)).body.items as EventLineDto[])[0]!;
    expect((await get(`/v1/dam/shield/${encodeURIComponent(line.simRef ?? line.id)}`)).body.mint).toBe(timber.mint);
    // Asking twice shows the same attestation.
    expect((await get(`/v1/dam/shield/${timber.mint}`)).body.attestation.signature).toBe(s.attestation.signature);
  });

  it("fails a receipt with a changed receiver, a changed split or another network", async () => {
    const timber = await named("Timber");
    for (const tamper of ["recipient", "split", "network"]) {
      const s = (await get(`/v1/dam/shield/${timber.mint}?tamper=${tamper}`)).body;
      expect(s.tampered).toBe(tamper);
      expect(s.checks.signatureValid, tamper).toBe(false);
      expect(s.checks.validAsRecord).toBe(false);
      expect(s.checks.setupMatches).toBe(false);
      expect(s.differences.length).toBeGreaterThan(0);
    }
  });

  it("has no terms for a token from before DAM or one whose setup is not final, and none at all without a key", async () => {
    const frost = (await dams()).find((d) => d.split.status === "LEGACY_SPLIT")!;
    expect((await get(`/v1/dam/shield/${frost.mint}`)).body).toMatchObject({ available: false });
    const open = (await dams()).find((d) => d.split.status === "INCOMPLETE")!;
    expect((await get(`/v1/dam/shield/${open.mint}`)).body.reason).toContain("not final");
    expect((await get("/v1/dam/shield/not-a-launch")).status).toBe(404);
    const timber = await named("Timber");
    expect((await get(`/v1/dam/shield/${timber.mint}`, live)).body).toMatchObject({ available: false, enforcement: "OFF_CHAIN_ATTESTATION" });
    expect((await get("/v1/dam/shield/keys", live)).body).toMatchObject({ available: false, keys: [] });
    const keys = (await get("/v1/dam/shield/keys")).body.keys as Json[];
    expect(keys).toHaveLength(1);
    expect(JSON.stringify(keys)).not.toContain("secret");
  });
});

describe("rewards", () => {
  it("are off until a separate pot is funded, and funding one changes no dam's books", async () => {
    const timber = await named("Timber");
    const before = (await get(`/v1/dam/tokens/${timber.mint}`)).body as DamDetailDto;
    const big = (await get("/v1/dam/big")).body.dam as DamDetailDto;
    expect((await get(`/v1/dam/tokens/${timber.mint}/rewards`)).body).toMatchObject({ available: true, enabled: false, funded: "0" });
    expect((await post(`/v1/dam/demo/tokens/${timber.mint}/rewards/claim`, { periodId: "period-1" })).body.error.code).toBe("REWARDS_OFF");
    const funded = (await post(`/v1/dam/demo/tokens/${timber.mint}/rewards/fund`, { sol: 10 })).body;
    expect(funded).toMatchObject({ enabled: true, funded: (10n * SOL).toString(), paid: "0" });
    expect(funded.periods).toHaveLength(1);
    expect(funded.periods[0].excluded.map((e: Json) => e.reason).sort()).toEqual(["Burned", "Pool", "This token's dam"]);
    const after = (await get(`/v1/dam/tokens/${timber.mint}`)).body as DamDetailDto;
    expect(after.ledger).toEqual(before.ledger);
    expect(((await get("/v1/dam/big")).body.dam as DamDetailDto).ledger).toEqual(big.ledger);
  });

  it("pay the visitor's share once, however often it is claimed, and nothing to an unverified address", async () => {
    const timber = await named("Timber");
    const view = (await get(`/v1/dam/tokens/${timber.mint}/rewards`)).body;
    const mine = BigInt(view.you.available);
    expect(mine).toBeGreaterThan(0n);
    const wallet = BigInt((await get("/v1/dam/demo/wallet")).body.sol);
    const claims = await Promise.all([1, 2, 3, 4].map(() => post(`/v1/dam/demo/tokens/${timber.mint}/rewards/claim`, { periodId: "period-1" })));
    expect(claims.every((c) => c.status === 200)).toBe(true);
    expect(claims.filter((c) => !c.body.receipt.repeated)).toHaveLength(1);
    expect(BigInt((await get("/v1/dam/demo/wallet")).body.sol)).toBe(wallet + mine);
    const done = (await get(`/v1/dam/tokens/${timber.mint}/rewards`)).body;
    expect(done).toMatchObject({ paid: mine.toString(), you: { available: "0", paid: mine.toString() } });
    expect(done.claims).toHaveLength(1);
    const other = view.periods[0].top[0].holder;
    expect((await post(`/v1/dam/demo/tokens/${timber.mint}/rewards/claim`, { periodId: "period-1", holder: other })).body.error.code).toBe("UNVERIFIED_RECIPIENT");
    expect((await post(`/v1/dam/demo/tokens/${timber.mint}/rewards/claim`, { periodId: "period-1", recipient: other })).body.error.code).toBe("WRONG_RECIPIENT");
    expect((await get(`/v1/dam/tokens/${timber.mint}/rewards`, live)).body).toMatchObject({ available: false, enabled: false });
  });
});

describe("connect", () => {
  it("answers read only, eligible or unsupported with the reason, before any wallet is involved", async () => {
    const examples = (await get("/v1/dam/connect/examples")).body.items as Array<{ id: string; mint: string }>;
    const of = async (id: string) => (await get(`/v1/dam/connect/${examples.find((x) => x.id === id)!.mint}`)).body;
    expect(await of("open")).toMatchObject({ status: "ELIGIBLE", label: "Eligible" });
    expect((await of("open")).proofNeeded).toContain("Connecting a wallet is not proof");
    expect(await of("locked")).toMatchObject({ status: "READ_ONLY", label: "Read only", proofNeeded: null });
    expect(await of("transfer-fee")).toMatchObject({ status: "UNSUPPORTED", label: "Unsupported" });
    expect((await get("/v1/dam/connect/11111111111111111111111111111111")).body).toMatchObject({ status: "UNSUPPORTED" });
    expect((await get("/v1/dam/connect/not-a-mint")).status).toBe(400);
  });

  it("reads the tokens that already have a dam here, and keeps a legacy split as it is", async () => {
    const frost = (await dams()).find((d) => d.split.status === "LEGACY_SPLIT")!;
    const r = (await get(`/v1/dam/connect/${frost.mint}`)).body;
    expect(r).toMatchObject({ status: "READ_ONLY", token: { knownHere: true } });
    expect(r.reasons.join(" ")).toContain("kept as it is");
    const timber = await named("Timber");
    expect((await get(`/v1/dam/connect/${timber.mint}`)).body).toMatchObject({ status: "ELIGIBLE", proofNeeded: null });
    expect((await get(`/v1/dam/connect/${timber.mint}`, live)).body).toMatchObject({ status: "READ_ONLY", token: { knownHere: true } });
    expect((await get("/v1/dam/connect/11111111111111111111111111111111", live)).body).toMatchObject({ status: "UNSUPPORTED" });
  });
});

describe("the next lock, in the demo", () => {
  it("builds nothing when the lock fails, and one section once it is confirmed", async () => {
    const launch = (await post("/v1/dam/demo/launch", { launchKey: "v2-lock-token-1", name: "Lock Test", symbol: "LOCKT" })).body;
    await post(`/v1/dam/demo/tokens/${launch.mint}/continue`);
    await post(`/v1/dam/demo/tokens/${launch.mint}/continue`);
    expect((await post(`/v1/dam/demo/tokens/${launch.mint}/lock`, { behaviour: "FAIL" })).body).toMatchObject({ behaviour: "FAIL" });
    await post(`/v1/dam/demo/tokens/${launch.mint}/fees`, { sol: 100 });
    const failed = (await get(`/v1/dam/tokens/${launch.mint}`)).body as DamDetailDto;
    expect(failed.sections).toBe(0);
    expect(BigInt(failed.ledger.lp.received)).toBeGreaterThan(0n);
    // The lock becomes possible and is tried again: only the lock. No second deposit.
    const retried = (await post(`/v1/dam/demo/tokens/${launch.mint}/lock`, { behaviour: "BURN" })).body;
    expect(retried.steps.length).toBeGreaterThan(0);
    const built = (await get(`/v1/dam/tokens/${launch.mint}`)).body as DamDetailDto;
    expect(built.sections).toBe(1);
    expect(built.ledger.lp.received).toBe(failed.ledger.lp.received);
    // The section's receipt is the same in the explorer and on the token's own page.
    const section = built.sectionList[0]!;
    const viaExplorer = ((await get(`/v1/dam/explorer?mint=${launch.mint}&kinds=PERMANENT_SECTION`)).body.items as EventLineDto[]).find((i) => i.id === section.id);
    expect(viaExplorer).toBeTruthy();
    expect(((await get(`/v1/dam/tokens/${launch.mint}/receipts/${section.id}`)).body as ReceiptDto).id).toBe(section.id);
    expect((await post(`/v1/dam/demo/tokens/${launch.mint}/lock`, { behaviour: "NOPE" })).status).toBe(400);
  });
});
