import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { createReader, type DamNetwork } from "@holderflow/dam";
import { getHiddenMints } from "@holderflow/database";
import { CompositeDamStore, LegacyDamSource, PgDamStore, type LegacySplitReading } from "@holderflow/engine";
import type { ApiDeps } from "./deps";
import { CSRF_HEADER, HttpError, cached, toJson } from "./http";
import { openApiDocument } from "./openapi";
import { registerAdminRoutes } from "./routes/admin";
import { registerAuthRoutes } from "./routes/auth";
import { registerCampaignRoutes } from "./routes/campaigns";
import { registerDamRoutes } from "./routes/dam";
import { allowedOrigins, registerEventRoutes } from "./routes/events";
import { registerLaunchRoutes } from "./routes/launch";
import { registerPublicRoutes } from "./routes/public";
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
  registerAdminRoutes(app, deps);

  // Dams. Coins registered before DAM are read from the existing tables as they are; the DAM
  // tables hold what the DAM cycle runner writes. Nothing on this side signs anything: the
  // level-2 engine is not started by the API, and `executionEnabled` is reported as off.
  const legacy = new LegacyDamSource({
    db: deps.ctx.db,
    network: deps.env.NEXT_PUBLIC_SOLANA_NETWORK as DamNetwork,
    mainMint: deps.ctx.central?.mainMint ?? null,
    hidden: () => cached(deps, "hidden-mints", 10, () => getHiddenMints(deps.ctx.db)),
    readSplit: async (mint) => {
      // A final split cannot change, so it is remembered for a day; anything else is read again within a minute.
      const remembered = await deps.cache.get(`dam:split:${mint}`).catch(() => null);
      if (remembered) return JSON.parse(remembered) as LegacySplitReading | null;
      const pump = await deps.ctx.readPumpState(mint).catch(() => null);
      let reading: LegacySplitReading | null = null;
      if (pump && pump.venue !== "NOT_PUMP") {
        reading = pump.feeSharing ? { shareholders: pump.feeSharing.shareholders, final: pump.feeSharing.adminRevoked } : pump.creator ? { shareholders: [{ address: pump.creator, shareBps: 10_000 }], final: false } : null;
      }
      await deps.cache.set(`dam:split:${mint}`, JSON.stringify(reading), reading?.final ? 86_400 : pump ? 60 : 30).catch(() => undefined);
      return reading;
    },
  });
  registerDamRoutes(app, {
    reader: createReader(new CompositeDamStore(new PgDamStore(deps.ctx.db), legacy), { executionEnabled: false }),
    mode: "live",
    newLaunchSplit: { ownBps: 10_000 - (deps.ctx.central?.shareBps ?? 0), bigDamBps: deps.ctx.central?.shareBps ?? 0 },
    network: deps.env.NEXT_PUBLIC_SOLANA_NETWORK,
    executionEnabled: false,
    now: () => deps.ctx.now().getTime(),
    demo: null,
  });

  app.get("/v1/openapi.json", async () => openApiDocument(deps.env.NEXT_PUBLIC_API_URL));

  return app;
}
