import { readTokenBalances } from "@holderflow/blockchain";
import { Prisma } from "@holderflow/database";
import {
  DEFAULT_COSMETICS,
  SECONDS_PER_DAY,
  cleanCosmetics,
  nextRankAfter,
  rankForDays,
  residentDays,
  residentLabel,
  type ResidentAchievementKey,
  type ResidentSelf,
  type ResidentView,
} from "@holderflow/types";
import { PublicKey } from "@solana/web3.js";
import { randomUUID } from "node:crypto";
import type { ApiDeps } from "./deps";
import { HttpError } from "./http";

/**
 * Igloo Residents.
 *
 * A Resident is a wallet that signed in and held at least the configured amount of the main
 * token when the server read its balance from Solana. Holding time is counted by the server,
 * never by the browser: two consecutive checks that both find enough tokens add the time
 * between them (up to a cap), and a check that finds too few pauses the count. Counted time
 * never goes down, so a rank and the pieces it unlocked are kept after a sale.
 *
 * What this cannot know: what a wallet held between two checks. A wallet that sells and buys
 * back inside one interval is counted as if it had held. Everything a Resident earns is
 * cosmetic, so that gap buys nothing but a drawing.
 *
 * Nothing here moves funds, signs anything or touches a vault. It reads token balances.
 */

export interface ResidentToken {
  mint: string;
  symbol: string | null;
  name: string | null;
  decimals: number;
  tokenProgram: string;
  /** Base units a wallet must hold. */
  required: bigint;
}

export interface ResidentRow {
  id: string;
  wallet: string;
  number: number;
  joinedAt: Date;
  qualifiedSeconds: bigint;
  qualifies: boolean;
  lastBalance: string;
  lastCheckedAt: Date;
  pausedAt: Date | null;
  pauses: number;
  cosmetics: unknown;
  showWallet: boolean;
}

interface AchievementRow {
  residentId: string;
  key: string;
  earnedAt: Date;
}

const COLUMNS = Prisma.sql`"id", "wallet", "number", "joinedAt", "qualifiedSeconds", "qualifies", "lastBalance"::text AS "lastBalance", "lastCheckedAt", "pausedAt", "pauses", "cosmetics", "showWallet"`;

/** A timestamp as UTC wall time, whatever time zone the database session is in. */
export const ts = (date: Date): Prisma.Sql => Prisma.sql`CAST(${date.toISOString().slice(0, 23)} AS timestamp(3))`;

/** The main token and the line, or null while Residents are off or no main token is registered. */
export async function residentToken(deps: ApiDeps): Promise<ResidentToken | null> {
  if (!deps.env.RESIDENTS_ENABLED) return null;
  const mint = deps.ctx.central?.mainMint;
  if (!mint) return null;
  const campaign = await deps.ctx.db.campaign.findUnique({ where: { mint }, select: { token: { select: { decimals: true, tokenProgram: true, symbol: true, name: true } } } });
  if (!campaign) return null;
  const { decimals, tokenProgram, symbol, name } = campaign.token;
  return { mint, symbol, name, decimals, tokenProgram, required: BigInt(deps.env.RESIDENT_MIN_TOKENS) * 10n ** BigInt(decimals) };
}

/** Balances of the main token, read from Solana, for a list of wallets. */
export async function readBalances(deps: ApiDeps, token: ResidentToken, wallets: readonly string[]): Promise<Map<string, bigint>> {
  if (!wallets.length) return new Map();
  return readTokenBalances(deps.ctx.reader, new PublicKey(token.mint), new PublicKey(token.tokenProgram), wallets);
}

/**
 * What one check does to the count. Time is added only when the wallet had enough at the
 * previous check and has enough now; any other pair of observations adds nothing.
 */
export function creditFor(prev: { qualifies: boolean; lastCheckedAt: Date }, now: Date, balance: bigint, required: bigint, maxCreditSeconds: number): { seconds: number; qualifies: boolean; change: "PAUSED" | "RESUMED" | null } {
  const qualifies = balance >= required;
  const elapsed = Math.max(0, Math.floor((now.getTime() - prev.lastCheckedAt.getTime()) / 1000));
  if (prev.qualifies && qualifies) return { seconds: Math.min(elapsed, maxCreditSeconds), qualifies, change: null };
  if (prev.qualifies && !qualifies) return { seconds: 0, qualifies, change: "PAUSED" };
  if (!prev.qualifies && qualifies) return { seconds: 0, qualifies, change: "RESUMED" };
  return { seconds: 0, qualifies, change: null };
}

async function award(deps: ApiDeps, residentId: string, keys: ResidentAchievementKey[], at: Date): Promise<void> {
  for (const key of keys) {
    await deps.ctx.db.$executeRaw(Prisma.sql`INSERT INTO "ResidentAchievement" ("residentId", "key", "earnedAt") VALUES (${residentId}, ${key}, ${ts(at)}) ON CONFLICT DO NOTHING`);
  }
}

async function logEvent(deps: ApiDeps, residentId: string, type: "JOINED" | "PAUSED" | "RESUMED", balance: bigint, required: bigint, at: Date): Promise<void> {
  await deps.ctx.db.$executeRaw(
    Prisma.sql`INSERT INTO "ResidentEvent" ("residentId", "type", "balance", "required", "at") VALUES (${residentId}, ${type}, CAST(${balance.toString()} AS decimal(40,0)), CAST(${required.toString()} AS decimal(40,0)), ${ts(at)})`,
  );
}

export async function findByWallet(deps: ApiDeps, wallet: string): Promise<ResidentRow | null> {
  const rows = await deps.ctx.db.$queryRaw<ResidentRow[]>(Prisma.sql`SELECT ${COLUMNS} FROM "Resident" WHERE "wallet" = ${wallet}`);
  return rows[0] ?? null;
}

export async function findByNumber(deps: ApiDeps, number: number): Promise<ResidentRow | null> {
  const rows = await deps.ctx.db.$queryRaw<ResidentRow[]>(Prisma.sql`SELECT ${COLUMNS} FROM "Resident" WHERE "number" = ${number}`);
  return rows[0] ?? null;
}

/**
 * Records one balance observation. The update only lands if nobody else has checked this
 * Resident since `row` was read, so a sweep and a manual refresh cannot both add the same time.
 */
export async function applyCheck(deps: ApiDeps, token: ResidentToken, row: ResidentRow, balance: bigint, now: Date): Promise<ResidentRow> {
  const credit = creditFor(row, now, balance, token.required, deps.env.RESIDENT_MAX_CREDIT_SECONDS);
  const updated = await deps.ctx.db.$queryRaw<ResidentRow[]>(Prisma.sql`
    UPDATE "Resident" SET
      "qualifiedSeconds" = "qualifiedSeconds" + ${credit.seconds},
      "qualifies" = ${credit.qualifies},
      "lastBalance" = CAST(${balance.toString()} AS decimal(40,0)),
      "lastCheckedAt" = ${ts(now)},
      "pausedAt" = ${credit.change === "PAUSED" ? ts(now) : credit.qualifies ? Prisma.sql`NULL` : Prisma.sql`"pausedAt"`},
      "pauses" = "pauses" + ${credit.change === "PAUSED" ? 1 : 0}
    WHERE "id" = ${row.id} AND "lastCheckedAt" = ${ts(row.lastCheckedAt)}
    RETURNING ${COLUMNS}`);
  const next = updated[0];
  if (!next) return (await findByWallet(deps, row.wallet)) ?? row;
  if (credit.change) await logEvent(deps, row.id, credit.change, balance, token.required, now);
  const days = residentDays(Number(next.qualifiedSeconds));
  const earned: ResidentAchievementKey[] = [];
  if (credit.change === "RESUMED") earned.push("CAME_BACK");
  if (next.pauses === 0 && days >= 7) earned.push("UNBROKEN_WEEK");
  if (next.pauses === 0 && days >= 30) earned.push("UNBROKEN_MONTH");
  if (earned.length) await award(deps, row.id, earned, now);
  return next;
}

const inWinter = (now: Date): boolean => (now.getUTCMonth() === 11 && now.getUTCDate() >= 23) || (now.getUTCMonth() === 0 && now.getUTCDate() <= 1);

/** Makes the signed-in wallet a Resident if Solana says it holds enough right now. Calling it again changes nothing. */
export async function joinResident(deps: ApiDeps, token: ResidentToken, wallet: string, now: Date): Promise<ResidentRow> {
  const existing = await findByWallet(deps, wallet);
  if (existing) return existing;
  const balance = (await readBalances(deps, token, [wallet])).get(wallet) ?? 0n;
  if (balance < token.required) {
    throw new HttpError(403, "NOT_ENOUGH", "This wallet holds too little of the main token to move in.", { balance: balance.toString(), requiredBalance: token.required.toString() });
  }
  const id = randomUUID();
  const inserted = await deps.ctx.db.$queryRaw<ResidentRow[]>(Prisma.sql`
    INSERT INTO "Resident" ("id", "wallet", "joinedAt", "lastBalance", "lastCheckedAt", "cosmetics")
    VALUES (${id}, ${wallet}, ${ts(now)}, CAST(${balance.toString()} AS decimal(40,0)), ${ts(now)}, CAST(${JSON.stringify(DEFAULT_COSMETICS)} AS jsonb))
    ON CONFLICT ("wallet") DO NOTHING
    RETURNING ${COLUMNS}`);
  const row = inserted[0];
  if (!row) {
    const other = await findByWallet(deps, wallet);
    if (!other) throw new HttpError(500, "RESIDENT_NOT_CREATED", "Could not create the Resident. Try again.");
    return other;
  }
  await logEvent(deps, row.id, "JOINED", balance, token.required, now);
  const earned: ResidentAchievementKey[] = ["MOVED_IN"];
  if (row.number <= 100) earned.push("FIRST_HUNDRED");
  if (inWinter(now)) earned.push("WINTER_ARRIVAL");
  await award(deps, row.id, earned, now);
  return row;
}

/** Reads this Resident's balance from Solana and records it, unless it was read less than `minAgeSeconds` ago. */
export async function refreshResident(deps: ApiDeps, token: ResidentToken, row: ResidentRow, now: Date, minAgeSeconds: number): Promise<ResidentRow> {
  if (now.getTime() - row.lastCheckedAt.getTime() < minAgeSeconds * 1000) return row;
  const balance = (await readBalances(deps, token, [row.wallet])).get(row.wallet) ?? 0n;
  return applyCheck(deps, token, row, balance, now);
}

/** Checks every Resident whose last check is older than the configured interval. Run on a timer by the API process. */
export async function sweepResidents(deps: ApiDeps, now: Date = deps.ctx.now(), limit = 500): Promise<{ checked: number; paused: number; resumed: number }> {
  const token = await residentToken(deps);
  if (!token) return { checked: 0, paused: 0, resumed: 0 };
  const due = new Date(now.getTime() - deps.env.RESIDENT_CHECK_SECONDS * 1000);
  const rows = await deps.ctx.db.$queryRaw<ResidentRow[]>(Prisma.sql`SELECT ${COLUMNS} FROM "Resident" WHERE "lastCheckedAt" <= ${ts(due)} ORDER BY "lastCheckedAt" ASC LIMIT ${limit}`);
  if (!rows.length) return { checked: 0, paused: 0, resumed: 0 };
  const balances = await readBalances(deps, token, rows.map((r) => r.wallet));
  let paused = 0;
  let resumed = 0;
  for (const row of rows) {
    const next = await applyCheck(deps, token, row, balances.get(row.wallet) ?? 0n, now);
    if (row.qualifies && !next.qualifies) paused += 1;
    if (!row.qualifies && next.qualifies) resumed += 1;
  }
  return { checked: rows.length, paused, resumed };
}

export async function achievementsOf(deps: ApiDeps, ids: string[]): Promise<Map<string, AchievementRow[]>> {
  const out = new Map<string, AchievementRow[]>();
  if (!ids.length) return out;
  const rows = await deps.ctx.db.$queryRaw<AchievementRow[]>(Prisma.sql`SELECT "residentId", "key", "earnedAt" FROM "ResidentAchievement" WHERE "residentId" IN (${Prisma.join(ids)}) ORDER BY "earnedAt" ASC, "key" ASC`);
  for (const row of rows) out.set(row.residentId, [...(out.get(row.residentId) ?? []), row]);
  return out;
}

export function presentResident(row: ResidentRow, achievements: AchievementRow[], own: boolean): ResidentView {
  const seconds = Number(row.qualifiedSeconds);
  const days = residentDays(seconds);
  const rank = rankForDays(days);
  const next = nextRankAfter(days);
  return {
    number: row.number,
    label: residentLabel(row.number),
    joinedAt: row.joinedAt.toISOString(),
    days,
    qualifiedSeconds: seconds,
    rank: rank.key,
    nextRank: next ? { key: next.key, minDays: next.minDays, secondsLeft: Math.max(0, next.minDays * SECONDS_PER_DAY - seconds) } : null,
    qualifies: row.qualifies,
    pausedAt: row.pausedAt ? row.pausedAt.toISOString() : null,
    cosmetics: cleanCosmetics(row.cosmetics, rank.key),
    achievements: achievements.map((a) => ({ key: a.key as ResidentAchievementKey, earnedAt: a.earnedAt.toISOString() })),
    wallet: own || row.showWallet ? row.wallet : null,
  };
}

export function presentSelf(row: ResidentRow, achievements: AchievementRow[], token: ResidentToken): ResidentSelf {
  return { ...presentResident(row, achievements, true), showWallet: row.showWallet, balance: row.lastBalance, requiredBalance: token.required.toString(), lastCheckedAt: row.lastCheckedAt.toISOString() };
}

export async function listResidents(deps: ApiDeps, sort: "longest" | "newest", limit: number, offset: number): Promise<{ total: number; holdingNow: number; items: ResidentView[] }> {
  const order = sort === "newest" ? Prisma.sql`"number" DESC` : Prisma.sql`"qualifiedSeconds" DESC, "number" ASC`;
  const [rows, counts] = await Promise.all([
    deps.ctx.db.$queryRaw<ResidentRow[]>(Prisma.sql`SELECT ${COLUMNS} FROM "Resident" ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`),
    deps.ctx.db.$queryRaw<Array<{ total: number; holding: number }>>(Prisma.sql`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE "qualifies")::int AS holding FROM "Resident"`),
  ]);
  const achievements = await achievementsOf(deps, rows.map((r) => r.id));
  return { total: counts[0]?.total ?? 0, holdingNow: counts[0]?.holding ?? 0, items: rows.map((r) => presentResident(r, achievements.get(r.id) ?? [], false)) };
}

export async function saveLook(deps: ApiDeps, row: ResidentRow, change: { cosmetics?: Record<string, string>; showWallet?: boolean }): Promise<ResidentRow> {
  const rank = rankForDays(residentDays(Number(row.qualifiedSeconds))).key;
  const cosmetics = change.cosmetics ? cleanCosmetics({ ...cleanCosmetics(row.cosmetics, rank), ...change.cosmetics }, rank) : cleanCosmetics(row.cosmetics, rank);
  const rows = await deps.ctx.db.$queryRaw<ResidentRow[]>(Prisma.sql`
    UPDATE "Resident" SET "cosmetics" = CAST(${JSON.stringify(cosmetics)} AS jsonb), "showWallet" = ${change.showWallet ?? row.showWallet}
    WHERE "id" = ${row.id} RETURNING ${COLUMNS}`);
  return rows[0] ?? row;
}
