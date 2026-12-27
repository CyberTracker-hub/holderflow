/**
 * The local DAM.FUN demo API.
 *
 *   pnpm demo            (from the repository root: starts this and the site)
 *
 * Serves the same `/v1/dam/*` routes as the real API from the deterministic simulation in
 * `@holderflow/dam/sim`. It needs no database, no Redis, no RPC endpoint, no secrets and no
 * wallet, and it cannot sign or send anything: there is no signer in this process at all.
 * What a visitor does (a simulated launch, simulated fees) is kept in `data/dam-demo.json` so
 * that a restart shows the same dams; delete the file or POST /v1/dam/demo/reset to start over.
 */
import cors from "@fastify/cors";
import { createReader, decodeJson, encodeJson } from "@holderflow/dam";
import { buildWorld, type World } from "@holderflow/dam/sim";
import Fastify from "fastify";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { registerDamRoutes } from "./routes/dam";

const PORT = Number(process.env.API_PORT ?? 4000);
const FILE = resolve(process.env.DAM_DEMO_FILE ?? "data/dam-demo.json");
const FORMAT = 1;
const ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

interface Saved {
  format: number;
  store: ReturnType<World["store"]["snapshot"]>;
  chain: ReturnType<World["chain"]["snapshot"]>;
}

let world: World;

function save(): void {
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    const body: Saved = { format: FORMAT, store: world.store.snapshot(), chain: world.chain.snapshot() };
    // Written beside the file and moved into place, so a stop mid-write never leaves half a file.
    writeFileSync(`${FILE}.tmp`, encodeJson(body));
    renameSync(`${FILE}.tmp`, FILE);
  } catch (error) {
    console.warn(`Could not save the demo state to ${FILE}: ${(error as Error).message}`);
  }
}

async function fresh(): Promise<void> {
  world = await buildWorld(Date.now());
  save();
}

async function load(): Promise<void> {
  world = await buildWorld(Date.now());
  if (!existsSync(FILE)) return save();
  try {
    const saved = decodeJson<Saved>(readFileSync(FILE, "utf8"));
    if (saved.format !== FORMAT) throw new Error("older format");
    world.store.restore(saved.store);
    world.chain.restore(saved.chain);
    // The simulated clock never runs behind the real one.
    world.chain.setTime(Math.max(world.chain.nowMs(), Date.now()));
  } catch (error) {
    console.warn(`Starting the demo from its fixed test data (${FILE} could not be used: ${(error as Error).message}).`);
    await fresh();
  }
}

await load();

const app = Fastify({ logger: false, bodyLimit: 20_000 });
await app.register(cors, { origin: (origin, callback) => callback(null, !origin || ORIGIN.test(origin)), credentials: true, methods: ["GET", "POST"], allowedHeaders: ["content-type", "x-hf-csrf", "last-event-id"] });

app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
  const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
  if (status === 500) console.error(error);
  return reply.code(status).send({ error: { code: status === 500 ? "INTERNAL" : "BAD_REQUEST", message: status === 500 ? "Something went wrong in the demo server." : error.message } });
});
app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: "NOT_FOUND", message: "Route not found." } }));

registerDamRoutes(app, {
  reader: {
    // The reader is rebuilt per call because a reset replaces the world.
    list: () => createReader(world.store, { executionEnabled: true }).list(),
    detail: (mint) => createReader(world.store, { executionEnabled: true }).detail(mint),
    activity: (mint) => createReader(world.store, { executionEnabled: true }).activity(mint),
    receipt: (mint, id) => createReader(world.store, { executionEnabled: true }).receipt(mint, id),
    calendar: (mint) => createReader(world.store, { executionEnabled: true }).calendar(mint),
    race: (atMs) => createReader(world.store, { executionEnabled: true }).race(atMs),
    bigDam: () => createReader(world.store, { executionEnabled: true }).bigDam(),
  },
  mode: "demo",
  newLaunchSplit: { ownBps: 8_000, bigDamBps: 2_000 },
  network: "simulation",
  executionEnabled: true,
  now: () => Date.now(),
  demo: {
    world: () => {
      // Whatever a visitor triggers happens "now" on the simulated clock.
      world.chain.setTime(Math.max(world.chain.nowMs() + 1, Date.now() - 10 * 60_000));
      return world;
    },
    reset: fresh,
    saved: save,
  },
});

/** What the site's header asks every API for. In the demo nobody is signed in and nothing can execute on a chain. */
app.get("/v1/health", async () => ({ status: "ok", network: "simulation", checks: { database: true, redis: true, rpc: true }, execution: { enabled: false, blockedBy: ["SIMULATION"] }, demoMode: true }));
app.get("/v1/auth/session", async () => ({ address: null, expiresAt: null }));
app.post("/v1/auth/challenge", async (_request, reply) => reply.code(409).send({ error: { code: "SIMULATION", message: "The simulation has no wallet sign-in. Nothing here needs one." } }));

await app.listen({ port: PORT, host: "127.0.0.1" });
console.log(`DAM.FUN demo API on http://localhost:${PORT} (simulation; state in ${FILE})`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}
