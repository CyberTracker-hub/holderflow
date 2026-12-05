import { verifyWebhookAuthorization } from "@holderflow/security";
import type { FastifyInstance } from "fastify";
import type { ApiDeps } from "../deps";
import { HttpError } from "../http";

const SIGNATURE_RE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const MAX_SIGNATURES = 200;

/**
 * Blockchain event ingestion from Helius webhooks.
 *
 * Helius authenticates deliveries only with the `authHeader` configured on the webhook
 * (sent verbatim as Authorization); payloads are not signed. So the body is used for one
 * thing only: transaction signatures to look at. Every signature is then re-read from
 * RPC by a worker, which is where amounts, accounts and finality come from. A forged
 * delivery can at worst make us check a transaction.
 */
export function registerWebhookRoutes(app: FastifyInstance, deps: ApiDeps): void {
  app.post("/v1/webhooks/helius", { bodyLimit: 2_000_000, config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (request) => {
    if (!verifyWebhookAuthorization(request.headers.authorization, deps.env.HELIUS_WEBHOOK_SECRET)) {
      throw new HttpError(401, "UNAUTHENTICATED", "Invalid webhook authorization.");
    }
    const body = request.body;
    if (!Array.isArray(body)) throw new HttpError(400, "BAD_REQUEST", "Expected an array of transactions.");
    const signatures = new Set<string>();
    for (const item of body.slice(0, MAX_SIGNATURES)) {
      const signature = (item as { signature?: unknown; transaction?: { signatures?: unknown[] } } | null)?.signature ?? (item as { transaction?: { signatures?: unknown[] } } | null)?.transaction?.signatures?.[0];
      if (typeof signature === "string" && SIGNATURE_RE.test(signature)) signatures.add(signature);
    }
    await Promise.all([...signatures].map((signature) => deps.queue.enqueueSignature({ signature, hint: "HELIUS_WEBHOOK" })));
    return { accepted: signatures.size };
  });
}
