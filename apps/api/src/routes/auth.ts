import { buildChallengeMessage, createSessionToken, generateNonce } from "@holderflow/security";
import { ChallengeRequest, VerifyRequest, type AuthAction } from "@holderflow/types";
import type { FastifyInstance } from "fastify";
import { getAdminRole } from "../admin-roles";
import type { ApiDeps } from "../deps";
import { ADMIN_COOKIE, APP_COOKIE, HttpError, parse, requireProof, sessionFrom, setSessionCookie } from "../http";

const CHALLENGE_TTL_SECONDS = 300;
const SESSION_TTL_SECONDS = 12 * 3600;
const ADMIN_SESSION_TTL_SECONDS = 2 * 3600;

const STATEMENTS: Record<AuthAction, string> = {
  SIGN_IN: "Sign in to manage your campaigns. Signing this message does not move funds or cost anything.",
  ADMIN_SIGN_IN: "Sign in to the operator console. Signing this message does not move funds or cost anything.",
  REGISTER_CAMPAIGN: "Register a distribution campaign for the token named in Resource. Signing does not move funds; on-chain state must also show this wallet as the token's creator.",
  ENROLL_RECIPIENT: "I agree to receive token distributions from campaigns on this network at this wallet. I can opt out at any time. Received tokens may be worthless.",
  OPT_OUT_RECIPIENT: "Stop all future token distributions to this wallet.",
};

export function registerAuthRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const strict = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

  app.post("/v1/auth/challenge", strict, async (request) => {
    const body = parse(ChallengeRequest, request.body);
    if (body.action === "REGISTER_CAMPAIGN" && !body.resource) throw new HttpError(400, "BAD_REQUEST", "REGISTER_CAMPAIGN requires the mint as resource.");
    const now = deps.ctx.now();
    const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_SECONDS * 1000);
    const nonce = generateNonce();
    // The message names the site the wallet is on. A visitor signing in on the Igloo site signs for that site, not for the main one.
    const igloo = deps.env.IGLOO_DOMAIN ? `https://${deps.env.IGLOO_DOMAIN}` : null;
    const origin = new URL(body.action === "ADMIN_SIGN_IN" ? deps.env.ADMIN_APP_URL : igloo && request.headers.origin === igloo ? igloo : deps.env.NEXT_PUBLIC_APP_URL);
    const message = buildChallengeMessage({
      domain: origin.host,
      uri: origin.origin,
      network: deps.env.NEXT_PUBLIC_SOLANA_NETWORK,
      address: body.address,
      action: body.action,
      resource: body.resource,
      statement: STATEMENTS[body.action],
      nonce,
      issuedAt: now,
      expiresAt,
    });
    await deps.nonces.put(nonce, { address: body.address, action: body.action, resource: body.resource ?? null, message, expiresAtMs: expiresAt.getTime() }, CHALLENGE_TTL_SECONDS);
    return { message, expiresAt: expiresAt.toISOString() };
  });

  app.post("/v1/auth/verify", strict, async (request, reply) => {
    const body = parse(VerifyRequest, request.body);
    const admin = /^Action: ADMIN_SIGN_IN$/m.test(body.message);
    try {
      await requireProof(deps, body, admin ? "ADMIN_SIGN_IN" : "SIGN_IN");
    } catch (error) {
      await deps.ctx.db.auditLog.create({ data: { actorWallet: body.address, action: "AUTH_FAILED", targetType: "Session", after: { code: (error as HttpError).code, admin }, ip: request.ip } });
      throw error;
    }
    if (admin) {
      const role = await getAdminRole(deps, body.address);
      if (!role) {
        await deps.ctx.db.auditLog.create({ data: { actorWallet: body.address, action: "ADMIN_AUTH_DENIED", targetType: "Session", ip: request.ip } });
        throw new HttpError(403, "FORBIDDEN", "This wallet has no operator role.");
      }
      setSessionCookie(deps, reply, ADMIN_COOKIE, createSessionToken({ address: body.address, audience: "admin", ttlSeconds: ADMIN_SESSION_TTL_SECONDS, now: deps.ctx.now() }, deps.env.SESSION_SECRET), ADMIN_SESSION_TTL_SECONDS);
      await deps.ctx.db.auditLog.create({ data: { actorWallet: body.address, actorRole: role, action: "ADMIN_SIGN_IN", targetType: "Session", ip: request.ip } });
      return { address: body.address, role };
    }
    setSessionCookie(deps, reply, APP_COOKIE, createSessionToken({ address: body.address, audience: "app", ttlSeconds: SESSION_TTL_SECONDS, now: deps.ctx.now() }, deps.env.SESSION_SECRET), SESSION_TTL_SECONDS);
    return { address: body.address };
  });

  app.post("/v1/auth/logout", async (_request, reply) => {
    reply.clearCookie(APP_COOKIE, { path: "/" });
    reply.clearCookie(ADMIN_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/v1/auth/session", async (request) => {
    const session = sessionFrom(deps, request, "app");
    const admin = sessionFrom(deps, request, "admin");
    return {
      address: session?.sub ?? null,
      expiresAt: session ? new Date(session.exp * 1000).toISOString() : null,
      admin: admin ? { address: admin.sub, role: await getAdminRole(deps, admin.sub) } : null,
    };
  });
}
