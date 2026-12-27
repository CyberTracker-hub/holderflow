import { createReader } from "@holderflow/dam";
import type { BigDamDto, DamDetailDto, DamSummaryDto, EventLineDto, RaceDto, ReceiptDto, ReplayDto, StrategyComparisonDto } from "@holderflow/dam/dto";
import { buildWorld, type World } from "@holderflow/dam/sim";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerDamRoutes } from "./routes/dam";

/**
 * The `/v1/dam/*` routes, served from the deterministic simulation with no database, no RPC
 * endpoint and no signer. What they return here is what the site shows in `pnpm demo`.
 */
const SOL = 1_000_000_000n;
const NOW = Date.UTC(2026, 11, 27, 12, 0, 0);

let world: World;
let app: FastifyInstance;
let live: FastifyInstance;

async function build(mode: "demo" | "live"): Promise<FastifyInstance> {
  const instance = Fastify({ logger: false });
  const reader = createReader(world.store, { executionEnabled: mode === "demo" });
  registerDamRoutes(instance, {
    reader,
    mode,
    network: mode === "demo" ? "simulation" : "mainnet-beta",
    newLaunchSplit: { ownBps: 8_000, bigDamBps: 2_000 },
    executionEnabled: mode === "demo",
    now: () => NOW,
    demo:
      mode === "demo"
        ? {
            world: () => world,
            reset: async () => {
              world = await buildWorld(NOW);
            },
            saved: () => undefined,
          }
        : null,
  });
  await instance.ready();
  return instance;
}

const get = async <T>(path: string, on: FastifyInstance = app): Promise<{ status: number; body: T }> => {
  const response = await on.inject({ method: "GET", url: path });
  return { status: response.statusCode, body: response.json() as T };
};
const post = async <T>(path: string, payload?: unknown, on: FastifyInstance = app): Promise<{ status: number; body: T }> => {
  const response = await on.inject({ method: "POST", url: path, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: response.statusCode, body: response.json() as T };
};
const river = async () => (await get<{ items: DamSummaryDto[] }>("/v1/dam/river")).body.items;
const byName = async (name: string) => (await river()).find((d) => d.name === name)!;

beforeAll(async () => {
  world = await buildWorld(NOW);
  app = await build("demo");
  live = await build("live");
});
afterAll(async () => {
  await app.close();
  await live.close();
});

describe("reading dams", () => {
  it("lists every dam with the split it actually has", async () => {
    const items = await river();
    expect(items).toHaveLength(9);
    const split = (name: string) => items.find((d) => d.name === name)!.split;
    expect(split("Timber")).toMatchObject({ status: "LOCKED_80_20", ownBps: 8_000, bigDamBps: 2_000 });
    expect(split("Old Frost")).toMatchObject({ status: "LEGACY_SPLIT", ownBps: 7_000, bigDamBps: 3_000 });
    expect(split("Hollow Reed").status).toBe("UNVERIFIED");
    expect(split("Driftwood").status).toBe("INCOMPLETE");
    expect(items.every((d) => d.simulated)).toBe(true);
  });

  it("keeps two tokens with the same ticker apart", async () => {
    const logs = (await river()).filter((d) => d.symbol === "LOG");
    expect(logs).toHaveLength(2);
    expect(new Set(logs.map((d) => d.mint)).size).toBe(2);
    const [a, b] = await Promise.all(logs.map((d) => get<DamDetailDto>(`/v1/dam/tokens/${d.mint}`)));
    expect(a!.body.name).not.toBe(b!.body.name);
    expect(a!.body.ledger).not.toEqual(b!.body.ledger);
    // Searching by ticker returns both; searching by mint returns exactly one.
    expect((await get<{ items: DamSummaryDto[] }>("/v1/dam/river?search=log")).body.items.filter((d) => d.symbol === "LOG")).toHaveLength(2);
    expect((await get<{ items: DamSummaryDto[] }>(`/v1/dam/river?search=${logs[0]!.mint}`)).body.items).toHaveLength(1);
  });

  it("a dam's books reconcile and its sections are its verified permanent locks", async () => {
    const tide = await byName("Low Tide");
    const { body } = await get<DamDetailDto>(`/v1/dam/tokens/${tide.mint}`);
    expect(body.reconciliation.ok).toBe(true);
    expect(body.reconciliation.overdrawn).toEqual([]);
    expect(body.sections).toBe(body.sectionList.length);
    expect(body.sectionList.every((s) => s.method === "LP_BURN")).toBe(true);
    expect(body.regime).toBe("LOW");
  });

  it("answers 404 for a mint with no dam and 400 for something that is not a mint", async () => {
    expect((await get("/v1/dam/tokens/11111111111111111111111111111111")).status).toBe(404);
    expect((await get("/v1/dam/tokens/not-a-mint")).status).toBe(400);
    const timber = await byName("Timber");
    expect((await get(`/v1/dam/tokens/${timber.mint}/receipts/no-such-receipt`)).status).toBe(404);
  });
});

describe("receipts", () => {
  it("every line of a dam's activity opens a receipt, and none invents a transaction link", async () => {
    for (const dam of await river()) {
      const { body } = await get<{ items: EventLineDto[] }>(`/v1/dam/tokens/${dam.mint}/activity`);
      for (const line of body.items) {
        const receipt = await get<ReceiptDto>(`/v1/dam/tokens/${dam.mint}/receipts/${line.id}`);
        expect(receipt.status, `${dam.name} ${line.id}`).toBe(200);
        expect(receipt.body.status).toBe("SIMULATED");
        expect(receipt.body.signature).toBeNull();
        expect(receipt.body.mint).toBe(dam.mint);
      }
    }
  });

  it("the 20% of a fee receipt can be followed to The Big DAM's own receipt", async () => {
    const tide = await byName("Low Tide");
    const activity = (await get<{ items: EventLineDto[] }>(`/v1/dam/tokens/${tide.mint}/activity`)).body.items;
    const fees = activity.find((e) => e.kind === "FEES_RECEIVED")!;
    const receipt = (await get<ReceiptDto>(`/v1/dam/tokens/${tide.mint}/receipts/${fees.id}`)).body;
    expect(receipt.bigDam).not.toBeNull();
    const big = await get<ReceiptDto>(`/v1/dam/tokens/${receipt.bigDam!.mint}/receipts/${receipt.bigDam!.receiptId}`);
    expect(big.status).toBe(200);
    expect(big.body.kind).toBe("BIG_DAM_SHARE");
    const main = (await river()).find((d) => d.isBigDam)!;
    expect(receipt.bigDam!.mint).toBe(main.mint);
    const bigDam = (await get<BigDamDto>("/v1/dam/big")).body;
    expect(BigInt(bigDam.contributors.find((c) => c.mint === tide.mint)!.amount)).toBe(20n * SOL);
  });

  it("a legacy Igloo block stays a legacy receipt and is not counted as a section", async () => {
    const frost = await byName("Old Frost");
    expect(frost.sections).toBe(0);
    expect(frost.legacyBlocks).toBe(3);
    const receipt = await get<ReceiptDto>(`/v1/dam/tokens/${frost.mint}/receipts/legacy-2`);
    expect(receipt.status).toBe(200);
    expect(receipt.body.kind).toBe("LEGACY_BLOCK");
  });
});

describe("calendar, race and comparison", () => {
  it("the calendar counts what was built on each UTC day", async () => {
    const timber = await byName("Timber");
    const { body } = await get<{ days: Array<{ day: string; locks: number; buybacks: number }> }>(`/v1/dam/tokens/${timber.mint}/calendar`);
    expect(body.days.reduce((sum, d) => sum + d.locks, 0)).toBe(7);
    expect(body.days.every((d) => /^\d{4}-\d\d-\d\d$/.test(d.day))).toBe(true);
  });

  it("the race covers one UTC week and ranks by verified permanent LP per quote currency", async () => {
    const { body } = await get<RaceDto>("/v1/dam/race");
    const from = new Date(body.from);
    expect(from.getUTCDay()).toBe(1);
    expect(from.getUTCHours()).toBe(0);
    expect(new Date(body.to).getTime() - from.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
    for (const board of body.boards) expect(board.rows.map((r) => r.rank)).toEqual(board.rows.map((_, i) => i + 1));
  });

  it("the replay is deterministic: the same scenario gives the same events and fingerprint", async () => {
    const a = (await get<ReplayDto>("/v1/dam/replay?scenario=LOW")).body;
    const b = (await get<ReplayDto>("/v1/dam/replay?scenario=LOW")).body;
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.allocation).toEqual({ gross: String(100n * SOL), bigDam: String(20n * SOL), own: String(80n * SOL), buyback: String(20n * SOL), liquidity: String(52n * SOL), reservoir: String(8n * SOL) });
    expect(a.steps.filter((s) => s.event.kind === "BUYBACK_FILLED")).toHaveLength(5);
    expect(a.steps.filter((s) => s.event.kind === "BUYBACK_WAITED")).toHaveLength(2);
    const normal = (await get<ReplayDto>("/v1/dam/replay?scenario=NORMAL")).body;
    expect(normal.allocation).toMatchObject({ buyback: String(40n * SOL), liquidity: String(32n * SOL), reservoir: String(8n * SOL) });
    const waiting = (await get<ReplayDto>("/v1/dam/replay?scenario=WAITING_FOR_POOL")).body;
    expect(waiting.steps.some((s) => s.event.kind === "LP_LOCKED")).toBe(false);
    expect((await get("/v1/dam/replay?scenario=NOPE")).status).toBe(400);
  });

  it("compares the strategies on identical data, including a case where splitting is worse", async () => {
    const { body } = await get<{ simulated: boolean; items: StrategyComparisonDto[] }>("/v1/dam/compare");
    expect(body.simulated).toBe(true);
    expect(body.items.length).toBeGreaterThanOrEqual(3);
    for (const item of body.items) expect(item.runs.map((r) => r.strategy)).toContain("IGLOO_SINGLE");
    const deep = body.items.find((i) => i.id === "deep")!;
    const of = (s: string) => BigInt(deep.runs.find((r) => r.strategy === s)!.tokens);
    // In a deep pool with a small budget the fixed cost of extra orders outweighs the saved price impact.
    expect(of("DAM_COST_AWARE")).toBeGreaterThanOrEqual(of("SPLIT_FOR_COMPARISON"));
    expect(deep.runs.find((r) => r.strategy === "DAM_COST_AWARE")!.decision).toBe("SINGLE");
  });
});

describe("the simulated launch", () => {
  const key = "test-launch-key-0001";

  it("creates one token per launch key, however often the request is repeated", async () => {
    const before = (await river()).length;
    const first = await post<{ mint: string; stage: string; created: boolean }>("/v1/dam/demo/launch", { launchKey: key, name: "Beaver Lodge", symbol: "lodge" });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ stage: "TOKEN_CREATED", created: true });
    const again = await post<{ mint: string; created: boolean }>("/v1/dam/demo/launch", { launchKey: key, name: "Beaver Lodge", symbol: "LODGE" });
    expect(again.body).toMatchObject({ mint: first.body.mint, created: false });
    expect((await river()).length).toBe(before + 1);
    const found = await get<{ mint: string; stage: string }>(`/v1/dam/demo/launch/${key}`);
    expect(found.body).toMatchObject({ mint: first.body.mint, stage: "TOKEN_CREATED" });
  });

  it("resumes through the fee setup without a second token and only then shows 80/20 locked", async () => {
    const { mint } = (await get<{ mint: string }>(`/v1/dam/demo/launch/${key}`)).body;
    const detail = async () => (await get<DamDetailDto>(`/v1/dam/tokens/${mint}`)).body;
    expect((await detail()).split.status).toBe("INCOMPLETE");
    const written = await post<{ stage: string }>(`/v1/dam/demo/tokens/${mint}/continue`);
    expect(written.body.stage).toBe("FEE_SETUP_INCOMPLETE");
    expect((await detail()).split.status).not.toBe("LOCKED_80_20");
    const locked = await post<{ stage: string }>(`/v1/dam/demo/tokens/${mint}/continue`);
    expect(locked.body.stage).toBe("ACTIVE");
    expect((await detail()).split).toMatchObject({ status: "LOCKED_80_20", ownBps: 8_000, bigDamBps: 2_000 });
    // Repeating the last step changes nothing, and nothing else was created along the way.
    expect((await post<{ stage: string }>(`/v1/dam/demo/tokens/${mint}/continue`)).body.stage).toBe("ACTIVE");
    expect((await detail()).split.status).toBe("LOCKED_80_20");
    expect((await river()).filter((d) => d.symbol === "LODGE")).toHaveLength(1);
  });

  it("100 SOL of creator fees becomes 20 to The Big DAM and 80 to the dam, to the last lamport", async () => {
    const { mint } = (await get<{ mint: string }>(`/v1/dam/demo/launch/${key}`)).body;
    const result = await post<{ steps: unknown[] }>(`/v1/dam/demo/tokens/${mint}/fees`, { sol: 100 });
    expect(result.status).toBe(200);
    const detail = (await get<DamDetailDto>(`/v1/dam/tokens/${mint}`)).body;
    expect(BigInt(detail.received)).toBe(80n * SOL);
    expect(detail.reconciliation.ok).toBe(true);
    expect(detail.sections).toBe(1);
    const bigDam = (await get<BigDamDto>("/v1/dam/big")).body;
    expect(BigInt(bigDam.contributors.find((c) => c.mint === mint)!.amount)).toBe(20n * SOL);
  });

  it("refuses malformed input", async () => {
    expect((await post("/v1/dam/demo/launch", { launchKey: "short", name: "x", symbol: "X" })).status).toBe(400);
    expect((await post("/v1/dam/demo/launch", { launchKey: "another-launch-key-1", name: "", symbol: "X" })).status).toBe(400);
    expect((await post("/v1/dam/demo/launch", { launchKey: "another-launch-key-1", name: "Fine", symbol: "has space" })).status).toBe(400);
    const timber = await byName("Timber");
    expect((await post(`/v1/dam/demo/tokens/${timber.mint}/fees`, { sol: 0 })).status).toBe(400);
    expect((await post(`/v1/dam/demo/tokens/${timber.mint}/scenario`, { scenario: "MOON" })).status).toBe(400);
  });
});

describe("outside the demo", () => {
  it("has no route that can change anything", async () => {
    expect((await post("/v1/dam/demo/launch", { launchKey: "live-launch-key-0001", name: "Nope", symbol: "NOPE" }, live)).status).toBe(404);
    expect((await post("/v1/dam/demo/reset", undefined, live)).status).toBe(404);
    const timber = await byName("Timber");
    expect((await post(`/v1/dam/demo/tokens/${timber.mint}/fees`, { sol: 100 }, live)).status).toBe(404);
    expect((await post(`/v1/dam/demo/tokens/${timber.mint}/continue`, undefined, live)).status).toBe(404);
  });

  it("says that execution is off", async () => {
    const { body } = await get<{ mode: string; executionEnabled: boolean; simulated: boolean }>("/v1/dam/status", live);
    expect(body).toMatchObject({ mode: "live", executionEnabled: false });
  });
});
