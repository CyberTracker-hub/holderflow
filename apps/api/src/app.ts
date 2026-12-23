import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import type { ApiDeps } from "./deps";
import { CSRF_HEADER, HttpError, toJson } from "./http";
import { openApiDocument } from "./openapi";
import { registerAdminRoutes } from "./routes/admin";
import { registerAuthRoutes } from "./routes/auth";
import { registerCampaignRoutes } from "./routes/campaigns";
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

  app.get("/v1/openapi.json", async () => openApiDocument(deps.env.NEXT_PUBLIC_API_URL));

  return app;
}
