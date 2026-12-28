import { loadEnv } from "@holderflow/config";
import type { Prisma } from "@holderflow/database";
import { MIN_AUTO_REFUND_LAMPORTS, PAIR_CATALOGUE_KEY, collectCreatorFees, convertPairTokens, createLiveDam, createRuntime, damExecutionConfigured, ingestSignature, refreshPairCatalogue, refundToCreator, runCampaignRound, runDamTick } from "@holderflow/engine";
import { QUEUES, type RefundJob, type RoundJob, type VerifySignatureJob } from "@holderflow/types";
import { Queue, Worker, type Job } from "bullmq";
import pino from "pino";
import { startBigDam } from "./bigDam";
import { startHealthServer } from "./health";

const env = loadEnv();
const logger = pino({ level: env.LOG_LEVEL, base: { service: "worker" } });
const runtime = createRuntime(env, logger);
const { ctx, db, redis } = runtime;
const connection = { url: env.REDIS_URL };

const roundsQueue = new Queue<RoundJob>(QUEUES.rounds, { connection });
const refundsQueue = new Queue<RefundJob>(QUEUES.refunds, { connection });
const ROUND_OPTIONS = { attempts: 5, backoff: { type: "exponential" as const, delay: 15_000 }, removeOnComplete: 1_000, removeOnFail: 5_000 };

class NotFinalizedYet extends Error {}

/**
 * Deposit verification. The job carries only a signature; everything else is read from
 * finalized chain state. Not-yet-finalized signatures are retried with backoff.
 */
const deposits = new Worker<VerifySignatureJob>(
  QUEUES.deposits,
  async (job) => {
    const result = await ingestSignature(ctx, job.data.signature);
    if (!result.found) throw new NotFinalizedYet(`signature ${job.data.signature} is not finalized yet`);
    for (const campaignId of new Set(result.recorded.map((r) => r.campaignId))) {
      await roundsQueue.add("round", { campaignId, trigger: "DEPOSIT" }, ROUND_OPTIONS);
    }
    return { recorded: result.recorded.length };
  },
  { connection, concurrency: env.WORKER_CONCURRENCY },
);

/**
 * Distribution rounds. Jobs are idempotent: the engine holds a per-campaign lock and
 * resumes from persisted state, so a duplicate or retried job can never double-spend.
 */
const rounds = new Worker<RoundJob>(
  QUEUES.rounds,
  async (job) => {
    const result = await runCampaignRound(ctx, job.data.campaignId, { trigger: job.data.trigger, jobId: `${job.id}` });
    logger.info({ campaignId: job.data.campaignId, result }, "round job finished");
    if (result.outcome === "PENDING") {
      // Something is unconfirmed on-chain. Look again shortly; never resend.
      await roundsQueue.add("round", { campaignId: job.data.campaignId, trigger: "RECOVERY" }, { ...ROUND_OPTIONS, delay: 30_000 });
    }
    return result;
  },
  { connection, concurrency: env.WORKER_CONCURRENCY },
);

/**
 * Refunds: a closed campaign's remaining SOL and tokens go back to its creator. Like rounds,
 * the job is idempotent — it resolves anything already in flight before sending anything new.
 */
const refunds = new Worker<RefundJob>(
  QUEUES.refunds,
  async (job) => {
    const result = await refundToCreator(ctx, job.data.campaignId, { trigger: job.data.trigger, jobId: `${job.id}` });
    logger.info({ campaignId: job.data.campaignId, result: JSON.parse(JSON.stringify(result, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))) as unknown }, "refund job finished");
    if (result.outcome === "PENDING") await refundsQueue.add("refund", { campaignId: job.data.campaignId, trigger: job.data.trigger }, { ...ROUND_OPTIONS, delay: 30_000 });
    // A failed attempt is retried with backoff; nothing is resent without reconciling first.
    if (result.outcome === "FAILED") throw new Error(result.error);
    return result.outcome;
  },
  { connection, concurrency: 2 },
);

/** Mirrors job lifecycle into PostgreSQL so the operator console can show queues without Redis access. */
function track(worker: Worker, queue: string): void {
  const upsert = async (job: Job | undefined, data: Prisma.WorkerJobUpdateInput & { status: "ACTIVE" | "COMPLETED" | "FAILED" | "DEAD" }) => {
    if (!job?.id) return;
    const payload = job.data as Prisma.InputJsonValue;
    const campaignId = (job.data as { campaignId?: string }).campaignId ?? null;
    await db.workerJob
      .upsert({ where: { queue_jobId: { queue, jobId: job.id } }, create: { queue, jobId: job.id, name: job.name, campaignId, payload, attempts: job.attemptsMade, status: data.status }, update: { ...data, attempts: job.attemptsMade } })
      .catch((error: unknown) => logger.warn({ error: String(error) }, "job tracking write failed"));
  };
  worker.on("active", (job) => void upsert(job, { status: "ACTIVE", startedAt: new Date() }));
  worker.on("completed", (job) => void upsert(job, { status: "COMPLETED", finishedAt: new Date(), error: null }));
  worker.on("failed", (job, error) => {
    const exhausted = job ? job.attemptsMade >= (job.opts.attempts ?? 1) : false;
    if (!(error instanceof NotFinalizedYet) || exhausted) logger.error({ queue, jobId: job?.id, error: error.message, exhausted }, "job failed");
    // Exhausted jobs stay in BullMQ's failed set and are marked DEAD here: the dead-letter queue.
    void upsert(job, { status: exhausted ? "DEAD" : "FAILED", finishedAt: new Date(), error: error.message.slice(0, 1_000) });
  });
  worker.on("error", (error) => logger.error({ queue, error: error.message }, "worker error"));
}
track(deposits, QUEUES.deposits);
track(rounds, QUEUES.rounds);
track(refunds, QUEUES.refunds);

const SCHEDULE_MS = 30_000;
const IN_FLIGHT = ["QUOTING", "PURCHASING", "PURCHASE_CONFIRMED", "SELECTING_RECIPIENTS", "DISTRIBUTING", "RECONCILING"] as const;

/** Enqueues campaigns that are due, and campaigns stuck mid-round (crash recovery). */
async function schedule(): Promise<void> {
  const now = new Date();
  const bucket = Math.floor(now.getTime() / SCHEDULE_MS);
  const due = await db.campaign.findMany({
    where: {
      OR: [
        { state: { in: ["READY", "COMPLETED"] }, pauseRequested: false, OR: [{ nextEligibleAt: null }, { nextEligibleAt: { lte: now } }] },
        // In-flight with no live lock: its worker died. Stale for at least one schedule tick.
        { state: { in: [...IN_FLIGHT] }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }], updatedAt: { lt: new Date(now.getTime() - SCHEDULE_MS) } },
      ],
    },
    select: { id: true, state: true },
    take: 500,
  });
  for (const campaign of due) {
    const recovering = (IN_FLIGHT as readonly string[]).includes(campaign.state);
    // The bucketed jobId makes scheduling idempotent across worker instances.
    await roundsQueue.add("round", { campaignId: campaign.id, trigger: recovering ? "RECOVERY" : "SCHEDULE" }, { ...ROUND_OPTIONS, jobId: `sched-${campaign.id}-${bucket}` });
  }
}

const REFUND_SCHEDULE_MS = 5 * 60_000;

/**
 * A closed vault can keep receiving SOL (Pump.fun fee sharing may still point at it), and a
 * refund can be left unfinished by an outage. Both are picked up here.
 */
async function scheduleRefunds(): Promise<void> {
  // Where vault funds stay in the coin there is nothing to return.
  if (!env.CREATOR_REFUNDS_ENABLED) return;
  const bucket = Math.floor(Date.now() / REFUND_SCHEDULE_MS);
  const closed = await db.campaign.findMany({
    where: {
      state: "CLOSED",
      OR: [{ vault: { confirmedBalanceLamports: { gte: MIN_AUTO_REFUND_LAMPORTS } } }, { transactions: { some: { kind: "REFUND", status: { in: ["SUBMITTED", "AMBIGUOUS"] } } } }],
    },
    select: { id: true },
    take: 500,
  });
  for (const campaign of closed) {
    await refundsQueue.add("refund", { campaignId: campaign.id, trigger: "SCHEDULE" }, { ...ROUND_OPTIONS, attempts: 1, jobId: `refund-${campaign.id}-${bucket}` });
  }
}

const FEE_COLLECTION_MS = 5 * 60_000;
let collecting = false;

/**
 * Brings accrued Pump.fun creator fees into the vaults they are routed to. One campaign at a
 * time, in this process: a collection is a single small transaction, and each call resolves
 * whatever an earlier one left unconfirmed before sending anything new.
 */
async function collectFees(): Promise<void> {
  if (collecting || !env.DISTRIBUTION_EXECUTION_ENABLED) return;
  collecting = true;
  try {
    const open = await db.campaign.findMany({ where: { state: { in: ["AWAITING_FUNDS", "READY", "COMPLETED", "PAUSED"] }, vault: { isNot: null } }, select: { id: true }, orderBy: { createdAt: "asc" }, take: 500 });
    for (const campaign of open) {
      try {
        const result = await collectCreatorFees(ctx, campaign.id, { jobId: `fees-${campaign.id}-${Date.now()}` });
        if (result.outcome === "COLLECTED" || result.outcome === "FAILED" || result.outcome === "PENDING") {
          logger.info({ campaignId: campaign.id, result: JSON.parse(JSON.stringify(result, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))) as unknown }, "fee collection");
        }
      } catch (error) {
        logger.warn({ campaignId: campaign.id, error: String(error) }, "fee collection failed");
      }
      // Pair tokens a vault holds and does not buy its coin with (or needs as SOL for fees) are exchanged. Off unless pairing is on.
      if (ctx.pairingEnabled) {
        try {
          const converted = await convertPairTokens(ctx, campaign.id, { jobId: `convert-${campaign.id}-${Date.now()}` });
          if (converted.outcome === "CONVERTED" || converted.outcome === "FAILED" || converted.outcome === "PENDING" || converted.outcome === "REJECTED") {
            logger.info({ campaignId: campaign.id, result: JSON.parse(JSON.stringify(converted, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))) as unknown }, "pair-token exchange");
          }
        } catch (error) {
          logger.warn({ campaignId: campaign.id, error: String(error) }, "pair-token exchange failed");
        }
      }
    }
  } finally {
    collecting = false;
  }
}

/** The pair list is rebuilt this often, with this long between two route questions to stay inside the exchange API's rate limit. */
const PAIR_CHECK_MS = 3 * 3_600_000;
const PAIR_ROUTE_PAUSE_MS = 1_500;
/**
 * The checked list of pairs: which of Pump.fun's pair tokens a coin can be launched or registered
 * with. Read-only work (chain lookups and route questions), one route question at a time. Off
 * unless pairing is on.
 */
let checkingPairs = false;
async function refreshPairs(): Promise<void> {
  if (checkingPairs || !ctx.pairingEnabled) return;
  checkingPairs = true;
  try {
    const summary = await refreshPairCatalogue(
      ctx,
      { read: () => redis.get(PAIR_CATALOGUE_KEY), write: async (value) => void (await redis.set(PAIR_CATALOGUE_KEY, value, "EX", 2 * 24 * 3600)) },
      { pauseMs: PAIR_ROUTE_PAUSE_MS },
    );
    if (summary) logger.info({ ...summary }, "pair list checked");
  } finally {
    checkingPairs = false;
  }
}
void refreshPairs().catch((error: unknown) => logger.error({ error: String(error) }, "pair list check failed"));

/**
 * The DAM engine: the coins listed in DAM_ENGINE_MINTS. One pass at a time, in this process.
 * Each pass books what reached a dam's vault, measures, and lets the cycle runner take its next
 * steps; it signs only when DAM_EXECUTION_ENABLED (and, on mainnet, DAM_MAINNET_EXECUTION) is on
 * and nothing blocks execution for the deployment. A coin's own pause and the global pause stop
 * new steps; a transaction already sent is still followed to its outcome.
 */
const DAM_TICK_MS = 60_000;
const dam = env.DAM_ENGINE_MINTS.length > 0 ? createLiveDam({ env, ctx, connection: runtime.reader.connection, owner: `worker-${process.pid}-${Date.now()}` }) : null;
let damRunning = false;
async function runDams(): Promise<void> {
  if (!dam || damRunning) return;
  damRunning = true;
  try {
    for (const report of await runDamTick(dam)) {
      if (report.error) logger.warn({ mint: report.mint, error: report.error }, "dam pass failed");
      else if (report.skipped) logger.info({ mint: report.mint, reason: report.skipped }, "dam skipped");
      else if (report.steps.length > 0 || report.feesBooked > 0) logger.info({ mint: report.mint, steps: report.steps, feesBooked: report.feesBooked, waiting: report.waiting.map((w) => w.code) }, "dam advanced");
    }
  } finally {
    damRunning = false;
  }
}

const heartbeat = () => redis.set("hf:heartbeat:worker", new Date().toISOString(), "EX", 90).catch(() => undefined);
void heartbeat();

const bigDamTimer = startBigDam({ env, db, redis, logger });

const timers = [
  ...(bigDamTimer ? [bigDamTimer] : []),
  setInterval(() => void scheduleRefunds().catch((error: unknown) => logger.error({ error: String(error) }, "refund scheduler failed")), REFUND_SCHEDULE_MS),
  setInterval(() => void collectFees().catch((error: unknown) => logger.error({ error: String(error) }, "fee collector failed")), FEE_COLLECTION_MS),
  setInterval(() => void schedule().catch((error: unknown) => logger.error({ error: String(error) }, "scheduler failed")), SCHEDULE_MS),
  setInterval(() => void refreshPairs().catch((error: unknown) => logger.error({ error: String(error) }, "pair list check failed")), PAIR_CHECK_MS),
  setInterval(() => void runDams().catch((error: unknown) => logger.error({ error: String(error) }, "dam pass failed")), DAM_TICK_MS),
  setInterval(() => void heartbeat(), 15_000),
];

const health = startHealthServer(env.WORKER_PORT, async () => (await redis.ping()) === "PONG" && (await db.$queryRaw`SELECT 1`.then(() => true)));
logger.info({ network: env.NEXT_PUBLIC_SOLANA_NETWORK, executionEnabled: env.DISTRIBUTION_EXECUTION_ENABLED, inactive: runtime.inactive }, "worker started");
if (dam) {
  // An older signing service does not know the liquidity requests: deposits and LP burns would be refused.
  void Promise.resolve(ctx.signer.supports?.("liquidity") ?? false)
    .then((ok) => {
      if (!ok) logger.warn({}, "the signing service does not understand liquidity requests yet: update it (signer-up.sh) before the DAM engine may sign");
    })
    .catch(() => undefined);
}
if (dam) logger.info({ mints: env.DAM_ENGINE_MINTS, signing: damExecutionConfigured(env) }, damExecutionConfigured(env) ? "DAM engine on" : "DAM engine on without signing: deposits are booked and steps are planned, nothing is signed");
if (!env.DISTRIBUTION_EXECUTION_ENABLED) logger.warn({}, "DISTRIBUTION_EXECUTION_ENABLED=false: rounds will be skipped; deposits are still recorded");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void (async () => {
      timers.forEach(clearInterval);
      // close() waits for running jobs; an interrupted round is resumed by the next worker.
      await Promise.all([deposits.close(), rounds.close(), refunds.close()]);
      await Promise.all([roundsQueue.close(), refundsQueue.close()]);
      health.close();
      await runtime.close();
      process.exit(0);
    })();
  });
}
