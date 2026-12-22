import { FeeRoutingError, checkSignedFeeRouting, describeQuoteMint, prepareFeeRouting, type PumpState } from "@holderflow/blockchain";
import { decodeCursor, encodeCursor, ledgerBalance, writeAudit, type Prisma } from "@holderflow/database";
import { centralOf, feePlanFor, CampaignActionError, RegistrationError, applyCampaignAction, mayUsePairs, normalizeSettings, pairVerdict, previewToken, registerCampaign, type CreatorAction } from "@holderflow/engine";
import { CampaignSettingsInput, CreateCampaignRequest, CursorQuery, RISK_DISCLOSURE_VERSION, SolanaAddress } from "@holderflow/types";
import { PublicKey } from "@solana/web3.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ApiDeps } from "../deps";
import { HttpError, ProofSchema, notFound, parse, requireProof, requireSession } from "../http";

const IdParams = z.object({ id: z.string().min(1).max(40) });
const RegisterBody = CreateCampaignRequest.extend({ proof: ProofSchema });

const REGISTRATION_STATUS: Record<RegistrationError["code"], number> = {
  REGISTRATIONS_DISABLED: 503,
  UNSUPPORTED_TOKEN: 422,
  UNSUPPORTED_VENUE: 422,
  ALREADY_REGISTERED: 409,
  CREATOR_NOT_VERIFIED: 403,
  INVALID_SETTINGS: 422,
};
const ACTION_STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, INVALID_STATE: 409, CLOSING_DISABLED: 409 } as const;

export function registerCampaignRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const { db } = deps.ctx;

  async function ownCampaign(request: FastifyRequest) {
    const session = requireSession(deps, request, "app");
    const { id } = parse(IdParams, request.params);
    const campaign = await db.campaign.findUnique({ where: { id }, include: { settings: true, vault: true, token: true } });
    if (!campaign) throw notFound("Campaign");
    if (campaign.creatorWallet !== session.sub) throw new HttpError(403, "FORBIDDEN", "Only the campaign creator can access this.");
    return { campaign, session };
  }

  /** Step 1–2 of the wizard: live validation and preview of a mint. Read-only. */
  app.get("/v1/campaigns/preview/:mint", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (request) => {
    const { mint } = parse(z.object({ mint: SolanaAddress }), request.params);
    const preview = await previewToken(deps.ctx, mint);
    return {
      ...preview,
      registrable: preview.blocking.length === 0,
      riskDisclosureVersion: RISK_DISCLOSURE_VERSION,
      // Market data is not indexed; the wizard shows these as unavailable.
      market: { priceUsd: null, marketCapUsd: null, liquidityUsd: null, volume24hUsd: null },
    };
  });

  app.post("/v1/campaigns", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parse(RegisterBody, request.body);
    if (body.acceptedRiskDisclosureVersion !== RISK_DISCLOSURE_VERSION) {
      throw new HttpError(409, "DISCLOSURE_OUTDATED", "The risk disclosure changed. Review and accept the current version.");
    }
    // The challenge is bound to this exact mint, so a signature cannot be reused for another token.
    await requireProof(deps, body.proof, "REGISTER_CAMPAIGN", body.mint);
    try {
      const result = await registerCampaign(deps.ctx, { mint: body.mint, creatorWallet: body.proof.address, settings: body.settings, riskDisclosureVersion: body.acceptedRiskDisclosureVersion, ip: request.ip });
      return reply.code(201).send(result);
    } catch (error) {
      if (error instanceof RegistrationError) throw new HttpError(REGISTRATION_STATUS[error.code], error.code, error.message, error.details);
      throw error;
    }
  });

  app.get("/v1/campaigns/:id", async (request) => {
    const { campaign } = await ownCampaign(request);
    const [book, transitions, audit] = await Promise.all([
      ledgerBalance(db, campaign.id),
      db.campaignStateTransition.findMany({ where: { campaignId: campaign.id }, orderBy: { createdAt: "desc" }, take: 50 }),
      db.auditLog.findMany({ where: { targetType: "Campaign", targetId: campaign.id }, orderBy: { createdAt: "desc" }, take: 50 }),
    ]);
    return { campaign, bookBalance: book, transitions, audit };
  });

  app.patch("/v1/campaigns/:id/settings", async (request) => {
    const { campaign, session } = await ownCampaign(request);
    if (campaign.state === "CLOSED") throw new HttpError(409, "INVALID_STATE", "Closed campaigns cannot be changed.");
    const input = parse(CampaignSettingsInput, request.body);
    let settings;
    try {
      settings = normalizeSettings(deps.ctx, input);
    } catch (error) {
      if (error instanceof RegistrationError) throw new HttpError(422, error.code, error.message, error.details);
      throw error;
    }
    const before = campaign.settings;
    const updated = await db.$transaction(async (tx) => {
      const row = await tx.campaignSettings.update({ where: { campaignId: campaign.id }, data: { ...settings, version: { increment: 1 } } });
      await writeAudit(tx, {
        actorWallet: session.sub,
        actorRole: "CREATOR",
        action: "CAMPAIGN_SETTINGS_UPDATED",
        targetType: "Campaign",
        targetId: campaign.id,
        before: JSON.parse(JSON.stringify(before, (_k, v) => (typeof v === "bigint" ? v.toString() : v))) as Prisma.InputJsonValue,
        after: JSON.parse(JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? v.toString() : v))) as Prisma.InputJsonValue,
        ip: request.ip,
      });
      return row;
    });
    await deps.ctx.events.publish({ type: "campaign.updated", campaignId: campaign.id, mint: campaign.mint });
    return updated;
  });

  for (const action of ["pause", "resume", "close"] as const satisfies readonly CreatorAction[]) {
    app.post(`/v1/campaigns/:id/${action}`, async (request) => {
      const session = requireSession(deps, request, "app");
      const { id } = parse(IdParams, request.params);
      try {
        const result = await applyCampaignAction(deps.ctx, id, action, { wallet: session.sub, role: "CREATOR", ip: request.ip });
        if (action === "resume") await deps.queue.enqueueRound({ campaignId: id, trigger: "MANUAL" });
        // Closing is final: whatever the vault still holds goes back to the creator.
        if (action === "close") await deps.queue.enqueueRefund({ campaignId: id, trigger: "CLOSE" });
        return result;
      } catch (error) {
        if (error instanceof CampaignActionError) throw new HttpError(ACTION_STATUS[error.code], error.code, error.message);
        throw error;
      }
    });
  }

  /**
   * Asks for the remaining funds of a closed campaign to be returned now — including amounts
   * too small for the automatic sweep. The destination is not an input: it is always the
   * campaign's creator wallet.
   */
  app.post("/v1/campaigns/:id/refund", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (request, reply) => {
    const { campaign } = await ownCampaign(request);
    if (!deps.env.CREATOR_REFUNDS_ENABLED) throw new HttpError(409, "REFUNDS_DISABLED", "Nothing is paid back from a vault here: what enters it stays in the coin.");
    if (campaign.state !== "CLOSED") throw new HttpError(409, "INVALID_STATE", "Funds are returned after the campaign has been closed.");
    await deps.queue.enqueueRefund({ campaignId: campaign.id, trigger: "MANUAL" });
    return reply.code(202).send({ status: "QUEUED", destination: campaign.creatorWallet });
  });

  /** Refund transactions of this campaign, newest first. */
  /**
   * Routing the coin's Pump.fun creator fees to this campaign's vault, 100%, for good.
   *
   * `prepare` returns an unsigned transaction for the creator's wallet; `send` relays it once
   * signed. The destination is not an input to either: it is always this campaign's own vault —
   * alone, or together with the central vault in the deployment's fixed split — and `send`
   * accepts nothing but that one change. Pump locks the split after it is set.
   */
  /**
   * The pair token of a coin that trades against something other than SOL, with the program that
   * owns it, read from chain. Null for a SOL-paired coin, and whenever a paired coin may not be
   * locked here: pairing off, this wallet outside the test phase, or the pair not on the checked list.
   */
  async function pairOf(pump: PumpState, wallet: string): Promise<{ mint: string; tokenProgram: string } | null> {
    if (pump.venue === "NOT_PUMP" || pump.quoteIsSol || !pump.quoteMint) return null;
    if (!mayUsePairs(deps.ctx, wallet) || !(await pairVerdict(deps.ctx, pump.quoteMint)).allowed) return null;
    const facts = describeQuoteMint(pump.quoteMint, await deps.ctx.reader.getAccount(new PublicKey(pump.quoteMint)));
    return facts ? { mint: facts.mint, tokenProgram: facts.tokenProgram } : null;
  }

  app.post("/v1/campaigns/:id/fee-routing/prepare", { config: { rateLimit: { max: 12, timeWindow: "1 minute" } } }, async (request) => {
    const { campaign, session } = await ownCampaign(request);
    if (!campaign.vault) throw new HttpError(409, "INVALID_STATE", "This campaign has no vault.");
    if (campaign.state === "CLOSED") throw new HttpError(409, "INVALID_STATE", "This campaign is closed.");
    const plan = await feePlanFor(deps.ctx, campaign);
    if (plan.notReady) throw new HttpError(409, "CENTRAL_NOT_READY", plan.notReady);
    const pump = await deps.ctx.readPumpState(campaign.mint);
    try {
      const prepared = await prepareFeeRouting(deps.ctx.reader, pump, { mint: campaign.mint, creator: session.sub, vault: campaign.vault.address, central: centralOf(plan), quote: await pairOf(pump, session.sub) });
      return { ...prepared, split: { ownShareBps: plan.ownShareBps, centralShareBps: plan.centralShareBps, centralVault: centralOf(plan)?.address ?? null } };
    } catch (error) {
      if (error instanceof FeeRoutingError) throw new HttpError(409, error.code, error.message);
      throw error;
    }
  });

  app.post("/v1/campaigns/:id/fee-routing/send", { config: { rateLimit: { max: 12, timeWindow: "1 minute" } } }, async (request) => {
    const { campaign, session } = await ownCampaign(request);
    if (!campaign.vault) throw new HttpError(409, "INVALID_STATE", "This campaign has no vault.");
    const body = parse(z.object({ transaction: z.string().min(1).max(2_000) }), request.body);
    const raw = Buffer.from(body.transaction, "base64");
    // The split is worked out again here, from settings and the database: what `prepare` returned is not trusted.
    const plan = await feePlanFor(deps.ctx, campaign);
    if (plan.notReady) throw new HttpError(409, "CENTRAL_NOT_READY", plan.notReady);
    let checked;
    try {
      // Whether the coin is paired, and with what, is read from chain here again: it is not taken from the request.
      checked = checkSignedFeeRouting(raw, session.sub, campaign.mint, campaign.vault.address, centralOf(plan), await pairOf(await deps.ctx.readPumpState(campaign.mint), session.sub));
    } catch (error) {
      throw new HttpError(422, "NOT_FEE_ROUTING", (error as Error).message);
    }
    const failure: unknown = await deps.ctx.reader.simulate(checked.transaction, []).then((result) => result.err, (error: Error) => error.message);
    if (failure) {
      const reason = typeof failure === "string" ? failure : JSON.stringify(failure);
      const hint = /InsufficientFunds|AccountNotFound|InvalidAccountForFee/.test(reason) ? " The wallet does not hold enough SOL for the fees." : "";
      throw new HttpError(422, "WOULD_FAIL", `The transaction would fail on-chain (${reason}).${hint} Nothing was sent.`);
    }
    try {
      await deps.ctx.reader.send(raw);
    } catch (error) {
      throw new HttpError(502, "BROADCAST_FAILED", `The network did not accept the transaction: ${(error as Error).message}`);
    }
    await writeAudit(db, { actorWallet: session.sub, actorRole: "CREATOR", action: "FEE_ROUTING_SUBMITTED", targetType: "Campaign", targetId: campaign.id, after: { signature: checked.signature, vault: campaign.vault.address }, ip: request.ip });
    return { signature: checked.signature };
  });

  app.get("/v1/campaigns/:id/refunds", async (request) => {
    const { campaign } = await ownCampaign(request);
    const [transactions, entries] = await Promise.all([
      db.blockchainTransaction.findMany({ where: { campaignId: campaign.id, kind: "REFUND" }, orderBy: { createdAt: "desc" }, take: 50 }),
      db.ledgerEntry.findMany({ where: { campaignId: campaign.id, type: "WITHDRAWAL" } }),
    ]);
    return {
      destination: campaign.creatorWallet,
      items: transactions.map((t) => ({
        signature: t.signature,
        status: t.status,
        at: t.confirmedAt ?? t.submittedAt ?? t.createdAt,
        lamports: entries.find((e) => e.signature === t.signature && e.asset === "SOL")?.amount.abs().toFixed(0) ?? "0",
        tokens: entries.find((e) => e.signature === t.signature && e.asset === "TOKEN")?.amount.abs().toFixed(0) ?? "0",
      })),
    };
  });

  /** Complete vault accounting, exportable as CSV. */
  app.get("/v1/campaigns/:id/ledger", async (request, reply) => {
    const { campaign } = await ownCampaign(request);
    const query = parse(CursorQuery.extend({ format: z.enum(["json", "csv"]).default("json") }), request.query);
    const cursor = decodeCursor(query.cursor);
    const limit = query.format === "csv" ? 5_000 : query.limit;
    const rows = await db.ledgerEntry.findMany({
      where: { campaignId: campaign.id, ...(cursor ? { OR: [{ createdAt: { lt: cursor.at } }, { createdAt: cursor.at, id: { lt: cursor.id } }] } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    if (query.format === "csv") {
      const escape = (v: string | null) => (v === null ? "" : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      const lines = ["createdAt,type,asset,amount_base_units,signature,memo", ...page.map((r) => [r.createdAt.toISOString(), r.type, r.asset, r.amount.toFixed(0), r.signature, r.memo].map((v) => escape(v)).join(","))];
      return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="ledger-${campaign.mint}.csv"`).send(lines.join("\n"));
    }
    const last = page[page.length - 1];
    return { items: page, balance: await ledgerBalance(db, campaign.id), nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null };
  });

  /** Campaigns owned by the signed-in wallet. */
  app.get("/v1/campaigns", async (request) => {
    const session = requireSession(deps, request, "app");
    const campaigns = await db.campaign.findMany({ where: { creatorWallet: session.sub }, include: { token: true, vault: true }, orderBy: { createdAt: "desc" } });
    return { items: campaigns };
  });
}
