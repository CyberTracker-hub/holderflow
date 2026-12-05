import { verifyChallenge, verifySessionToken, type ChallengeFailure, type SessionPayload } from "@holderflow/security";
import { SolanaAddress, type AuthAction } from "@holderflow/types";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ApiDeps } from "./deps";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, "BAD_REQUEST", message, details);
export const notFound = (what: string) => new HttpError(404, "NOT_FOUND", `${what} not found.`);

/** Validates untrusted input; the error lists field paths but never echoes values back. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest("Request validation failed.", result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }
  return result.data;
}

export const APP_COOKIE = "hf_session";
export const ADMIN_COOKIE = "hf_admin";
export const CSRF_HEADER = "x-hf-csrf";

export function sessionFrom(deps: ApiDeps, request: FastifyRequest, audience: "app" | "admin"): SessionPayload | null {
  const cookie = request.cookies[audience === "app" ? APP_COOKIE : ADMIN_COOKIE];
  return verifySessionToken(cookie, deps.env.SESSION_SECRET, audience, deps.ctx.now());
}

/**
 * Requires a valid session. State-changing requests must also carry the custom CSRF
 * header: together with SameSite=Strict cookies and a strict CORS allowlist, a
 * cross-site page cannot produce such a request.
 */
export function requireSession(deps: ApiDeps, request: FastifyRequest, audience: "app" | "admin"): SessionPayload {
  const session = sessionFrom(deps, request, audience);
  if (!session) throw new HttpError(401, "UNAUTHENTICATED", "Sign in with your wallet to continue.");
  if (request.method !== "GET" && request.headers[CSRF_HEADER] !== "1") throw new HttpError(403, "CSRF", "Missing CSRF header.");
  return session;
}

export const ProofSchema = z.object({ address: SolanaAddress, message: z.string().min(1).max(2_000), signature: z.string().min(64).max(128) });
export type Proof = z.infer<typeof ProofSchema>;

const FAILURE_TEXT: Record<ChallengeFailure, string> = {
  MALFORMED_MESSAGE: "The signed message is not a HOLDERFLOW challenge.",
  UNKNOWN_OR_USED_NONCE: "This challenge was already used or never issued. Request a new one.",
  EXPIRED: "This challenge expired. Request a new one.",
  ADDRESS_MISMATCH: "The challenge was issued to a different wallet.",
  MESSAGE_MISMATCH: "The signed text differs from the challenge that was issued.",
  ACTION_MISMATCH: "The challenge was issued for a different action.",
  RESOURCE_MISMATCH: "The challenge was issued for a different resource.",
  BAD_SIGNATURE: "The signature does not match the wallet.",
};

/** Verifies a one-time signed challenge for a specific action (and resource), consuming its nonce. */
export async function requireProof(deps: ApiDeps, proof: Proof, action: AuthAction | readonly AuthAction[], resource?: string): Promise<void> {
  const result = await verifyChallenge(deps.nonces, { address: proof.address, message: proof.message, signature: proof.signature, expectedAction: action, expectedResource: resource, now: deps.ctx.now() });
  if (!result.ok) throw new HttpError(401, `CHALLENGE_${result.reason}`, FAILURE_TEXT[result.reason]);
}

export function setSessionCookie(deps: ApiDeps, reply: FastifyReply, name: string, token: string, maxAgeSeconds: number): void {
  reply.setCookie(name, token, {
    httpOnly: true,
    secure: deps.env.NODE_ENV === "production" || deps.env.NODE_ENV === "staging",
    sameSite: "strict",
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

/** JSON with bigint → decimal string. Amounts never pass through floating point on the way out. */
export const toJson = (payload: unknown): string => JSON.stringify(payload, (_key, value) => (typeof value === "bigint" ? value.toString() : value));

export async function cached<T>(deps: ApiDeps, key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<T> {
  const hit = await deps.cache.get(key).catch(() => null);
  if (hit) return JSON.parse(hit) as T;
  const value = await compute();
  await deps.cache.set(key, toJson(value), ttlSeconds).catch(() => undefined);
  return JSON.parse(toJson(value)) as T;
}
