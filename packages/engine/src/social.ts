import { createHmac, randomBytes } from "node:crypto";
import { Prisma } from "@holderflow/database";
import type { EngineContext } from "./context";

/**
 * Automatic posts on X, from the platform's own account.
 *
 * Every figure in a post is read from the database rows that the engine writes after a
 * transaction is confirmed on-chain: nothing is estimated and nothing about price is said.
 * Posts are first written to an outbox (the WorkerJob table, queue "x-posts", one row per
 * post with a key that can only exist once) and sent from there, so a post is never sent
 * twice and the operator console shows what was posted and what was not.
 *
 * The X API endpoint and authentication used here are the documented ones:
 * POST https://api.x.com/2/tweets with OAuth 1.0a user context
 * (docs.x.com/x-api/posts/create-post). Self-serve apps may carry one cashtag per post,
 * so no text here contains more than one.
 */

export const X_QUEUE = "x-posts";
const MARKER_KEY = "xPosts.started";
const BLOCK_ALGORITHMS = ["igloo-seal-v1", "igloo-fracture-v1"];
/** Blocks-built counts worth a post of their own. */
export const BLOCK_MILESTONES = [1, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000];
/** Shares of supply frozen worth a post, in basis points. */
export const FROZEN_MILESTONES_BPS = [100, 200, 500, 1_000, 1_500, 2_000, 2_500, 3_000, 4_000, 5_000];
/** Village sizes worth a post. */
export const VILLAGE_MILESTONES = [10, 25, 50, 100, 250, 500, 1_000];
/** A post still unsent after this long is dropped: it would describe old news. */
const STALE_AFTER_MS = 12 * 3_600_000;
const MAX_ATTEMPTS = 3;
const POST_URL = "https://api.x.com/2/tweets";

export interface XCredentials {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessTokenSecret: string;
}

export interface XPostOptions {
  /** The public address of the site, without a trailing slash. */
  appUrl: string;
  scope: "main" | "all";
  maxPerDay: number;
  digestHours: number;
}

/* ─────────────────────────── OAuth 1.0a ─────────────────────────── */

/** RFC 3986 percent-encoding, as OAuth 1.0a requires. */
const enc = (value: string): string => encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The OAuth 1.0a signature (HMAC-SHA1) for a request. `params` are the query and form
 * parameters that take part in the signature; a JSON body does not.
 */
export function oauth1Signature(method: string, url: string, params: Record<string, string>, consumerSecret: string, tokenSecret: string): string {
  const normalized = Object.entries(params)
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort(([ak, av], [bk, bv]) => (ak === bk ? (av < bv ? -1 : av > bv ? 1 : 0) : ak < bk ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const base = [method.toUpperCase(), enc(url), enc(normalized)].join("&");
  return createHmac("sha1", `${enc(consumerSecret)}&${enc(tokenSecret)}`).update(base).digest("base64");
}

/** The Authorization header for a JSON request to the X API on behalf of the posting account. */
export function oauth1Header(method: string, url: string, credentials: XCredentials, at: { nonce: string; timestamp: number }): string {
  const oauth: Record<string, string> = {
    oauth_consumer_key: credentials.apiKey,
    oauth_nonce: at.nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(at.timestamp),
    oauth_token: credentials.accessToken,
    oauth_version: "1.0",
  };
  const signature = oauth1Signature(method, url, oauth, credentials.apiSecret, credentials.accessTokenSecret);
  return `OAuth ${Object.entries({ ...oauth, oauth_signature: signature })
    .map(([k, v]) => `${enc(k)}="${enc(v)}"`)
    .join(", ")}`;
}

export type XPostResult =
  | { outcome: "POSTED"; id: string }
  /** X answered and refused. `retry` is true only for rate limiting and server-side errors. */
  | { outcome: "REFUSED"; status: number; detail: string; retry: boolean }
  /** No answer was read. X refuses a second post with identical text, so trying again cannot post twice. */
  | { outcome: "UNKNOWN"; detail: string };

export interface XClient {
  post(text: string): Promise<XPostResult>;
}

export function createXClient(credentials: XCredentials, fetchImpl: typeof fetch = fetch, now: () => Date = () => new Date()): XClient {
  return {
    async post(text) {
      const authorization = oauth1Header("POST", POST_URL, credentials, { nonce: randomBytes(16).toString("hex"), timestamp: Math.floor(now().getTime() / 1_000) });
      let response: Response;
      try {
        response = await fetchImpl(POST_URL, { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15_000) });
      } catch (error) {
        return { outcome: "UNKNOWN", detail: String(error).slice(0, 300) };
      }
      const body = await response.text().catch(() => "");
      if (response.status === 201 || response.status === 200) {
        try {
          const id = (JSON.parse(body) as { data?: { id?: string } }).data?.id;
          if (id) return { outcome: "POSTED", id };
        } catch {
          /* fall through: answered 2xx without a post id */
        }
        return { outcome: "UNKNOWN", detail: "X answered without a post id" };
      }
      return { outcome: "REFUSED", status: response.status, detail: body.slice(0, 300), retry: response.status === 429 || response.status >= 500 };
    },
  };
}

/* ─────────────────────────── wording ─────────────────────────── */

/** Lamports as SOL with two decimals, rounded down. Integer maths. */
function sol(lamports: bigint): string {
  const hundredths = lamports / 10_000_000n;
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}`;
}

/** Whole tokens, compact: 8,240,000 → "8.24M". Rounded down. */
function tokens(units: bigint, decimals: number): string {
  const whole = units / 10n ** BigInt(decimals);
  for (const [size, suffix] of [[1_000_000_000n, "B"], [1_000_000n, "M"], [1_000n, "K"]] as const) {
    if (whole >= size) {
      const hundredths = (whole * 100n) / size;
      return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}${suffix}`;
    }
  }
  return whole.toString();
}

/** Basis points as a percentage, rounded down to two decimals: 405 → "4.05%". */
const percent = (bps: bigint): string => `${bps / 100n}${bps % 100n === 0n ? "" : `.${(bps % 100n).toString().padStart(2, "0").replace(/0$/, "")}`}%`;

/**
 * How a coin is named in a post: its symbol as a cashtag when the symbol is plain letters and
 * digits, otherwise its name with anything but plain characters removed. Coins are launched by
 * anyone, so nothing a creator typed reaches a post unfiltered.
 */
export function coinLabel(symbol: string | null, name: string | null): string {
  const clean = (symbol ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
  if (clean) return `$${clean}`;
  return (name ?? "").replace(/[^A-Za-z0-9 ]/g, "").trim().slice(0, 24) || "An igloo";
}

export interface CoinFigures {
  mint: string;
  label: string;
  decimals: number;
  blocks: number;
  burned: bigint;
  frozenBps: bigint | null;
}

export const postText = {
  digest(coin: CoinFigures, d: { blocks: number; lamports: bigint; bought: bigint; burned: bigint; hours: number }, url: string): string {
    return [
      `${coin.label} built ${d.blocks} ice ${d.blocks === 1 ? "block" : "blocks"} in the last ${d.hours} ${d.hours === 1 ? "hour" : "hours"}.`,
      "",
      `${sol(d.lamports)} SOL of creator fees bought ${tokens(d.bought, coin.decimals)}.`,
      d.burned > 0n ? `${tokens(d.burned, coin.decimals)} burned for good.` : "Nothing burned this time: the price was below the line, so the blocks stay locked.",
      "",
      `${coin.blocks} blocks so far${coin.frozenBps !== null && coin.frozenBps > 0n ? `, ${percent(coin.frozenBps)} of supply frozen` : ""}.`,
      url,
    ].join("\n");
  },
  blocks(coin: CoinFigures, milestone: number, url: string): string {
    return milestone === 1
      ? [`${coin.label} laid its first ice block.`, "", "Its vault bought the coin with creator fees. From here every purchase is sealed or fractured, and what seals is burned.", url].join("\n")
      : [`${coin.label} has laid ${milestone} ice blocks.`, "", `Every block is a purchase paid by creator fees.${coin.frozenBps !== null && coin.frozenBps > 0n ? ` ${percent(coin.frozenBps)} of supply is frozen so far.` : ""}`, url].join("\n");
  },
  frozen(coin: CoinFigures, milestoneBps: number, url: string): string {
    return [`${percent(BigInt(milestoneBps))} of the ${coin.label} supply is now frozen.`, "", `Burned by its own vault over ${coin.blocks} blocks, paid by creator fees. Every burn is on-chain:`, url].join("\n");
  },
  village(count: number, url: string): string {
    return [`The village now has ${count} igloos.`, "", "Each one buys its own coin with creator fees and burns what seals.", url].join("\n");
  },
};

/* ─────────────────────────── planning ─────────────────────────── */

interface Marker {
  startedAt: string;
  /** Blocks each campaign had built when posting was switched on. Earlier blocks are never posted about. */
  blocksAtStart: Record<string, number>;
}

interface CoinRow extends CoinFigures {
  campaignId: string;
  isMain: boolean;
}

async function loadCoins(ctx: EngineContext): Promise<CoinRow[]> {
  const campaigns = await ctx.db.campaign.findMany({ where: { state: { not: "DRAFT" } }, include: { token: true }, orderBy: { createdAt: "asc" }, take: 2_000 });
  if (campaigns.length === 0) return [];
  const ids = campaigns.map((c) => c.id);
  const [blocks, burns] = await Promise.all([
    ctx.db.distributionRound.groupBy({ by: ["campaignId"], where: { campaignId: { in: ids }, status: "COMPLETED", selectionAlgorithm: { in: BLOCK_ALGORITHMS } }, _count: true }),
    ctx.db.$queryRaw<Array<{ campaignId: string; total: string }>>(Prisma.sql`SELECT "campaignId", (-SUM("amount"))::text AS total FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN' AND "campaignId" IN (${Prisma.join(ids)}) GROUP BY "campaignId"`),
  ]);
  const blocksOf = new Map(blocks.map((b) => [b.campaignId, b._count]));
  const burnedOf = new Map(burns.map((b) => [b.campaignId, BigInt(b.total.split(".")[0]!)]));
  return campaigns.map((c) => {
    const burned = burnedOf.get(c.id) ?? 0n;
    const supply = BigInt(c.token.supply.toFixed(0));
    return {
      campaignId: c.id,
      mint: c.mint,
      label: coinLabel(c.token.symbol, c.token.name),
      decimals: c.token.decimals,
      isMain: Boolean(ctx.central?.mainMint) && c.mint === ctx.central?.mainMint,
      blocks: blocksOf.get(c.id) ?? 0,
      burned,
      frozenBps: supply > 0n ? (burned * 10_000n) / supply : null,
    };
  });
}

/** Queues one post. Returns false when a post with this key already exists. */
async function enqueue(ctx: EngineContext, key: string, name: string, campaignId: string | null, payload: Record<string, unknown>, status: "PENDING" | "COMPLETED" = "PENDING"): Promise<boolean> {
  const result = await ctx.db.workerJob.createMany({
    // The engine's clock, not the database's: periods and staleness are measured against ctx.now().
    data: [{ queue: X_QUEUE, jobId: key, name, campaignId, status, payload: payload as Prisma.InputJsonValue, createdAt: ctx.now(), ...(status === "COMPLETED" ? { finishedAt: ctx.now() } : {}) }],
    skipDuplicates: true,
  });
  return result.count === 1;
}

/**
 * Decides what is worth a post and writes it to the outbox. Safe to call as often as wanted:
 * every post has a key that can exist only once.
 *
 * The first call only takes stock. Whatever was built or reached before posting was switched
 * on is recorded as already handled, so the account never floods with history.
 */
export async function planXPosts(ctx: EngineContext, options: XPostOptions): Promise<{ queued: number; firstRun: boolean }> {
  const coins = await loadCoins(ctx);
  const now = ctx.now();
  const existing = await ctx.db.systemConfiguration.findUnique({ where: { key: MARKER_KEY } });

  if (!existing) {
    const marker: Marker = { startedAt: now.toISOString(), blocksAtStart: Object.fromEntries(coins.map((c) => [c.campaignId, c.blocks])) };
    for (const coin of coins) {
      for (const m of BLOCK_MILESTONES.filter((m) => coin.blocks >= m)) await enqueue(ctx, `blocks:${coin.mint}:${m}`, "seed", coin.campaignId, { skipped: "reached before posting was switched on" }, "COMPLETED");
      for (const m of FROZEN_MILESTONES_BPS.filter((m) => coin.frozenBps !== null && coin.frozenBps >= BigInt(m))) await enqueue(ctx, `frozen:${coin.mint}:${m}`, "seed", coin.campaignId, { skipped: "reached before posting was switched on" }, "COMPLETED");
    }
    for (const m of VILLAGE_MILESTONES.filter((m) => coins.length >= m)) await enqueue(ctx, `village:${m}`, "seed", null, { skipped: "reached before posting was switched on" }, "COMPLETED");
    await ctx.db.systemConfiguration.create({ data: { key: MARKER_KEY, value: marker as unknown as Prisma.InputJsonValue, updatedBy: "worker" } });
    return { queued: 0, firstRun: true };
  }

  const marker = existing.value as unknown as Marker;
  const inScope = coins.filter((c) => options.scope === "all" || c.isMain);
  let queued = 0;

  for (const coin of inScope) {
    const url = `${options.appUrl}/coin/${coin.mint}`;
    // Milestones: the highest one reached and not yet handled. Lower ones passed in the same step are closed without a post.
    const reachedBlocks = BLOCK_MILESTONES.filter((m) => coin.blocks >= m);
    for (const [i, m] of reachedBlocks.entries()) {
      const last = i === reachedBlocks.length - 1;
      if (await enqueue(ctx, `blocks:${coin.mint}:${m}`, last ? "blocks" : "seed", coin.campaignId, last ? { text: postText.blocks(coin, m, url) } : { skipped: "a higher milestone was reached at the same time" }, last ? "PENDING" : "COMPLETED")) queued += last ? 1 : 0;
    }
    const reachedFrozen = FROZEN_MILESTONES_BPS.filter((m) => coin.frozenBps !== null && coin.frozenBps >= BigInt(m));
    for (const [i, m] of reachedFrozen.entries()) {
      const last = i === reachedFrozen.length - 1;
      if (await enqueue(ctx, `frozen:${coin.mint}:${m}`, last ? "frozen" : "seed", coin.campaignId, last ? { text: postText.frozen(coin, m, url) } : { skipped: "a higher milestone was reached at the same time" }, last ? "PENDING" : "COMPLETED")) queued += last ? 1 : 0;
    }

    // Digest: the coin's new blocks since its last digest, at most once per `digestHours`.
    const lastDigest = await ctx.db.workerJob.findFirst({ where: { queue: X_QUEUE, name: "digest", campaignId: coin.campaignId }, orderBy: { createdAt: "desc" } });
    const since = lastDigest ? lastDigest.createdAt : new Date(marker.startedAt);
    if (now.getTime() - since.getTime() < options.digestHours * 3_600_000) continue;
    const fromBlock = lastDigest ? Number((lastDigest.payload as { toBlock?: number }).toBlock ?? 0) : (marker.blocksAtStart[coin.campaignId] ?? 0);
    if (coin.blocks <= fromBlock) continue;
    // Blocks are counted in the order they were completed; the new ones are those after the first `fromBlock`.
    const rounds = await ctx.db.distributionRound.findMany({
      where: { campaignId: coin.campaignId, status: "COMPLETED", selectionAlgorithm: { in: BLOCK_ALGORITHMS } },
      orderBy: [{ completedAt: "asc" }, { number: "asc" }],
      skip: fromBlock,
      select: { id: true, solSpentLamports: true, tokensPurchased: true },
    });
    if (rounds.length === 0) continue;
    const burnedRows = await ctx.db.$queryRaw<Array<{ total: string | null }>>(
      Prisma.sql`SELECT (-SUM("amount"))::text AS total FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN' AND "roundId" IN (${Prisma.join(rounds.map((r) => r.id))})`,
    );
    const figures = {
      blocks: rounds.length,
      lamports: rounds.reduce((sum, r) => sum + r.solSpentLamports, 0n),
      bought: rounds.reduce((sum, r) => sum + BigInt(r.tokensPurchased?.toFixed(0) ?? "0"), 0n),
      burned: BigInt((burnedRows[0]?.total ?? "0").split(".")[0]!),
      hours: Math.max(1, Math.round((now.getTime() - since.getTime()) / 3_600_000)),
    };
    const toBlock = fromBlock + rounds.length;
    if (await enqueue(ctx, `digest:${coin.mint}:${toBlock}`, "digest", coin.campaignId, { text: postText.digest(coin, figures, url), fromBlock, toBlock })) queued += 1;
  }

  const reachedVillage = VILLAGE_MILESTONES.filter((m) => coins.length >= m);
  for (const [i, m] of reachedVillage.entries()) {
    const last = i === reachedVillage.length - 1;
    if (await enqueue(ctx, `village:${m}`, last ? "village" : "seed", null, last ? { text: postText.village(m, `${options.appUrl}/explore`) } : { skipped: "a higher milestone was reached at the same time" }, last ? "PENDING" : "COMPLETED")) queued += last ? 1 : 0;
  }
  return { queued, firstRun: false };
}

/* ─────────────────────────── sending ─────────────────────────── */

export type SendOutcome = { sent: 0; reason: "NOTHING_PENDING" | "DAILY_LIMIT" } | { sent: 1; key: string; id: string } | { sent: 0; reason: "REFUSED" | "UNKNOWN" | "TOO_LONG"; key: string; detail: string };

/** A post's length as X counts it: every link counts as 23 characters. */
export const xLength = (text: string): number => [...text.replace(/https?:\/\/\S+/g, "x".repeat(23))].length;

/**
 * Sends at most one waiting post. Call it on a timer: one post per call keeps the account's
 * pace calm, and the daily limit is counted from what was actually posted.
 */
export async function sendNextXPost(ctx: EngineContext, client: XClient, options: Pick<XPostOptions, "maxPerDay">): Promise<SendOutcome> {
  const now = ctx.now();
  // Drop what has waited too long.
  await ctx.db.workerJob.updateMany({ where: { queue: X_QUEUE, status: { in: ["PENDING", "ACTIVE"] }, createdAt: { lt: new Date(now.getTime() - STALE_AFTER_MS) } }, data: { status: "DEAD", error: "not sent within 12 hours", finishedAt: now } });

  const postedToday = await ctx.db.workerJob.count({ where: { queue: X_QUEUE, status: "COMPLETED", name: { not: "seed" }, finishedAt: { gte: new Date(now.getTime() - 86_400_000) } } });
  if (postedToday >= options.maxPerDay) return { sent: 0, reason: "DAILY_LIMIT" };

  // A row left ACTIVE belongs to an attempt that never finished (the process stopped). It is tried again:
  // X refuses a second post with the same text, so this cannot post twice.
  const job = await ctx.db.workerJob.findFirst({ where: { queue: X_QUEUE, status: { in: ["PENDING", "ACTIVE"] } }, orderBy: { createdAt: "asc" } });
  if (!job) return { sent: 0, reason: "NOTHING_PENDING" };
  const text = (job.payload as { text?: string }).text ?? "";
  if (!text || xLength(text) > 280) {
    await ctx.db.workerJob.update({ where: { id: job.id }, data: { status: "DEAD", error: text ? `too long for one post (${xLength(text)} characters)` : "no text", finishedAt: now } });
    return { sent: 0, reason: "TOO_LONG", key: job.jobId, detail: `${xLength(text)} characters` };
  }

  await ctx.db.workerJob.update({ where: { id: job.id }, data: { status: "ACTIVE", attempts: { increment: 1 }, startedAt: now } });
  const result = await client.post(text);
  if (result.outcome === "POSTED") {
    await ctx.db.workerJob.update({ where: { id: job.id }, data: { status: "COMPLETED", finishedAt: ctx.now(), error: null, payload: { ...(job.payload as Record<string, unknown>), postId: result.id } as Prisma.InputJsonValue } });
    return { sent: 1, key: job.jobId, id: result.id };
  }
  const attempts = job.attempts + 1;
  const retry = (result.outcome === "UNKNOWN" || result.retry) && attempts < MAX_ATTEMPTS;
  const detail = result.outcome === "REFUSED" ? `X answered ${result.status}: ${result.detail}` : result.detail;
  await ctx.db.workerJob.update({ where: { id: job.id }, data: { status: retry ? "PENDING" : "DEAD", error: detail.slice(0, 1_000), ...(retry ? {} : { finishedAt: ctx.now() }) } });
  return { sent: 0, reason: result.outcome === "REFUSED" ? "REFUSED" : "UNKNOWN", key: job.jobId, detail };
}

/** The four keys, or the names of the ones that are missing. */
export function xCredentialsFrom(env: { X_API_KEY?: string; X_API_SECRET?: string; X_ACCESS_TOKEN?: string; X_ACCESS_TOKEN_SECRET?: string }): { credentials: XCredentials } | { missing: string[] } {
  const missing = (["X_API_KEY", "X_API_SECRET", "X_ACCESS_TOKEN", "X_ACCESS_TOKEN_SECRET"] as const).filter((key) => !env[key]);
  if (missing.length) return { missing: [...missing] };
  return { credentials: { apiKey: env.X_API_KEY!, apiSecret: env.X_API_SECRET!, accessToken: env.X_ACCESS_TOKEN!, accessTokenSecret: env.X_ACCESS_TOKEN_SECRET! } };
}
