import { loadEnv, parseAdminWallets } from "@holderflow/config";
import { RedisNonceStore, createRuntime, readEventBacklog } from "@holderflow/engine";
import { QUEUES, REALTIME_CHANNEL, type RealtimeEvent, type RefundJob, type RoundJob, type VerifySignatureJob } from "@holderflow/types";
import { Queue } from "bullmq";
import { join } from "node:path";
import pino from "pino";
import { buildApp } from "./app";
import type { ApiDeps, EventHub, JobQueue } from "./deps";
import { LocalDevMetadataStorage, PinataMetadataStorage } from "./metadata";
import { sweepResidents } from "./residents";

const env = loadEnv();
const logger = pino({ level: env.LOG_LEVEL, base: { service: "api" } });
const runtime = createRuntime(env, logger);
const connection = { url: env.REDIS_URL };

const queues = {
  deposits: new Queue<VerifySignatureJob>(QUEUES.deposits, { connection }),
  rounds: new Queue<RoundJob>(QUEUES.rounds, { connection }),
  refunds: new Queue<RefundJob>(QUEUES.refunds, { connection }),
};

const queue: JobQueue = {
  // jobId = signature, so the same transaction reported twice is queued once.
  enqueueSignature: async (job) => void (await queues.deposits.add("verify", job, { jobId: `sig-${job.signature}`, attempts: 8, backoff: { type: "exponential", delay: 5_000 }, removeOnComplete: 1_000, removeOnFail: 5_000 })),
  enqueueRound: async (job) => void (await queues.rounds.add("round", job, { attempts: 5, backoff: { type: "exponential", delay: 15_000 }, removeOnComplete: 1_000, removeOnFail: 5_000 })),
  enqueueRefund: async (job) => void (await queues.refunds.add("refund", job, { attempts: 5, backoff: { type: "exponential", delay: 15_000 }, removeOnComplete: 1_000, removeOnFail: 5_000 })),
  stats: async () =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(queues).map(async ([name, q]) => {
          const c = await q.getJobCounts("waiting", "active", "delayed", "failed", "completed");
          return [name, { waiting: c.waiting ?? 0, active: c.active ?? 0, delayed: c.delayed ?? 0, failed: c.failed ?? 0, completed: c.completed ?? 0 }] as const;
        }),
      ),
    ),
};

// One Redis subscription per API instance fans events out to all of its SSE clients.
const listeners = new Set<(event: RealtimeEvent) => void>();
const subscriber = runtime.redis.duplicate();
await subscriber.subscribe(REALTIME_CHANNEL);
subscriber.on("message", (_channel, payload) => {
  try {
    const event = JSON.parse(payload) as RealtimeEvent;
    for (const listener of listeners) listener(event);
  } catch (error) {
    logger.warn({ error: String(error) }, "dropped malformed realtime event");
  }
});
const hub: EventHub = {
  subscribe: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  backlog: (afterSeq) => readEventBacklog(runtime.redis, afterSeq),
};

const metadata = env.PINATA_JWT
  ? new PinataMetadataStorage({ jwt: env.PINATA_JWT, gatewayUrl: env.IPFS_GATEWAY_URL })
  : env.NEXT_PUBLIC_SOLANA_NETWORK !== "mainnet-beta" && env.NODE_ENV !== "production"
    ? new LocalDevMetadataStorage(join(process.cwd(), "data", "metadata"), env.NEXT_PUBLIC_API_URL)
    : null;
if (!metadata) runtime.inactive.push("metadata storage: none configured for this environment; launches need a user-supplied metadata URI");

const deps: ApiDeps = {
  env,
  ctx: runtime.ctx,
  nonces: new RedisNonceStore(runtime.redis),
  queue,
  hub,
  cache: { get: (key) => runtime.redis.get(`hf:cache:${key}`), set: async (key, value, ttl) => void (await runtime.redis.set(`hf:cache:${key}`, value, "EX", ttl)) },
  metadata,
  health: {
    redis: async () => (await runtime.redis.ping()) === "PONG",
    heartbeats: async () => {
      const [worker, indexer] = await runtime.redis.mget("hf:heartbeat:worker", "hf:heartbeat:indexer");
      return { worker: worker ?? null, indexer: indexer ?? null };
    },
  },
  adminWallets: parseAdminWallets(env.ADMIN_WALLETS),
  inactive: runtime.inactive,
  logger: true,
};
const app = await buildApp(deps);

await app.listen({ port: env.API_PORT, host: "0.0.0.0" });
logger.info({ network: env.NEXT_PUBLIC_SOLANA_NETWORK, inactive: runtime.inactive }, "api started");

// Residents: read each Resident's balance again on a timer. Read-only towards Solana; a
// failed pass is logged and the next one picks up where it left off.
let sweeping = false;
const residentTimer = env.RESIDENTS_ENABLED
  ? setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      sweepResidents(deps)
        .then((result) => {
          if (result.checked) logger.info(result, "residents checked");
        })
        .catch((error: unknown) => logger.warn({ error: String(error) }, "resident check failed"))
        .finally(() => {
          sweeping = false;
        });
    }, 60_000)
  : null;

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void (async () => {
      if (residentTimer) clearInterval(residentTimer);
      await app.close();
      await Promise.all([queues.deposits.close(), queues.rounds.close(), queues.refunds.close()]);
      subscriber.disconnect();
      await runtime.close();
      process.exit(0);
    })();
  });
}
