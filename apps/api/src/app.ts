import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { createReader, type DamNetwork } from "@holderflow/dam";
import { getHiddenMints } from "@holderflow/database";
import { CompositeDamStore, LegacyDamSource, PgDamStore, damExecutionConfigured, splitReader, type LegacySplitReading } from "@holderflow/engine";
import type { ApiDeps } from "./deps";
import { CSRF_HEADER, HttpError, cached, toJson } from "./http";
import { openApiDocument } from "./openapi";
import { registerAdminRoutes } from "./routes/admin";
import { registerAuthRoutes } from "./routes/auth";
import { registerCampaignRoutes } from "./routes/campaigns";
import { registerDamRoutes, type DamApi } from "./routes/dam";
import { registerDamV2Routes } from "./routes/damV2";
import { registerXLayerRoutes, rpcChain, rpcLanded, rpcReads, uploadToFlap, type XLayerApi, type XLayerToken } from "./routes/xlayer";
import { registerXLayerV2Routes } from "./routes/xlayerV2";
import { allowedOrigins, registerEventRoutes } from "./routes/events";
import { registerLaunchRoutes } from "./routes/launch";
import { registerPublicRoutes } from "./routes/public";
import { registerResidentRoutes } from "./routes/residents";
import { registerVillageRoutes } from "./routes/village";
import { registerRecipientRoutes } from "./routes/recipients";
import { registerWebhookRoutes } from "./routes/webhooks";

export async function buildApp(deps: ApiDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.logger ? { level: deps.env.LOG_LEVEL, redact: ["req.headers.authorization", "req.headers.cookie"] } : false,
    bodyLimit: 100_000,
    trustProxy: deps.env.NODE_ENV === "production" || deps.env.NODE_ENV === "staging",
  });

  app.setReplySerializer((payload) => toJson(payload));

  await app.register(helmet, {
    // The API serves JSON only; nothing it returns may load or embed anything.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: "cross-origin" },
  });
  await app.register(cors, {
    origin: allowedOrigins(deps),
    credentials: true,
    methods: ["GET", "POST", "PATCH"],
    allowedHeaders: ["content-type", CSRF_HEADER, "last-event-id"],
    maxAge: 600,
  });
  await app.register(cookie);
  await app.register(multipart);
  await app.register(rateLimit, { global: true, max: 240, timeWindow: "1 minute", allowList: (request) => request.url === "/v1/health" });

  app.setErrorHandler((error: Error & { statusCode?: number; validation?: unknown }, request, reply) => {
    if (error instanceof HttpError) {
      return reply.code(error.status).send({ error: { code: error.code, message: error.message, details: error.details } });
    }
    if (error.statusCode === 429) return reply.code(429).send({ error: { code: "RATE_LIMITED", message: "Too many requests. Slow down." } });
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: { code: "BAD_REQUEST", message: error.message } });
    }
    request.log.error({ err: error }, "unhandled error");
    // Internal details never leave the server.
    return reply.code(500).send({ error: { code: "INTERNAL", message: "Something went wrong on our side." } });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: "NOT_FOUND", message: "Route not found." } }));

  registerPublicRoutes(app, deps);
  registerAuthRoutes(app, deps);
  registerCampaignRoutes(app, deps);
  registerLaunchRoutes(app, deps);
  registerRecipientRoutes(app, deps);
  registerWebhookRoutes(app, deps);
  registerEventRoutes(app, deps);
  registerResidentRoutes(app, deps);
  registerVillageRoutes(app, deps);
  registerAdminRoutes(app, deps);

  // Dams. Coins registered before DAM are read from the existing tables as they are; the DAM
  // tables hold what the DAM cycle runner writes. Nothing on this side signs anything: the
  // DAM engine runs in the worker, and the API only reports whether it may sign.
  const readSplit = splitReader(deps.ctx.readPumpState);
  const legacy = new LegacyDamSource({
    db: deps.ctx.db,
    network: deps.env.NEXT_PUBLIC_SOLANA_NETWORK as DamNetwork,
    mainMint: deps.ctx.central?.mainMint ?? null,
    hidden: () => cached(deps, "hidden-mints", 10, () => getHiddenMints(deps.ctx.db)),
    readSplit: async (mint) => {
      // A final split cannot change, so it is remembered for a day; anything else is read again within a minute.
      const remembered = await deps.cache.get(`dam:split:${mint}`).catch(() => null);
      if (remembered) return JSON.parse(remembered) as LegacySplitReading | null;
      const reading = await readSplit(mint);
      await deps.cache.set(`dam:split:${mint}`, JSON.stringify(reading), reading?.final ? 86_400 : reading ? 60 : 30).catch(() => undefined);
      return reading;
    },
  });
  // Whether the DAM engine may sign is decided in the worker; here it is only reported.
  const damSigning = damExecutionConfigured(deps.env);
  // DAM.FUN on X Layer: a register of launches, each read from the chain before it is listed. Signs nothing.
  const xApi: XLayerApi = {
    bigDam: deps.env.XLAYER_BIG_DAM_ADDRESS ?? null,
    mainToken: deps.env.XLAYER_MAIN_TOKEN_ADDRESS ?? null,
    vault: {
      enabled: deps.env.XLAYER_BUYBACK_ENABLED,
      actions: async () => (await deps.ctx.db.xLayerVaultAction.findMany({ orderBy: { createdAt: "desc" }, take: 200 })).map((row) => ({ kind: row.kind as "BUY" | "BURN", okbWei: row.okbWei, tokens: row.tokens, txHash: row.txHash, status: row.status as "SENT" | "LANDED" | "FAILED", atMs: row.createdAt.getTime() })),
    },
    simulated: false,
    store: {
      list: async () => (await deps.ctx.db.xLayerToken.findMany({ orderBy: { createdAt: "desc" }, take: 500 })).map(xLayerRow),
      get: async (address) => {
        const row = await deps.ctx.db.xLayerToken.findFirst({ where: { address: { equals: address, mode: "insensitive" } } });
        return row ? xLayerRow(row) : null;
      },
      byHash: async (hash) => {
        const row = await deps.ctx.db.xLayerToken.findUnique({ where: { txHash: hash } });
        return row ? xLayerRow(row) : null;
      },
      put: async (token) => {
        const data = { creator: token.creator, name: token.name, symbol: token.symbol, meta: token.meta, taxBuyBps: token.taxBuyBps, taxSellBps: token.taxSellBps, txHash: token.txHash, firstBuyWei: token.firstBuyWei };
        await deps.ctx.db.xLayerToken.upsert({ where: { address: token.address }, create: { address: token.address, ...data }, update: {} });
      },
    },
    landed: rpcLanded(deps.env.XLAYER_RPC_URL),
    ...rpcReads(deps.env.XLAYER_RPC_URL),
    upload: (input) => uploadToFlap(input),
    now: () => deps.ctx.now().getTime(),
  };
  registerXLayerRoutes(app, xApi);
  // V2 on X Layer: the curve, quotes and trades are read from Flap's Portal. An order is built here and signed in the trader's own wallet.
  registerXLayerV2Routes(app, { x: xApi, chain: rpcChain(deps.env.XLAYER_RPC_URL), demo: null });

  const damStore = new CompositeDamStore(new PgDamStore(deps.ctx.db), legacy);
  const damApi: DamApi = {
    reader: createReader(damStore, { executionEnabled: damSigning }),
    mode: "live",
    newLaunchSplit: { ownBps: 10_000 - (deps.ctx.central?.shareBps ?? 0), bigDamBps: deps.ctx.central?.shareBps ?? 0 },
    network: deps.env.NEXT_PUBLIC_SOLANA_NETWORK,
    executionEnabled: damSigning,
    now: () => deps.ctx.now().getTime(),
    demo: null,
  };
  registerDamRoutes(app, damApi);
  // V2: the Explorer and the market simulator read the dams' books and work here too. Market data, trading, rewards and Shield answer "not connected", with the reason.
  registerDamV2Routes(app, { ...damApi, demoV2: null, events: async (mint) => ((await damStore.getConfig(mint)) ? damStore.events(mint) : null), config: (mint) => damStore.getConfig(mint) });

  app.get("/v1/openapi.json", async () => openApiDocument(deps.env.NEXT_PUBLIC_API_URL));

  return app;
}

const xLayerRow = (row: { address: string; creator: string; name: string; symbol: string; meta: string; taxBuyBps: number; taxSellBps: number; txHash: string; firstBuyWei: string; createdAt: Date }): XLayerToken => ({
  address: row.address,
  creator: row.creator,
  name: row.name,
  symbol: row.symbol,
  meta: row.meta,
  taxBuyBps: row.taxBuyBps,
  taxSellBps: row.taxSellBps,
  txHash: row.txHash,
  firstBuyWei: row.firstBuyWei,
  createdAtMs: row.createdAt.getTime(),
  simulated: false,
});
