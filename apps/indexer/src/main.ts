import { loadEnv } from "@holderflow/config";
import { computeCampaignAnalytics, createRuntime, pollVault, refreshVaultBalance, refreshWalletActivity, snapshotRecipientBalances } from "@holderflow/engine";
import { QUEUES, type RoundJob } from "@holderflow/types";
import { Queue } from "bullmq";
import pino from "pino";
import { startHealthServer } from "./health";

const env = loadEnv();
const logger = pino({ level: env.LOG_LEVEL, base: { service: "indexer" } });
const runtime = createRuntime(env, logger);
const { ctx, db, redis } = runtime;
const roundsQueue = new Queue<RoundJob>(QUEUES.rounds, { connection: { url: env.REDIS_URL } });

/** Runs `task` on an interval, never overlapping with itself. */
function every(name: string, ms: number, task: () => Promise<void>): NodeJS.Timeout {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    const started = Date.now();
    try {
      await task();
    } catch (error) {
      logger.error({ task: name, error: String(error) }, "indexer task failed");
    } finally {
      running = false;
      logger.debug({ task: name, ms: Date.now() - started }, "indexer task done");
    }
  };
  void tick();
  return setInterval(() => void tick(), ms);
}

/**
 * RPC reconciliation: walks each vault's finalized signature history from its cursor.
 * This is the source of truth for deposits; webhooks only make detection faster.
 */
async function reconcileVaults(): Promise<void> {
  const campaigns = await db.campaign.findMany({ where: { state: { notIn: ["DRAFT", "CLOSED"] }, vault: { isNot: null } }, select: { id: true } });
  for (const { id } of campaigns) {
    try {
      const recorded = await pollVault(ctx, id);
      if (recorded > 0) {
        logger.info({ campaignId: id, recorded }, "deposits found by RPC reconciliation");
        await roundsQueue.add("round", { campaignId: id, trigger: "DEPOSIT" }, { attempts: 5, backoff: { type: "exponential", delay: 15_000 }, removeOnComplete: 1_000, removeOnFail: 5_000 });
      }
    } catch (error) {
      logger.warn({ campaignId: id, error: String(error) }, "vault reconciliation failed");
    }
  }
}

/**
 * Closed campaigns are watched too, less often: SOL that reaches a closed vault is recorded
 * and its balance refreshed, which is what makes the worker return it to the creator.
 */
async function reconcileClosedVaults(): Promise<void> {
  const campaigns = await db.campaign.findMany({ where: { state: "CLOSED", vault: { isNot: null } }, select: { id: true }, orderBy: { updatedAt: "desc" }, take: 500 });
  for (const { id } of campaigns) {
    try {
      await pollVault(ctx, id);
      await refreshVaultBalance(ctx, id);
    } catch (error) {
      logger.warn({ campaignId: id, error: String(error) }, "closed vault reconciliation failed");
    }
  }
}

/** Refreshes the public activity summary of enrolled wallets, least recently updated first. */
async function refreshEnrolledWallets(): Promise<void> {
  const wallets = await db.wallet.findMany({ where: { consents: { some: { status: "ACTIVE", expiresAt: { gt: new Date() } } } }, orderBy: { updatedAt: "asc" }, take: 25, select: { address: true } });
  for (const { address } of wallets) {
    await refreshWalletActivity(ctx, address).catch((error: unknown) => logger.warn({ address, error: String(error) }, "activity refresh failed"));
  }
}

/** Observes recipient balances and recomputes analytics from recorded data. */
async function refreshAnalytics(): Promise<void> {
  // Every campaign that has received or done anything: with buy-lock-burn there are no recipients,
  // and the coin's page still needs what the vault received and spent.
  const campaigns = await db.campaign.findMany({
    where: { state: { not: "DRAFT" }, OR: [{ recipients: { some: { status: "CONFIRMED" } } }, { deposits: { some: {} } }, { rounds: { some: {} } }] },
    select: { id: true },
  });
  for (const { id } of campaigns) {
    try {
      await snapshotRecipientBalances(ctx, id);
      await computeCampaignAnalytics(ctx, id);
    } catch (error) {
      logger.warn({ campaignId: id, error: String(error) }, "analytics refresh failed");
    }
  }
}

/** Data retention: drop off-chain records nobody needs any more. */
async function prune(): Promise<void> {
  const now = Date.now();
  const days = (n: number) => new Date(now - n * 86_400_000);
  await db.walletActivity.deleteMany({ where: { createdAt: { lt: days(180) } } });
  await db.workerJob.deleteMany({ where: { createdAt: { lt: days(30) }, status: { in: ["COMPLETED", "FAILED"] } } });
  await db.notification.deleteMany({ where: { createdAt: { lt: days(90) } } });
  // Keep one analytics snapshot history of 90 days; consent records are kept for 1 year after revocation.
  await db.analyticsSnapshot.deleteMany({ where: { computedAt: { lt: days(90) } } });
  // Consents replaced by a renewal are dropped after a year. A signed opt-out is kept: it has to
  // stay on record for as long as it is to be honoured.
  await db.walletConsent.deleteMany({ where: { status: "REVOKED", revokeSignature: null, revokedAt: { lt: days(365) } } });
}

const heartbeat = () => redis.set("hf:heartbeat:indexer", new Date().toISOString(), "EX", 90).catch(() => undefined);
void heartbeat();

const timers = [
  every("reconcile-vaults", 20_000, reconcileVaults),
  every("reconcile-closed-vaults", 5 * 60_000, reconcileClosedVaults),
  every("wallet-activity", 5 * 60_000, refreshEnrolledWallets),
  every("analytics", 10 * 60_000, refreshAnalytics),
  every("prune", 24 * 3_600_000, prune),
  setInterval(() => void heartbeat(), 15_000),
];

const health = startHealthServer(env.INDEXER_PORT, async () => (await redis.ping()) === "PONG" && (await db.$queryRaw`SELECT 1`.then(() => true)));
logger.info({ network: env.NEXT_PUBLIC_SOLANA_NETWORK, inactive: runtime.inactive }, "indexer started");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void (async () => {
      timers.forEach(clearInterval);
      await roundsQueue.close();
      health.close();
      await runtime.close();
      process.exit(0);
    })();
  });
}
