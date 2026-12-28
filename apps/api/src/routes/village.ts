import { Prisma, getHiddenMints } from "@holderflow/database";
import { SolanaAddress } from "@holderflow/types";
import type { FastifyInstance } from "fastify";
import { randomInt } from "node:crypto";
import { z } from "zod";
import type { ApiDeps } from "../deps";
import { HttpError, cached, notFound, parse, requireSession, sessionFrom } from "../http";
import { achievementsOf, findByNumber, findByWallet, presentResident, refreshResident, residentToken, ts, type ResidentRow } from "../residents";

/**
 * V2: the parts of the Village that are for fun. The weather over the map, the Hall of Fame,
 * the Community Pick, Snowball Battles, the Terminal and Wrapped.
 *
 * Every figure comes from rounds and burns the engine already recorded. Votes, throws and
 * points are decided here on the server; nothing a browser sends is counted as given.
 * Nothing in this file moves funds, pays anything out or changes what a vault does.
 */

const SEAL = "igloo-seal-v1";
const FRACTURE = "igloo-fracture-v1";
const BLOCKS = [SEAL, FRACTURE];
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

type Feature = "map" | "community-pick" | "battles" | "terminal" | "wrapped";

const utcDay = (date: Date): string => date.toISOString().slice(0, 10);
const weekStart = (now: Date): Date => {
  const day = (now.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - day));
};

/** The dice of Snowball Battles. Rolled on the server; a test may replace it. */
export const dice = { roll: (): number => randomInt(100) };

/** What a roll of 0..99 means. No skill is involved and nothing is staked or won. */
export function outcomeOf(roll: number): { outcome: "HIT" | "SPLASH" | "MISS"; points: number } {
  if (roll < 50) return { outcome: "HIT", points: 2 };
  if (roll < 85) return { outcome: "SPLASH", points: 1 };
  return { outcome: "MISS", points: 0 };
}

interface Coin {
  id: string;
  mint: string;
  name: string | null;
  symbol: string | null;
  decimals: number;
  supply: string;
  isMain: boolean;
  registeredAt: Date;
}

const WINDOWS: Record<string, number | null> = { "1h": 3_600_000, "6h": 6 * 3_600_000, "24h": DAY_MS, "7d": 7 * DAY_MS, "30d": 30 * DAY_MS, all: null };

export function registerVillageRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const db = deps.ctx.db;
  /** Read at every request, so a feature can be switched off without rebuilding anything. */
  const off = {
    has: (feature: Feature): boolean =>
      deps.env.V2_DISABLED_FEATURES.split(",")
        .map((s) => s.trim().toLowerCase())
        .includes(feature),
  };
  const need = (feature: Feature): void => {
    if (off.has(feature)) throw new HttpError(404, "FEATURE_OFF", "This part of the Village is not open.");
  };

  /** Coins the site lists: registered, not hidden by the owner. Oldest first. */
  const listed = (): Promise<Coin[]> =>
    cached(deps, "village-coins", 15, async () => {
      const hidden = await getHiddenMints(db);
      const rows = await db.campaign.findMany({ where: { state: { not: "DRAFT" }, ...(hidden.length ? { mint: { notIn: hidden } } : {}) }, include: { token: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1_000 });
      return rows.map((c) => ({ id: c.id, mint: c.mint, name: c.token.name, symbol: c.token.symbol, decimals: c.token.decimals, supply: c.token.supply.toFixed(0), isMain: c.mint === deps.ctx.central?.mainMint, registeredAt: c.createdAt }));
    }).then((rows) => rows.map((r) => ({ ...r, registeredAt: new Date(r.registeredAt) })));

  const label = (c: Coin) => ({ mint: c.mint, name: c.name, symbol: c.symbol });

  /** The signed-in wallet's Resident, with its balance read again if the last reading is old. */
  const residentOf = async (wallet: string, maxAgeSeconds: number): Promise<ResidentRow | null> => {
    const token = await residentToken(deps);
    if (!token) return null;
    const row = await findByWallet(deps, wallet);
    if (!row) return null;
    return refreshResident(deps, token, row, deps.ctx.now(), maxAgeSeconds).catch(() => row);
  };

  app.get("/v1/features", async () => ({
    residents: (await residentToken(deps)) !== null,
    map: !off.has("map"),
    communityPick: !off.has("community-pick"),
    battles: !off.has("battles"),
    terminal: !off.has("terminal"),
    wrapped: !off.has("wrapped"),
  }));

  /**
   * The weather over the Village map, decided by the last 24 hours of blocks and nothing else:
   * northern lights when seals clearly outnumber fractures, an ice storm when it is the other
   * way round, snow otherwise, and a still sky when nothing was built.
   */
  app.get("/v1/village/weather", async () => {
    need("map");
    return cached(deps, "village-weather", 30, async () => {
      const now = deps.ctx.now();
      const coins = await listed();
      const rows = coins.length
        ? await db.$queryRaw<Array<{ algorithm: string; n: number }>>(
            Prisma.sql`SELECT "selectionAlgorithm" AS algorithm, COUNT(*)::int AS n FROM "DistributionRound" WHERE "selectionAlgorithm" IN (${Prisma.join(BLOCKS)}) AND "completedAt" >= ${ts(new Date(now.getTime() - DAY_MS))} AND "campaignId" IN (${Prisma.join(coins.map((c) => c.id))}) GROUP BY 1`,
          )
        : [];
      const seals = rows.find((r) => r.algorithm === SEAL)?.n ?? 0;
      const fractures = rows.find((r) => r.algorithm === FRACTURE)?.n ?? 0;
      const blocks = seals + fractures;
      const kind = blocks === 0 ? "STILL" : blocks >= 5 && seals >= 2 * fractures ? "NORTHERN_LIGHTS" : blocks >= 5 && fractures >= 2 * seals ? "ICE_STORM" : "SNOW";
      return { kind, seals, fractures, blocks, hours: 24, rule: "Northern lights: at least 5 blocks in 24 hours and twice as many seals as fractures. Ice storm: at least 5 blocks and twice as many fractures as seals. Otherwise snow, or a still sky when nothing was built.", asOf: now.toISOString() };
    });
  });

  /** Every finished week's race, by the same rule the race itself uses. */
  const weeks = () =>
    cached(deps, "race-weeks", 60, async () => {
      const now = deps.ctx.now();
      const coins = (await listed()).filter((c) => !c.isMain);
      if (!coins.length) return [];
      const byId = new Map(coins.map((c) => [c.id, c]));
      const rows = await db.$queryRaw<Array<{ campaignId: string; week: Date; blocks: number; last: Date }>>(
        Prisma.sql`SELECT "campaignId", date_trunc('week', "completedAt") AS week, COUNT(*)::int AS blocks, MAX("completedAt") AS last FROM "DistributionRound" WHERE "selectionAlgorithm" IN (${Prisma.join(BLOCKS)}) AND "completedAt" IS NOT NULL AND "completedAt" < ${ts(weekStart(now))} AND "campaignId" IN (${Prisma.join(coins.map((c) => c.id))}) GROUP BY 1, 2`,
      );
      const byWeek = new Map<number, typeof rows>();
      for (const row of rows) byWeek.set(row.week.getTime(), [...(byWeek.get(row.week.getTime()) ?? []), row]);
      return [...byWeek.entries()]
        .sort((a, b) => b[0] - a[0])
        .map(([start, entries]) => {
          const standing = entries
            .map((e) => ({ coin: byId.get(e.campaignId)!, blocks: e.blocks, last: e.last }))
            // Most blocks first. A tie goes to the coin that got there first, then to the older coin.
            .sort((a, b) => b.blocks - a.blocks || a.last.getTime() - b.last.getTime() || a.coin.registeredAt.getTime() - b.coin.registeredAt.getTime());
          return { start: new Date(start).toISOString(), end: new Date(start + WEEK_MS).toISOString(), podium: standing.slice(0, 3).map((s, i) => ({ place: i + 1, ...label(s.coin), blocks: s.blocks })) };
        });
    });

  /**
   * The Hall of Fame: the winner of every finished week, and who holds the title now.
   * "King of the Igloo" is the winner of the last finished week. The title is a crown on a
   * drawing. It carries no prize.
   */
  app.get("/v1/race/hall-of-fame", async () => {
    const all = await weeks();
    const crowns = new Map<string, { mint: string; name: string | null; symbol: string | null; crowns: number }>();
    for (const week of all) {
      const winner = week.podium[0];
      if (!winner) continue;
      const entry = crowns.get(winner.mint) ?? { mint: winner.mint, name: winner.name, symbol: winner.symbol, crowns: 0 };
      entry.crowns += 1;
      crowns.set(winner.mint, entry);
    }
    const lastStart = new Date(weekStart(deps.ctx.now()).getTime() - WEEK_MS).toISOString();
    const reigning = all.find((w) => w.start === lastStart)?.podium[0] ?? null;
    return {
      king: reigning ? { mint: reigning.mint, name: reigning.name, symbol: reigning.symbol, blocks: reigning.blocks, week: lastStart } : null,
      weeks: all,
      crowns: [...crowns.values()].sort((a, b) => b.crowns - a.crowns),
      note: "The igloo whose own vault built the most blocks in a week wins that week. The winner of the last finished week is King of the Igloo until the next Monday. There is no prize: the crown is a drawing.",
    };
  });

  // ─────────────── Community Pick ───────────────

  const tallyOf = async (day: string, coins: Coin[]) => {
    const rows = await db.$queryRaw<Array<{ mint: string; votes: number; first: Date }>>(Prisma.sql`SELECT "mint", COUNT(*)::int AS votes, MIN("createdAt") AS first FROM "CommunityVote" WHERE "day" = ${day} GROUP BY "mint"`);
    const byMint = new Map(coins.map((c) => [c.mint, c]));
    return rows
      .filter((r) => byMint.has(r.mint))
      .sort((a, b) => b.votes - a.votes || a.first.getTime() - b.first.getTime())
      .map((r) => ({ ...label(byMint.get(r.mint)!), votes: r.votes }));
  };

  /**
   * The Community Pick: each Resident may give one vote a day (UTC) to an igloo. Every vote
   * weighs the same, whatever the wallet holds. The pick is a ribbon for a day; it is not part
   * of the weekly race and nothing is paid for it.
   */
  app.get("/v1/community-pick", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request) => {
    need("community-pick");
    const now = deps.ctx.now();
    const today = utcDay(now);
    const yesterday = utcDay(new Date(now.getTime() - DAY_MS));
    const coins = (await listed()).filter((c) => !c.isMain);
    const [tally, before] = await Promise.all([tallyOf(today, coins), tallyOf(yesterday, coins)]);
    const session = sessionFrom(deps, request, "app");
    let mine: { resident: boolean; vote: string | null; canVote: boolean; reason: string | null } | null = null;
    if (session) {
      const row = await findByWallet(deps, session.sub);
      const vote = row ? (await db.$queryRaw<Array<{ mint: string }>>(Prisma.sql`SELECT "mint" FROM "CommunityVote" WHERE "residentId" = ${row.id} AND "day" = ${today}`))[0]?.mint ?? null : null;
      const reason = !row ? "Only Residents can vote." : vote ? "You have voted today." : !row.qualifies ? "Your count is paused: this wallet held too little at the last check." : Number(row.qualifiedSeconds) < deps.env.RESIDENT_VOTE_MIN_SECONDS ? "A Resident can vote after its first counted day." : null;
      mine = { resident: row !== null, vote, canVote: reason === null, reason };
    }
    return {
      day: today,
      endsAt: new Date(Date.parse(`${today}T00:00:00.000Z`) + DAY_MS).toISOString(),
      candidates: coins.map(label),
      tally,
      votes: tally.reduce((sum, t) => sum + t.votes, 0),
      yesterday: { day: yesterday, pick: before[0] ?? null },
      mine,
      note: "One vote per Resident per UTC day, all votes equal. A Resident must be above the line when it votes and have at least one counted day. The pick is cosmetic: it is not part of the weekly race and there is no prize.",
    };
  });

  app.post("/v1/community-pick", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request) => {
    need("community-pick");
    const wallet = requireSession(deps, request, "app").sub;
    const { mint } = parse(z.object({ mint: SolanaAddress }).strict(), request.body);
    const coin = (await listed()).find((c) => c.mint === mint && !c.isMain);
    if (!coin) throw notFound("That igloo is not in today's vote.");
    // The balance is read from Solana again for this vote: holding enough last week is not enough.
    const row = await residentOf(wallet, 0);
    if (!row) throw new HttpError(403, "NOT_RESIDENT", "Only Residents can vote.");
    if (!row.qualifies) throw new HttpError(403, "PAUSED", "This wallet holds too little of the main token right now.");
    if (Number(row.qualifiedSeconds) < deps.env.RESIDENT_VOTE_MIN_SECONDS) throw new HttpError(403, "TOO_NEW", "A Resident can vote after its first counted day.");
    const now = deps.ctx.now();
    const saved = await db.$queryRaw<Array<{ mint: string }>>(
      Prisma.sql`INSERT INTO "CommunityVote" ("residentId", "day", "mint", "createdAt") VALUES (${row.id}, ${utcDay(now)}, ${mint}, ${ts(now)}) ON CONFLICT ("residentId", "day") DO NOTHING RETURNING "mint"`,
    );
    if (!saved.length) throw new HttpError(409, "ALREADY_VOTED", "This Resident has already voted today.");
    return { day: utcDay(now), vote: mint };
  });

  // ─────────────── Snowball Battles ───────────────

  const throwsOf = (residentId: string, day: string) =>
    db.$queryRaw<Array<{ slot: number; target: string; outcome: string; points: number; createdAt: Date }>>(Prisma.sql`SELECT "slot", "target", "outcome", "points", "createdAt" FROM "SnowballThrow" WHERE "residentId" = ${residentId} AND "day" = ${day} ORDER BY "slot"`);

  /**
   * Snowball Battles: a free game. Each Resident gets a few snowballs a day and throws them at
   * igloos. The server rolls the result. Snow on an igloo is a drawing: no igloo, token or
   * on-chain progress is touched, nothing is staked, and snowballs cannot be bought.
   */
  app.get("/v1/battles", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request) => {
    need("battles");
    const now = deps.ctx.now();
    const today = utcDay(now);
    const coins = await listed();
    const byMint = new Map(coins.map((c) => [c.mint, c]));
    const [targets, throwers] = await Promise.all([
      db.$queryRaw<Array<{ target: string; hits: number; throws: number }>>(Prisma.sql`SELECT "target", COUNT(*) FILTER (WHERE "outcome" <> 'MISS')::int AS hits, COUNT(*)::int AS throws FROM "SnowballThrow" WHERE "day" = ${today} GROUP BY "target"`),
      db.$queryRaw<Array<{ number: number; points: number; throws: number }>>(
        Prisma.sql`SELECT r."number", SUM(t."points")::int AS points, COUNT(*)::int AS throws FROM "SnowballThrow" t JOIN "Resident" r ON r."id" = t."residentId" WHERE t."day" = ${today} GROUP BY r."number" ORDER BY points DESC, MAX(t."createdAt") ASC LIMIT 20`,
      ),
    ]);
    const rows = await Promise.all(throwers.map((t) => findByNumber(deps, t.number)));
    const achievements = await achievementsOf(deps, rows.flatMap((r) => (r ? [r.id] : [])));
    const session = sessionFrom(deps, request, "app");
    let mine: { resident: boolean; left: number; canThrow: boolean; reason: string | null; throws: Array<{ slot: number; target: string; outcome: string; points: number }> } | null = null;
    if (session) {
      const row = await findByWallet(deps, session.sub);
      const thrown = row ? await throwsOf(row.id, today) : [];
      const left = row ? Math.max(0, deps.env.SNOWBALLS_PER_DAY - thrown.length) : 0;
      const reason = !row ? "Only Residents get snowballs." : !row.qualifies ? "Your count is paused: this wallet held too little at the last check." : left === 0 ? "No snowballs left today. New ones arrive at 00:00 UTC." : null;
      mine = { resident: row !== null, left, canThrow: reason === null, reason, throws: thrown.map(({ createdAt: _createdAt, ...t }) => t) };
    }
    return {
      day: today,
      resetsAt: new Date(Date.parse(`${today}T00:00:00.000Z`) + DAY_MS).toISOString(),
      snowballsPerDay: deps.env.SNOWBALLS_PER_DAY,
      targets: coins.map((c) => ({ ...label(c), isMain: c.isMain })),
      snowed: targets
        .filter((t) => byMint.has(t.target))
        .sort((a, b) => b.hits - a.hits || b.throws - a.throws)
        .map((t) => ({ ...label(byMint.get(t.target)!), hits: t.hits, throws: t.throws })),
      throwers: throwers.flatMap((t, i) => {
        const row = rows[i];
        return row ? [{ points: t.points, throws: t.throws, resident: { ...presentResident(row, achievements.get(row.id) ?? [], false), wallet: null } }] : [];
      }),
      mine,
      odds: { hit: 50, splash: 35, miss: 15, points: { HIT: 2, SPLASH: 1, MISS: 0 } },
      note: "Free. No stake, no prize, and no way to buy snowballs. The server rolls every throw. Snow on an igloo is a drawing: nothing about the igloo, its token or its blocks changes.",
    };
  });

  app.post("/v1/battles/throw", { config: { rateLimit: { max: 12, timeWindow: "1 minute" } } }, async (request) => {
    need("battles");
    const wallet = requireSession(deps, request, "app").sub;
    const { target } = parse(z.object({ target: SolanaAddress }).strict(), request.body);
    const coin = (await listed()).find((c) => c.mint === target);
    if (!coin) throw notFound("That igloo is not in the Village.");
    const row = await residentOf(wallet, 60);
    if (!row) throw new HttpError(403, "NOT_RESIDENT", "Only Residents get snowballs.");
    if (!row.qualifies) throw new HttpError(403, "PAUSED", "This wallet holds too little of the main token right now.");
    const now = deps.ctx.now();
    const day = utcDay(now);
    const result = outcomeOf(dice.roll());
    // The slot is the next free one. Two requests racing for the same slot collide on the unique index, and the loser tries the next.
    for (let attempt = 0; attempt < deps.env.SNOWBALLS_PER_DAY + 1; attempt++) {
      const used = (await throwsOf(row.id, day)).length;
      if (used >= deps.env.SNOWBALLS_PER_DAY) throw new HttpError(409, "NO_SNOWBALLS", "No snowballs left today. New ones arrive at 00:00 UTC.");
      const saved = await db.$queryRaw<Array<{ slot: number }>>(
        Prisma.sql`INSERT INTO "SnowballThrow" ("residentId", "day", "slot", "target", "outcome", "points", "createdAt") VALUES (${row.id}, ${day}, ${used + 1}, ${target}, ${result.outcome}, ${result.points}, ${ts(now)}) ON CONFLICT ("residentId", "day", "slot") DO NOTHING RETURNING "slot"`,
      );
      if (saved.length) return { ...result, target, slot: saved[0]!.slot, left: deps.env.SNOWBALLS_PER_DAY - saved[0]!.slot };
    }
    throw new HttpError(409, "NO_SNOWBALLS", "No snowballs left today. New ones arrive at 00:00 UTC.");
  });

  // ─────────────── Terminal ───────────────

  /**
   * The Terminal: what every listed vault did in a window of time, from recorded rounds and
   * burns. Figures this deployment has no source for are named as unavailable, never filled in.
   */
  app.get("/v1/terminal", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request) => {
    need("terminal");
    const { window } = parse(z.object({ window: z.enum(["1h", "6h", "24h", "7d", "30d", "all"]).default("24h") }), request.query);
    return cached(deps, `terminal-${window}`, 20, async () => {
      const now = deps.ctx.now();
      const span = WINDOWS[window] ?? null;
      const from = span === null ? null : new Date(now.getTime() - span);
      const coins = await listed();
      const ids = coins.map((c) => c.id);
      const sinceRounds = from ? Prisma.sql`AND "completedAt" >= ${ts(from)}` : Prisma.empty;
      const sinceLedger = from ? Prisma.sql`AND "createdAt" >= ${ts(from)}` : Prisma.empty;
      const [rounds, burns] = ids.length
        ? await Promise.all([
            db.$queryRaw<Array<{ campaignId: string; seals: number; fractures: number; spent: string; last: Date | null }>>(
              Prisma.sql`SELECT "campaignId", COUNT(*) FILTER (WHERE "selectionAlgorithm" = ${SEAL})::int AS seals, COUNT(*) FILTER (WHERE "selectionAlgorithm" = ${FRACTURE})::int AS fractures, COALESCE(SUM("solSpentLamports"), 0)::text AS spent, MAX("completedAt") AS last FROM "DistributionRound" WHERE "selectionAlgorithm" IN (${Prisma.join(BLOCKS)}) AND "completedAt" IS NOT NULL ${sinceRounds} AND "campaignId" IN (${Prisma.join(ids)}) GROUP BY "campaignId"`,
            ),
            db.$queryRaw<Array<{ campaignId: string; burned: string; burns: number }>>(
              Prisma.sql`SELECT "campaignId", (-SUM("amount"))::text AS burned, COUNT(*)::int AS burns FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN' ${sinceLedger} AND "campaignId" IN (${Prisma.join(ids)}) GROUP BY "campaignId"`,
            ),
          ])
        : [[], []];
      const roundsOf = new Map(rounds.map((r) => [r.campaignId, r]));
      const burnsOf = new Map(burns.map((b) => [b.campaignId, b]));
      const items = coins
        .map((c) => {
          const r = roundsOf.get(c.id);
          const b = burnsOf.get(c.id);
          const burned = b ? b.burned.split(".")[0]! : "0";
          return {
            ...label(c),
            isMain: c.isMain,
            decimals: c.decimals,
            blocks: (r?.seals ?? 0) + (r?.fractures ?? 0),
            seals: r?.seals ?? 0,
            fractures: r?.fractures ?? 0,
            solSpentLamports: r?.spent ?? "0",
            burns: b?.burns ?? 0,
            tokensBurned: burned,
            /** Burned in this window as millionths of the supply the coin had when it was registered. */
            burnedPpm: BigInt(c.supply) > 0n ? ((BigInt(burned) * 1_000_000n) / BigInt(c.supply)).toString() : null,
            lastBlockAt: r?.last ? r.last.toISOString() : null,
            registeredAt: c.registeredAt.toISOString(),
          };
        })
        .sort((a, b) => b.blocks - a.blocks || Number(BigInt(b.solSpentLamports) - BigInt(a.solSpentLamports)) || a.registeredAt.localeCompare(b.registeredAt));
      return {
        window,
        from: from ? from.toISOString() : null,
        to: now.toISOString(),
        totals: {
          igloos: coins.length,
          active: items.filter((i) => i.blocks > 0).length,
          blocks: items.reduce((n, i) => n + i.blocks, 0),
          seals: items.reduce((n, i) => n + i.seals, 0),
          fractures: items.reduce((n, i) => n + i.fractures, 0),
          burns: items.reduce((n, i) => n + i.burns, 0),
          solSpentLamports: items.reduce((n, i) => n + BigInt(i.solSpentLamports), 0n).toString(),
        },
        items,
        unavailable: [
          { key: "price", label: "Price and market cap", reason: "No price source is connected to this deployment." },
          { key: "volume", label: "Trading volume", reason: "Trades are not indexed here. Only the vaults' own purchases are recorded." },
          { key: "holders", label: "Holder counts", reason: "Holders are not indexed here." },
        ],
        note: "SOL spent counts SOL only: a paired coin's purchases in its pair token are not converted. Every figure is from recorded, confirmed rounds and burns.",
      };
    });
  });

  // ─────────────── Wrapped ───────────────

  /** An igloo's story so far, from its own rounds and burns. For the Wrapped page and its share cards. */
  app.get("/v1/wrapped/igloo/:mint", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request) => {
    need("wrapped");
    const { mint } = parse(z.object({ mint: SolanaAddress }), request.params);
    const coin = (await listed()).find((c) => c.mint === mint);
    if (!coin) throw notFound("That igloo is not in the Village.");
    return cached(deps, `wrapped-igloo-${mint}`, 60, async () => {
      const now = deps.ctx.now();
      const [totals, burned, biggest, busiest, hall] = await Promise.all([
        db.$queryRaw<Array<{ seals: number; fractures: number; spent: string; first: Date | null; last: Date | null }>>(
          Prisma.sql`SELECT COUNT(*) FILTER (WHERE "selectionAlgorithm" = ${SEAL})::int AS seals, COUNT(*) FILTER (WHERE "selectionAlgorithm" = ${FRACTURE})::int AS fractures, COALESCE(SUM("solSpentLamports"), 0)::text AS spent, MIN("completedAt") AS first, MAX("completedAt") AS last FROM "DistributionRound" WHERE "campaignId" = ${coin.id} AND "selectionAlgorithm" IN (${Prisma.join(BLOCKS)}) AND "completedAt" IS NOT NULL`,
        ),
        db.$queryRaw<Array<{ burned: string | null; burns: number }>>(Prisma.sql`SELECT (-SUM("amount"))::text AS burned, COUNT(*)::int AS burns FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN' AND "campaignId" = ${coin.id}`),
        db.$queryRaw<Array<{ amount: string; block: number | null; at: Date }>>(
          Prisma.sql`SELECT (-l."amount")::text AS amount, r."number" AS block, l."createdAt" AS at FROM "LedgerEntry" l LEFT JOIN "DistributionRound" r ON r."id" = l."roundId" WHERE l."type"::text = 'TOKEN_BURN' AND l."campaignId" = ${coin.id} ORDER BY l."amount" ASC LIMIT 1`,
        ),
        db.$queryRaw<Array<{ day: string; blocks: number }>>(
          Prisma.sql`SELECT to_char("completedAt", 'YYYY-MM-DD') AS day, COUNT(*)::int AS blocks FROM "DistributionRound" WHERE "campaignId" = ${coin.id} AND "selectionAlgorithm" IN (${Prisma.join(BLOCKS)}) AND "completedAt" IS NOT NULL GROUP BY 1 ORDER BY blocks DESC, day ASC LIMIT 1`,
        ),
        coin.isMain ? Promise.resolve([]) : weeks(),
      ]);
      const t = totals[0];
      const tokensBurned = (burned[0]?.burned ?? "0").split(".")[0]!;
      return {
        ...label(coin),
        isMain: coin.isMain,
        decimals: coin.decimals,
        registeredAt: coin.registeredAt.toISOString(),
        daysInVillage: Math.max(1, Math.ceil((now.getTime() - coin.registeredAt.getTime()) / DAY_MS)),
        blocks: (t?.seals ?? 0) + (t?.fractures ?? 0),
        seals: t?.seals ?? 0,
        fractures: t?.fractures ?? 0,
        solSpentLamports: t?.spent ?? "0",
        burns: burned[0]?.burns ?? 0,
        tokensBurned,
        /** What this vault burned, as millionths of the supply the coin had when it was registered. */
        burnedPpm: BigInt(coin.supply) > 0n ? ((BigInt(tokensBurned) * 1_000_000n) / BigInt(coin.supply)).toString() : null,
        firstBlockAt: t?.first ? t.first.toISOString() : null,
        lastBlockAt: t?.last ? t.last.toISOString() : null,
        biggestBurn: biggest[0] ? { amount: biggest[0].amount.split(".")[0]!, block: biggest[0].block, at: biggest[0].at.toISOString() } : null,
        busiestDay: busiest[0] ?? null,
        crowns: hall.filter((w) => w.podium[0]?.mint === coin.mint).length,
        podiums: hall.filter((w) => w.podium.some((p) => p.mint === coin.mint)).length,
        asOf: now.toISOString(),
      };
    });
  });

  /** A Resident's story so far. Never the wallet address or what the wallet holds. */
  app.get("/v1/wrapped/resident/:number", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request) => {
    need("wrapped");
    if (!(await residentToken(deps))) throw new HttpError(404, "RESIDENTS_CLOSED", "Residents are not open.");
    const { number } = parse(z.object({ number: z.coerce.number().int().min(1).max(2_000_000_000) }), request.params);
    const row = await findByNumber(deps, number);
    if (!row) throw notFound("No Resident has that number.");
    const [achievements, votes, throws] = await Promise.all([
      achievementsOf(deps, [row.id]),
      db.$queryRaw<Array<{ votes: number }>>(Prisma.sql`SELECT COUNT(*)::int AS votes FROM "CommunityVote" WHERE "residentId" = ${row.id}`),
      db.$queryRaw<Array<{ throws: number; hits: number; points: number }>>(Prisma.sql`SELECT COUNT(*)::int AS throws, COUNT(*) FILTER (WHERE "outcome" = 'HIT')::int AS hits, COALESCE(SUM("points"), 0)::int AS points FROM "SnowballThrow" WHERE "residentId" = ${row.id}`),
    ]);
    return { resident: { ...presentResident(row, achievements.get(row.id) ?? [], false), wallet: null }, votes: votes[0]?.votes ?? 0, snowballs: throws[0]?.throws ?? 0, directHits: throws[0]?.hits ?? 0, snowPoints: throws[0]?.points ?? 0, pauses: row.pauses };
  });
}
