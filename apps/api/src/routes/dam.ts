import { BUYBACK_DEFAULTS, DAM_SPLIT, LEVEL2_DEFAULTS, REGIME_DEFAULTS, type DamReader } from "@holderflow/dam";
import { compareAll, continueLaunch, replayBuild, setScenario, simulateFees, simulateLaunch, type World } from "@holderflow/dam/sim";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

/**
 * Dams: everything the DAM.FUN pages read. This file depends on `@holderflow/dam` only, so the
 * same routes serve the real stack (PostgreSQL behind `reader`) and the local demo (the
 * deterministic simulation behind `reader` and `demo`).
 *
 * Simulated and real data never mix in one answer without saying so: every dam, event and
 * receipt carries `simulated`, and a simulated receipt never carries a transaction signature.
 */

export interface DamApi {
  reader: DamReader;
  /** "demo": the local simulation. "live": the deployment's own data, read-only here. */
  mode: "demo" | "live";
  network: string;
  /** What the next fee lock made from this deployment writes: the own dam's and The Big DAM's shares. */
  newLaunchSplit: { ownBps: number; bigDamBps: number };
  /** Whether the DAM cycle runner may sign anything in this environment. */
  executionEnabled: boolean;
  now(): number;
  /** The simulated world. Only in demo mode; never present next to a real signer. */
  demo: { world(): World; reset(): Promise<void>; saved(): void } | null;
}

class DamHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const Mint = z.object({ mint: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/) });
const ReceiptParams = Mint.extend({ id: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/) });
const Scenario = z.enum(["NORMAL", "LOW", "HIGH", "EXTREME", "WAITING_FOR_POOL"]);

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) throw new DamHttpError(400, "BAD_REQUEST", "Request validation failed.");
  return result.data;
}

const notFound = (what: string) => new DamHttpError(404, "NOT_FOUND", `${what} not found.`);

export function registerDamRoutes(app: FastifyInstance, dam: DamApi): void {
  const errorOf = (error: unknown) => (error instanceof DamHttpError ? error : null);
  const guard =
    <T>(handler: (request: { params: unknown; query: unknown; body: unknown }) => Promise<T>) =>
    async (request: { params: unknown; query: unknown; body: unknown }, reply: { code(status: number): { send(body: unknown): unknown } }) => {
      try {
        return await handler(request);
      } catch (error) {
        const known = errorOf(error);
        if (known) return reply.code(known.statusCode).send({ error: { code: known.code, message: known.message } });
        throw error;
      }
    };

  /** The parameters in force, so the site never hardcodes a figure it explains. */
  app.get(
    "/v1/dam/status",
    guard(async () => ({
      mode: dam.mode,
      network: dam.network,
      simulated: dam.mode === "demo",
      executionEnabled: dam.executionEnabled,
      split: DAM_SPLIT,
      newLaunchSplit: dam.newLaunchSplit,
      level2: LEVEL2_DEFAULTS,
      regime: { referenceOrder: REGIME_DEFAULTS.referenceOrder.toString(), enterLowPpm: REGIME_DEFAULTS.enterLowPpm, exitLowPpm: REGIME_DEFAULTS.exitLowPpm, confirmations: REGIME_DEFAULTS.confirmations, windowMinutes: REGIME_DEFAULTS.windowMs / 60_000 },
      buyback: { maxImpactPpm: BUYBACK_DEFAULTS.maxImpactPpm, maxSlippageBps: BUYBACK_DEFAULTS.maxSlippageBps, maxQuoteAgeSeconds: BUYBACK_DEFAULTS.maxQuoteAgeMs / 1_000, maxParts: BUYBACK_DEFAULTS.maxParts, minOrder: BUYBACK_DEFAULTS.minOrder.toString() },
      note: dam.mode === "demo" ? "Simulation: fixed test data. No wallet, no keys, no network. Nothing here is a real transaction." : "Parameters shown are the test-environment starting values. The level-2 engine does not sign anything in this environment.",
      asOf: new Date(dam.now()).toISOString(),
    })),
  );

  app.get(
    "/v1/dam/river",
    guard(async (request) => {
      const query = parse(z.object({ search: z.string().trim().max(64).optional() }), request.query);
      const all = await dam.reader.list();
      const needle = query.search?.toLowerCase();
      // Search by name, ticker or mint. Two tokens with one ticker are two rows: the mint tells them apart.
      const items = needle ? all.filter((d) => d.mint.toLowerCase() === needle || d.mint.toLowerCase().startsWith(needle) || (d.name ?? "").toLowerCase().includes(needle) || (d.symbol ?? "").toLowerCase().includes(needle.replace(/^\$/, ""))) : all;
      return { items, total: all.length, asOf: new Date(dam.now()).toISOString() };
    }),
  );

  app.get(
    "/v1/dam/tokens/:mint",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const detail = await dam.reader.detail(mint);
      if (!detail) throw notFound("Dam");
      return detail;
    }),
  );

  app.get(
    "/v1/dam/tokens/:mint/activity",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const query = parse(z.object({ limit: z.coerce.number().int().min(1).max(500).default(200), kind: z.string().max(40).optional(), search: z.string().trim().max(64).optional() }), request.query);
      const all = await dam.reader.activity(mint);
      if (!all) throw notFound("Dam");
      const needle = query.search?.toLowerCase();
      const filtered = all.filter((e) => (!query.kind || e.kind === query.kind) && (!needle || e.title.toLowerCase().includes(needle) || e.id.toLowerCase().includes(needle)));
      return { items: filtered.slice(0, query.limit), total: filtered.length };
    }),
  );

  app.get(
    "/v1/dam/tokens/:mint/receipts/:id",
    guard(async (request) => {
      const { mint, id } = parse(ReceiptParams, request.params);
      const receipt = await dam.reader.receipt(mint, id);
      if (!receipt) throw notFound("Receipt");
      return receipt;
    }),
  );

  app.get(
    "/v1/dam/tokens/:mint/calendar",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const days = await dam.reader.calendar(mint);
      if (!days) throw notFound("Dam");
      return { days };
    }),
  );

  app.get(
    "/v1/dam/race",
    guard(async () => dam.reader.race(dam.now())),
  );
  app.get(
    "/v1/dam/big",
    guard(async () => dam.reader.bigDam()),
  );

  /** The two buyback strategies on identical, fixed data. Test data in every environment, and labelled so. */
  app.get(
    "/v1/dam/compare",
    guard(async () => ({ simulated: true, items: compareAll() })),
  );

  /** One complete cycle on fixed data. Computed in a world of its own: it reads and changes no dam. */
  app.get(
    "/v1/dam/replay",
    guard(async (request) => {
      const { scenario } = parse(z.object({ scenario: Scenario.default("LOW") }), request.query);
      return replayBuild(scenario);
    }),
  );

  /* ─────────────── Demo only ─────────────── */

  const demo = () => {
    if (!dam.demo) throw new DamHttpError(404, "NOT_FOUND", "Route not found.");
    return dam.demo;
  };
  const sim = async <T>(action: (world: World) => Promise<T>): Promise<T> => {
    const d = demo();
    try {
      const result = await action(d.world());
      d.saved();
      return result;
    } catch (error) {
      if (error instanceof DamHttpError) throw error;
      throw new DamHttpError(409, "NOT_POSSIBLE", (error as Error).message);
    }
  };

  app.post(
    "/v1/dam/demo/launch",
    guard(async (request) => {
      const body = parse(z.object({ launchKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), name: z.string().trim().min(1).max(32), symbol: z.string().trim().regex(/^[A-Za-z0-9]{1,10}$/) }), request.body);
      const { config, created } = await sim((world) => simulateLaunch(world, { launchKey: body.launchKey, name: body.name, symbol: body.symbol.toUpperCase() }));
      return { mint: config.mint, stage: config.stage, created, simulated: true };
    }),
  );

  app.get(
    "/v1/dam/demo/launch/:launchKey",
    guard(async (request) => {
      const { launchKey } = parse(z.object({ launchKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/) }), request.params);
      const found = (await demo().world().store.listConfigs()).find((c) => c.launchKey === launchKey);
      if (!found) throw notFound("Launch");
      return { mint: found.mint, stage: found.stage, name: found.name, symbol: found.symbol, simulated: true };
    }),
  );

  app.post(
    "/v1/dam/demo/tokens/:mint/continue",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const config = await sim((world) => continueLaunch(world, mint));
      return { mint, stage: config.stage, split: config.split.label, simulated: true };
    }),
  );

  app.post(
    "/v1/dam/demo/tokens/:mint/fees",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const body = parse(z.object({ sol: z.coerce.number().int().min(1).max(1_000).default(100) }), request.body ?? {});
      const d = demo();
      const id = `user-${mint.slice(3, 9)}-${(await d.world().store.events(mint)).filter((e) => e.kind === "FEES_RECEIVED").length + 1}`;
      const steps = await sim((world) => simulateFees(world, mint, BigInt(body.sol) * 1_000_000_000n, id));
      return { mint, steps, simulated: true };
    }),
  );

  app.post(
    "/v1/dam/demo/tokens/:mint/scenario",
    guard(async (request) => {
      const { mint } = parse(Mint, request.params);
      const { scenario } = parse(z.object({ scenario: Scenario }), request.body);
      await sim((world) => setScenario(world, mint, scenario));
      return { mint, scenario, simulated: true };
    }),
  );

  app.post(
    "/v1/dam/demo/reset",
    guard(async () => {
      await demo().reset();
      return { ok: true, simulated: true };
    }),
  );
}
