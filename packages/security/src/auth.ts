import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import nacl from "tweetnacl";

export interface ChallengeParams {
  /** Host the user is signing in to, e.g. "holderflow.example". Bound into the message. */
  domain: string;
  uri: string;
  network: string;
  address: string;
  action: string;
  /** Optional resource the action is scoped to — e.g. the mint of the campaign being registered. */
  resource?: string;
  statement: string;
  nonce: string;
  issuedAt: Date;
  expiresAt: Date;
}

export interface ChallengeRecord {
  address: string;
  action: string;
  resource: string | null;
  message: string;
  expiresAtMs: number;
}

/** Single-use nonce storage. `take` must be atomic (Redis GETDEL) so a nonce can never be replayed. */
export interface NonceStore {
  put(nonce: string, record: ChallengeRecord, ttlSeconds: number): Promise<void>;
  take(nonce: string): Promise<ChallengeRecord | null>;
}

export class MemoryNonceStore implements NonceStore {
  private readonly records = new Map<string, ChallengeRecord>();
  async put(nonce: string, record: ChallengeRecord, _ttlSeconds?: number): Promise<void> {
    this.records.set(nonce, record);
  }
  async take(nonce: string): Promise<ChallengeRecord | null> {
    const record = this.records.get(nonce) ?? null;
    this.records.delete(nonce);
    return record;
  }
}

export const generateNonce = (): string => randomBytes(24).toString("base64url");

/**
 * Human-readable, domain-bound message. It deliberately does NOT open with the Sign-In With
 * Solana header ("… wants you to sign in with your Solana account:"): wallets such as Phantom
 * recognise that header, parse the rest against the strict SIWS grammar and refuse to show a
 * message that carries anything else. This challenge has its own fields (Action, Resource), so
 * it is presented as a plain message, which every wallet displays as written. The binding to
 * domain, address, nonce, action and expiry is enforced by verifyChallenge, not by the wallet.
 */
export function buildChallengeMessage(p: ChallengeParams): string {
  const lines = [
    `${p.domain} asks you to approve this request with your Solana wallet:`,
    p.address,
    "",
    p.statement,
    "",
    `URI: ${p.uri}`,
    "Version: 1",
    `Chain ID: ${p.network}`,
    `Nonce: ${p.nonce}`,
    `Issued At: ${p.issuedAt.toISOString()}`,
    `Expiration Time: ${p.expiresAt.toISOString()}`,
    `Action: ${p.action}`,
  ];
  if (p.resource) lines.push(`Resource: ${p.resource}`);
  return lines.join("\n");
}

export const extractNonce = (message: string): string | null => /^Nonce: (\S+)$/m.exec(message)?.[1] ?? null;

export function isValidAddress(address: string): boolean {
  try {
    return new PublicKey(address).toBase58() === address;
  } catch {
    return false;
  }
}

/** True only for addresses on the ed25519 curve — i.e. ones a wallet can actually sign for. */
export function isOnCurveAddress(address: string): boolean {
  try {
    return PublicKey.isOnCurve(new PublicKey(address).toBytes());
  } catch {
    return false;
  }
}

export function verifyEd25519(message: string, signatureBase58: string, address: string): boolean {
  try {
    const signature = bs58.decode(signatureBase58);
    if (signature.length !== 64) return false;
    return nacl.sign.detached.verify(new TextEncoder().encode(message), signature, new PublicKey(address).toBytes());
  } catch {
    return false;
  }
}

export type ChallengeFailure =
  | "MALFORMED_MESSAGE"
  | "UNKNOWN_OR_USED_NONCE"
  | "EXPIRED"
  | "ADDRESS_MISMATCH"
  | "MESSAGE_MISMATCH"
  | "ACTION_MISMATCH"
  | "RESOURCE_MISMATCH"
  | "BAD_SIGNATURE";

export type ChallengeResult = { ok: true; record: ChallengeRecord } | { ok: false; reason: ChallengeFailure };

export interface VerifyChallengeInput {
  address: string;
  message: string;
  signature: string;
  expectedAction: string | readonly string[];
  expectedResource?: string;
  now: Date;
}

/**
 * Verifies a signed challenge. The nonce is consumed before anything else is checked, so
 * every attempt — successful or not — burns it. The signed text must match, byte for
 * byte, the message this server issued for that nonce.
 */
export async function verifyChallenge(store: NonceStore, input: VerifyChallengeInput): Promise<ChallengeResult> {
  const nonce = extractNonce(input.message);
  if (!nonce) return { ok: false, reason: "MALFORMED_MESSAGE" };
  const record = await store.take(nonce);
  if (!record) return { ok: false, reason: "UNKNOWN_OR_USED_NONCE" };
  if (record.expiresAtMs <= input.now.getTime()) return { ok: false, reason: "EXPIRED" };
  if (record.address !== input.address) return { ok: false, reason: "ADDRESS_MISMATCH" };
  if (record.message !== input.message) return { ok: false, reason: "MESSAGE_MISMATCH" };
  const actions = typeof input.expectedAction === "string" ? [input.expectedAction] : input.expectedAction;
  if (!actions.includes(record.action)) return { ok: false, reason: "ACTION_MISMATCH" };
  if (input.expectedResource !== undefined && record.resource !== input.expectedResource) {
    return { ok: false, reason: "RESOURCE_MISMATCH" };
  }
  if (!verifyEd25519(input.message, input.signature, input.address)) return { ok: false, reason: "BAD_SIGNATURE" };
  return { ok: true, record };
}

export interface SessionPayload {
  sub: string;
  /** Session kind: wallet sessions and admin sessions are never interchangeable. */
  aud: "app" | "admin";
  iat: number;
  exp: number;
  jti: string;
}

const sign = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("base64url");

export function createSessionToken(input: { address: string; audience: "app" | "admin"; ttlSeconds: number; now: Date }, secret: string): string {
  const iat = Math.floor(input.now.getTime() / 1000);
  const payload: SessionPayload = { sub: input.address, aud: input.audience, iat, exp: iat + input.ttlSeconds, jti: randomBytes(12).toString("base64url") };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

export function verifySessionToken(token: string | undefined, secret: string, audience: "app" | "admin", now: Date): SessionPayload | null {
  if (!token) return null;
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra !== undefined) return null;
  if (!constantTimeEqual(mac, sign(body, secret))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
    if (payload.aud !== audience) return null;
    if (typeof payload.exp !== "number" || payload.exp * 1000 <= now.getTime()) return null;
    if (typeof payload.sub !== "string" || !isValidAddress(payload.sub)) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Constant-time string comparison that does not leak length through early exit. */
export function constantTimeEqual(a: string, b: string): boolean {
  const ha = createHmac("sha256", "hf-compare").update(a).digest();
  const hb = createHmac("sha256", "hf-compare").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Helius does not sign webhook payloads. The only authentication is the `authHeader`
 * configured on the webhook, delivered verbatim as the Authorization header.
 * The payload is therefore treated as an untrusted hint and re-verified against RPC.
 */
export function verifyWebhookAuthorization(received: string | undefined, expected: string | undefined): boolean {
  if (!expected || expected.length < 16 || !received) return false;
  return constantTimeEqual(received, expected);
}
