import { HIDDEN_MINTS_KEY, SYSTEM_KEYS, getHiddenMints, getSwitches, ledgerBalance, writeAudit } from "@holderflow/database";
import { CampaignActionError, applyCampaignAction } from "@holderflow/engine";
import { CampaignStateSchema, SolanaAddress } from "@holderflow/types";
import { PublicKey } from "@solana/web3.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAdmin } from "../admin-roles";
import type { ApiDeps } from "../deps";
import { HttpError, notFound, parse } from "../http";

const IN_FLIGHT = ["QUOTING", "PURCHASING", "PURCHASE_CONFIRMED", "SELECTING_RECIPIENTS", "DISTRIBUTING", "RECONCILING"] as const;

const SwitchBody = z.discriminatedUnion("key", [
  z.object({ key: z.literal("globalPause"), value: z.boolean(), reason: z.string().min(3).max(300) }),
  z.object({ key: z.literal("swapsDisabled"), value: z.boolean(), reason: z.string().min(3).max(300) }),
  z.object({ key: z.literal("registrationsDisabled"), value: z.boolean(), reason: z.string().min(3).max(300) }),
  z.object({ key: z.literal("mainnetAuthorized"), value: z.boolean(), reason: z.string().min(3).max(300) }),
]);

/**
 * Operator console API. Deliberately absent: any endpoint that moves funds, changes a
 * vault address, edits a ledger entry or alters a campaign's destination. Emergency
 * controls can only STOP things.
 */
export function registerAdminRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const { db } = deps.ctx;

  app.get("/v1/admin/overview", async (request) => {
    await requireAdmin(deps, request, "VIEWER");
    const dayAgo = new Date(deps.ctx.now().getTime() - 86_400_000);
    const [byState, failedTx, ambiguousTx, discrepancies, switches, queues, heartbeats, redis, rpc] = await Promise.all([
      db.campaign.groupBy({ by: ["state"], _count: true }),
      db.blockchainTransaction.count({ where: { status: "FAILED", createdAt: { gte: dayAgo } } }),
      db.blockchainTransaction.count({ where: { status: "AMBIGUOUS" } }),
      db.auditLog.findMany({ where: { action: "RECONCILIATION_DISCREPANCY" }, orderBy: { createdAt: "desc" }, take: 20 }),
      getSwitches(db),
      deps.queue.stats().catch(() => ({})),
      deps.health.heartbeats().catch(() => ({})),
      deps.health.redis().catch(() => false),
      deps.ctx.reader.getBlockHeight().then(() => true).catch(() => false),
    ]);
    const count = (states: readonly string[]) => byState.filter((s) => states.includes(s.state)).reduce((n, s) => n + s._count, 0);
    return {
      campaigns: { byState: Object.fromEntries(byState.map((s) => [s.state, s._count])), active: count(["AWAITING_FUNDS", "READY", "COMPLETED", ...IN_FLIGHT]), inFlight: count(IN_FLIGHT), failed: count(["FAILED"]) },
      transactions: { failedLast24h: failedTx, ambiguous: ambiguousTx },
      discrepancies,
      switches,
      execution: { blockedBy: await deps.ctx.executionBlocks(), network: deps.env.NEXT_PUBLIC_SOLANA_NETWORK },
      health: { database: true, redis, rpc, heartbeats },
      queues,
      inactiveIntegrations: deps.inactive,
      recipientMode: deps.env.RECIPIENT_MODE,
      creatorRefunds: deps.env.CREATOR_REFUNDS_ENABLED,
    };
  });

  app.get("/v1/admin/campaigns", async (request) => {
    await requireAdmin(deps, request, "VIEWER");
    const query = parse(z.object({ state: CampaignStateSchema.optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }), request.query);
    const campaigns = await db.campaign.findMany({
      where: query.state ? { state: query.state } : {},
      include: { token: true, vault: true, settings: true, rounds: { orderBy: { number: "desc" }, take: 1 } },
      orderBy: { updatedAt: "desc" },
      take: query.limit,
    });
    const hidden = new Set(await getHiddenMints(db));
    return { items: campaigns.map((c) => ({ ...c, hidden: hidden.has(c.mint) })) };
  });

  /**
   * Takes a coin out of the site's lists (the Village, the feeds, the leaderboards), or puts it back.
   * Owner only. It changes what the lists show and nothing else: the coin's own page still opens,
   * its vault keeps collecting, buying and burning, and every site-wide total still counts it.
   */
  app.post("/v1/admin/campaigns/:id/listing", async (request) => {
    const admin = await requireAdmin(deps, request, "OWNER");
    const { id } = parse(z.object({ id: z.string().min(1).max(40) }), request.params);
    const body = parse(z.object({ hidden: z.boolean(), reason: z.string().min(3).max(300).optional() }), request.body);
    const campaign = await db.campaign.findUnique({ where: { id }, select: { id: true, mint: true } });
    if (!campaign) throw notFound("Campaign");
    if (body.hidden && campaign.mint === deps.ctx.central?.mainMint) throw new HttpError(409, "MAIN_TOKEN", "The main token cannot be hidden: every other coin's central share goes to it.");
    await db.$transaction(async (tx) => {
      const before = await getHiddenMints(tx);
      const after = body.hidden ? [...new Set([...before, campaign.mint])] : before.filter((m) => m !== campaign.mint);
      await tx.systemConfiguration.upsert({ where: { key: HIDDEN_MINTS_KEY }, create: { key: HIDDEN_MINTS_KEY, value: after, updatedBy: admin.wallet }, update: { value: after, updatedBy: admin.wallet } });
      await writeAudit(tx, { actorWallet: admin.wallet, actorRole: admin.role, action: body.hidden ? "CAMPAIGN_HIDE" : "CAMPAIGN_SHOW", targetType: "Campaign", targetId: id, before: { hidden: before.includes(campaign.mint) }, after: { hidden: body.hidden, reason: body.reason ?? null }, ip: request.ip });
    });
    return { campaignId: id, mint: campaign.mint, hidden: body.hidden };
  });

  /** Campaign accounting: the books next to what the chain holds right now. */
  app.get("/v1/admin/campaigns/:id/accounting", async (request) => {
    await requireAdmin(deps, request, "VIEWER");
    const { id } = parse(z.object({ id: z.string().min(1).max(40) }), request.params);
    const campaign = await db.campaign.findUnique({ where: { id }, include: { vault: true, token: true } });
    if (!campaign?.vault) throw notFound("Campaign");
    const [book, onChain, byType] = await Promise.all([
      ledgerBalance(db, id),
      deps.ctx.reader.getBalance(new PublicKey(campaign.vault.address)).catch(() => null),
      db.ledgerEntry.groupBy({ by: ["type", "asset"], where: { campaignId: id }, _sum: { amount: true }, _count: true }),
    ]);
    return {
      campaignId: id,
      vault: campaign.vault.address,
      book,
      onChainLamports: onChain,
      // On-chain may exceed the books (uningested deposit); it must never be below them.
      shortfallLamports: onChain !== null && onChain < book.sol ? book.sol - onChain : 0n,
      byType: byType.map((g) => ({ type: g.type, asset: g.asset, entries: g._count, total: g._sum.amount?.toFixed(0) ?? "0" })),
    };
  });

  app.get("/v1/admin/jobs", async (request) => {
    await requireAdmin(deps, request, "VIEWER");
    const [queues, recent, dead] = await Promise.all([
      deps.queue.stats().catch(() => ({})),
      db.workerJob.findMany({ orderBy: { createdAt: "desc" }, take: 100 }),
      db.workerJob.findMany({ where: { status: "DEAD" }, orderBy: { createdAt: "desc" }, take: 50 }),
    ]);
    return { queues, recent, deadLetter: dead };
  });

  app.get("/v1/admin/security", async (request) => {
    await requireAdmin(deps, request, "VIEWER");
    const dayAgo = new Date(deps.ctx.now().getTime() - 86_400_000);
    const [failedAuth, audit, underReview, signerRejections] = await Promise.all([
      db.auditLog.count({ where: { action: { in: ["AUTH_FAILED", "ADMIN_AUTH_DENIED"] }, createdAt: { gte: dayAgo } } }),
      db.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 200 }),
      db.wallet.findMany({ where: { OR: [{ underReview: true }, { denylisted: true }] }, take: 200 }),
      db.auditLog.findMany({ where: { action: "SIGNER_REJECTED_DISTRIBUTION" }, orderBy: { createdAt: "desc" }, take: 50 }),
    ]);
    return { failedAuthenticationsLast24h: failedAuth, signerRejections, walletsUnderReview: underReview, audit };
  });

  app.get("/v1/admin/switches", async (request) => {
    await requireAdmin(deps, request, "VIEWER");
    return getSwitches(db);
  });

  /** Emergency controls. Turning protection ON needs OPERATOR; authorizing mainnet spending needs OWNER. */
  app.post("/v1/admin/switches", async (request) => {
    const body = parse(SwitchBody, request.body);
    const admin = await requireAdmin(deps, request, body.key === "mainnetAuthorized" ? "OWNER" : "OPERATOR");
    const before = await getSwitches(db);
    const key = body.key === "mainnetAuthorized" ? SYSTEM_KEYS.mainnetAuthorizedBy : SYSTEM_KEYS[body.key];
    const value = body.key === "mainnetAuthorized" ? (body.value ? admin.wallet : "") : body.value;
    await db.$transaction(async (tx) => {
      await tx.systemConfiguration.upsert({ where: { key }, create: { key, value, updatedBy: admin.wallet }, update: { value, updatedBy: admin.wallet } });
      await writeAudit(tx, { actorWallet: admin.wallet, actorRole: admin.role, action: `SWITCH_${body.key.toUpperCase()}`, targetType: "SystemConfiguration", targetId: key, before: { ...before }, after: { value, reason: body.reason }, ip: request.ip });
    });
    await deps.ctx.events.publish({ type: "system.status", data: { executionPaused: body.key === "globalPause" ? body.value : before.globalPause } });
    return getSwitches(db);
  });

  app.post("/v1/admin/campaigns/:id/pause", async (request) => {
    const admin = await requireAdmin(deps, request, "OPERATOR");
    const { id } = parse(z.object({ id: z.string().min(1).max(40) }), request.params);
    try {
      return await applyCampaignAction(deps.ctx, id, "pause", { wallet: admin.wallet, role: admin.role === "OWNER" ? "OWNER" : "OPERATOR", ip: request.ip });
    } catch (error) {
      if (error instanceof CampaignActionError) throw new HttpError(error.code === "NOT_FOUND" ? 404 : 409, error.code, error.message);
      throw error;
    }
  });

  /**
   * Winds a campaign down. Only the OWNER may do this, and the only thing it can do with the
   * vault's funds is return them to the campaign's own creator: there is no destination input.
   */
  app.post("/v1/admin/campaigns/:id/close", async (request) => {
    const admin = await requireAdmin(deps, request, "OWNER");
    const { id } = parse(z.object({ id: z.string().min(1).max(40) }), request.params);
    try {
      const result = await applyCampaignAction(deps.ctx, id, "close", { wallet: admin.wallet, role: "OWNER", ip: request.ip });
      await deps.queue.enqueueRefund({ campaignId: id, trigger: "CLOSE" });
      return result;
    } catch (error) {
      if (error instanceof CampaignActionError) throw new HttpError(error.code === "NOT_FOUND" ? 404 : 409, error.code, error.message);
      throw error;
    }
  });

  /** Manual review: flag or clear a wallet. Flagged wallets are excluded with a visible reason. */
  app.post("/v1/admin/wallets/:address/review", async (request) => {
    const admin = await requireAdmin(deps, request, "OPERATOR");
    const { address } = parse(z.object({ address: SolanaAddress }), request.params);
    const body = parse(z.object({ underReview: z.boolean(), denylisted: z.boolean(), note: z.string().min(3).max(300) }), request.body);
    const wallet = await db.$transaction(async (tx) => {
      const row = await tx.wallet.upsert({ where: { address }, create: { address, underReview: body.underReview, denylisted: body.denylisted, reviewNote: body.note, denylistReason: body.denylisted ? body.note : null }, update: { underReview: body.underReview, denylisted: body.denylisted, reviewNote: body.note, denylistReason: body.denylisted ? body.note : null } });
      await writeAudit(tx, { actorWallet: admin.wallet, actorRole: admin.role, action: "WALLET_REVIEW", targetType: "Wallet", targetId: address, after: body, ip: request.ip });
      return row;
    });
    return wallet;
  });
}
