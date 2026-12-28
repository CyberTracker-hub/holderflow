import { COSMETIC_SLOTS, RESIDENT_ACHIEVEMENTS, RESIDENT_COSMETICS, RESIDENT_RANKS, cosmeticUnlocked, rankForDays, residentDays } from "@holderflow/types";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ApiDeps } from "../deps";
import { HttpError, notFound, parse, requireSession } from "../http";
import { achievementsOf, findByNumber, findByWallet, joinResident, listResidents, presentResident, presentSelf, readBalances, refreshResident, residentToken, saveLook, type ResidentToken } from "../residents";

const piece = z.string().min(1).max(20);
const LookBody = z
  .object({
    cosmetics: z.object({ scarf: piece, hat: piece, item: piece, scene: piece }).partial().strict().optional(),
    showWallet: z.boolean().optional(),
  })
  .strict();

const ListQuery = z.object({
  sort: z.enum(["longest", "newest"]).default("longest"),
  limit: z.coerce.number().int().min(1).max(100).default(60),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const closed = (): HttpError => new HttpError(404, "RESIDENTS_CLOSED", "Residents are not open.");

/**
 * Igloo Residents: a cosmetic identity for wallets that hold the main token. Every right a
 * Resident has is decided here from the balance Solana reports and from time the server
 * counted. Nothing the browser sends is trusted beyond "this signed-in wallet asks".
 */
export function registerResidentRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const open = async (): Promise<ResidentToken> => {
    const token = await residentToken(deps);
    if (!token) throw closed();
    return token;
  };

  app.get("/v1/residents/config", async () => {
    const token = await residentToken(deps);
    return {
      enabled: token !== null,
      mint: token?.mint ?? null,
      symbol: token?.symbol ?? null,
      decimals: token?.decimals ?? null,
      requiredBalance: token ? token.required.toString() : null,
      checkSeconds: deps.env.RESIDENT_CHECK_SECONDS,
      maxCreditSeconds: deps.env.RESIDENT_MAX_CREDIT_SECONDS,
      ranks: RESIDENT_RANKS,
      cosmetics: RESIDENT_COSMETICS,
      achievements: RESIDENT_ACHIEVEMENTS,
      note: "Cosmetic only: no payout, no reward with a price, and nothing is sent to the platform. Holding time is counted between balance checks made by the server; what a wallet held between two checks is not known.",
    };
  });

  app.get("/v1/residents", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request) => {
    await open();
    const query = parse(ListQuery, request.query);
    return listResidents(deps, query.sort, query.limit, query.offset);
  });

  /** The signed-in wallet's own view: its Resident, or what it holds against the line. */
  app.get("/v1/residents/me", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request) => {
    const token = await open();
    const wallet = requireSession(deps, request, "app").sub;
    const row = await findByWallet(deps, wallet);
    if (!row) {
      const balance = (await readBalances(deps, token, [wallet])).get(wallet) ?? 0n;
      return { resident: null, balance: balance.toString(), requiredBalance: token.required.toString(), qualifies: balance >= token.required };
    }
    const fresh = await refreshResident(deps, token, row, deps.ctx.now(), 60).catch(() => row);
    const achievements = await achievementsOf(deps, [fresh.id]);
    return { resident: presentSelf(fresh, achievements.get(fresh.id) ?? [], token), balance: fresh.lastBalance, requiredBalance: token.required.toString(), qualifies: fresh.qualifies };
  });

  app.post("/v1/residents", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request) => {
    const token = await open();
    const wallet = requireSession(deps, request, "app").sub;
    const row = await joinResident(deps, token, wallet, deps.ctx.now());
    const achievements = await achievementsOf(deps, [row.id]);
    return { resident: presentSelf(row, achievements.get(row.id) ?? [], token) };
  });

  app.post("/v1/residents/me/refresh", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (request) => {
    const token = await open();
    const wallet = requireSession(deps, request, "app").sub;
    const row = await findByWallet(deps, wallet);
    if (!row) throw notFound("This wallet is not a Resident.");
    const fresh = await refreshResident(deps, token, row, deps.ctx.now(), 10);
    const achievements = await achievementsOf(deps, [fresh.id]);
    return { resident: presentSelf(fresh, achievements.get(fresh.id) ?? [], token) };
  });

  app.patch("/v1/residents/me", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (request) => {
    const token = await open();
    const wallet = requireSession(deps, request, "app").sub;
    const body = parse(LookBody, request.body);
    const row = await findByWallet(deps, wallet);
    if (!row) throw notFound("This wallet is not a Resident.");
    const rank = rankForDays(residentDays(Number(row.qualifiedSeconds))).key;
    for (const slot of COSMETIC_SLOTS) {
      const key = body.cosmetics?.[slot];
      if (key !== undefined && !cosmeticUnlocked(slot, key, rank)) throw new HttpError(403, "LOCKED", "That piece is not unlocked for this Resident.", { slot, key });
    }
    const saved = await saveLook(deps, row, { cosmetics: body.cosmetics as Record<string, string> | undefined, showWallet: body.showWallet });
    const achievements = await achievementsOf(deps, [saved.id]);
    return { resident: presentSelf(saved, achievements.get(saved.id) ?? [], token) };
  });

  app.get("/v1/residents/:number", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (request) => {
    await open();
    const { number } = parse(z.object({ number: z.coerce.number().int().min(1).max(2_000_000_000) }), request.params);
    const row = await findByNumber(deps, number);
    if (!row) throw notFound("No Resident has that number.");
    const achievements = await achievementsOf(deps, [row.id]);
    return presentResident(row, achievements.get(row.id) ?? [], false);
  });
}
