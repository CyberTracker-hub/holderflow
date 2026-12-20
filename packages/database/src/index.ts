import { randomUUID } from "node:crypto";
import { assertTransition, type CampaignState } from "@holderflow/core";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "./generated/client";

export * from "./generated/client";
export { Prisma, PrismaClient };

export type Db = PrismaClient;
/** A PrismaClient or an interactive-transaction client. */
export type DbTx = Prisma.TransactionClient;

export function createDb(connectionString: string, options: { max?: number } = {}): Db {
  const adapter = new PrismaPg({ connectionString, max: options.max ?? 10 });
  return new PrismaClient({ adapter });
}

/** Converts a DECIMAL(40,0) column value into a bigint without precision loss. */
export function decToBig(value: { toFixed(decimals: number): string }): bigint;
export function decToBig(value: { toFixed(decimals: number): string } | null | undefined): bigint | null;
export function decToBig(value: { toFixed(decimals: number): string } | null | undefined): bigint | null {
  return value === null || value === undefined ? null : BigInt(value.toFixed(0));
}

export const bigToDec = (value: bigint): Prisma.Decimal => new Prisma.Decimal(value.toString());

export class StaleStateError extends Error {
  constructor(campaignId: string, expected: string) {
    super(`Campaign ${campaignId} is no longer in state ${expected}`);
    this.name = "StaleStateError";
  }
}

export interface TransitionInput {
  campaignId: string;
  from: CampaignState;
  to: CampaignState;
  trigger: string;
  jobId?: string | null;
  roundId?: string | null;
  error?: string | null;
}

/**
 * Validated, compare-and-swap state transition. The UPDATE only succeeds when the
 * campaign is still in `from`, so two workers can never both advance the same campaign.
 * Call inside a transaction together with the writes the transition belongs to.
 */
export async function transitionCampaign(tx: DbTx, input: TransitionInput): Promise<void> {
  assertTransition(input.from, input.to);
  const updated = await tx.campaign.updateMany({
    where: { id: input.campaignId, state: input.from },
    data: { state: input.to },
  });
  if (updated.count !== 1) throw new StaleStateError(input.campaignId, input.from);
  await tx.campaignStateTransition.create({
    data: {
      campaignId: input.campaignId,
      fromState: input.from,
      toState: input.to,
      trigger: input.trigger,
      jobId: input.jobId ?? null,
      roundId: input.roundId ?? null,
      error: input.error ?? null,
    },
  });
}

export interface LedgerInput {
  campaignId: string;
  roundId?: string | null;
  type: Prisma.LedgerEntryCreateManyInput["type"];
  asset: "SOL" | "TOKEN";
  /** Signed base units: positive into the vault, negative out of it. */
  amount: bigint;
  signature?: string | null;
  idempotencyKey: string;
  memo?: string | null;
}

/** Appends ledger entries; entries whose idempotency key already exists are skipped. */
export async function appendLedger(tx: DbTx, entries: LedgerInput[]): Promise<number> {
  const rows = entries.filter((e) => e.amount !== 0n);
  if (rows.length === 0) return 0;
  const result = await tx.ledgerEntry.createMany({
    data: rows.map((e) => ({
      campaignId: e.campaignId,
      roundId: e.roundId ?? null,
      type: e.type,
      asset: e.asset,
      amount: bigToDec(e.amount),
      signature: e.signature ?? null,
      idempotencyKey: e.idempotencyKey,
      memo: e.memo ?? null,
    })),
    skipDuplicates: true,
  });
  return result.count;
}

/**
 * Books a burn: tokens that left the vault because they were destroyed. Idempotent on the
 * transaction signature. Written with SQL because the entry type postdates the Prisma client
 * that some build environments carry.
 */
export async function appendTokenBurn(tx: DbTx, entry: { campaignId: string; roundId: string; amount: bigint; signature: string }): Promise<number> {
  if (entry.amount <= 0n) throw new Error("burn amount must be positive");
  return tx.$executeRaw(
    Prisma.sql`INSERT INTO "LedgerEntry" ("id", "campaignId", "roundId", "type", "asset", "amount", "signature", "idempotencyKey", "memo") VALUES (${`lb_${randomUUID()}`}, ${entry.campaignId}, ${entry.roundId}, 'TOKEN_BURN'::"LedgerType", 'TOKEN'::"LedgerAsset", ${(-entry.amount).toString()}::numeric, ${entry.signature}, ${`burn:${entry.signature}`}, 'burned') ON CONFLICT ("idempotencyKey") DO NOTHING`,
  );
}

/** Tokens a campaign's vault has burned so far (positive number). */
export async function tokensBurned(tx: DbTx, campaignId: string): Promise<bigint> {
  const rows = await tx.$queryRaw<Array<{ total: string | null }>>(Prisma.sql`SELECT (-SUM("amount"))::text AS total FROM "LedgerEntry" WHERE "campaignId" = ${campaignId} AND "type"::text = 'TOKEN_BURN'`);
  return BigInt(rows[0]?.total ?? "0");
}

/** Sum of ledger entries per asset — the book balance of a campaign vault. */
export async function ledgerBalance(tx: DbTx, campaignId: string): Promise<{ sol: bigint; token: bigint }> {
  const groups = await tx.ledgerEntry.groupBy({ by: ["asset"], where: { campaignId }, _sum: { amount: true } });
  const pick = (asset: "SOL" | "TOKEN") => decToBig(groups.find((g) => g.asset === asset)?._sum.amount ?? null) ?? 0n;
  return { sol: pick("SOL"), token: pick("TOKEN") };
}

const SPEND_TYPES = ["SWAP_SOL_OUT", "NETWORK_FEE", "ACCOUNT_RENT", "PROTOCOL_FEE"] as const;

/** Lamports spent by a campaign since `since` (positive number). */
export async function lamportsSpentSince(tx: DbTx, campaignId: string, since: Date): Promise<bigint> {
  const sum = await tx.ledgerEntry.aggregate({
    where: { campaignId, asset: "SOL", type: { in: [...SPEND_TYPES] }, createdAt: { gte: since } },
    _sum: { amount: true },
  });
  return -(decToBig(sum._sum.amount) ?? 0n);
}

/**
 * Per-campaign execution lock stored on the campaign row. A lock is taken only if it is
 * free or expired; the token lets the owner extend and release it. This is in addition
 * to (not instead of) the compare-and-swap state transitions.
 */
export async function acquireCampaignLock(db: Db | DbTx, campaignId: string, token: string, ttlMs: number, now = new Date()): Promise<boolean> {
  const result = await db.campaign.updateMany({
    where: { id: campaignId, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }, { lockToken: token }] },
    data: { lockToken: token, lockedUntil: new Date(now.getTime() + ttlMs) },
  });
  return result.count === 1;
}

export async function releaseCampaignLock(db: Db | DbTx, campaignId: string, token: string): Promise<void> {
  await db.campaign.updateMany({ where: { id: campaignId, lockToken: token }, data: { lockToken: null, lockedUntil: null } });
}

export const SYSTEM_KEYS = {
  globalPause: "execution.globalPause",
  swapsDisabled: "execution.swapsDisabled",
  registrationsDisabled: "registrations.disabled",
  mainnetAuthorizedBy: "execution.mainnetAuthorizedBy",
} as const;

export interface Switches {
  globalPause: boolean;
  swapsDisabled: boolean;
  registrationsDisabled: boolean;
  mainnetAuthorizedBy: string | null;
}

export async function getSwitches(db: Db | DbTx): Promise<Switches> {
  const rows = await db.systemConfiguration.findMany({ where: { key: { in: Object.values(SYSTEM_KEYS) } } });
  const get = (key: string) => rows.find((r) => r.key === key)?.value;
  const authorized = get(SYSTEM_KEYS.mainnetAuthorizedBy);
  return {
    globalPause: get(SYSTEM_KEYS.globalPause) === true,
    swapsDisabled: get(SYSTEM_KEYS.swapsDisabled) === true,
    registrationsDisabled: get(SYSTEM_KEYS.registrationsDisabled) === true,
    mainnetAuthorizedBy: typeof authorized === "string" && authorized.length > 0 ? authorized : null,
  };
}

export interface AuditInput {
  actorWallet?: string | null;
  actorRole?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  ip?: string | null;
}

export async function writeAudit(tx: Db | DbTx, input: AuditInput): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorWallet: input.actorWallet ?? null,
      actorRole: input.actorRole ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      before: input.before,
      after: input.after,
      ip: input.ip ?? null,
    },
  });
}

/** Keyset pagination helpers: cursors are opaque base64url of "<iso timestamp>|<id>". */
export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
}

export function decodeCursor(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const at = new Date(iso ?? "");
  if (!id || Number.isNaN(at.getTime())) return null;
  return { at, id };
}
