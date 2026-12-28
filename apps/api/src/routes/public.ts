import { METRIC_DEFINITIONS } from "@holderflow/analytics";
import { describeQuoteMint, evaluateFeeRouting, solscanAccount, solscanTx, vaultStarter } from "@holderflow/blockchain";
import { decToBig, decodeCursor, encodeCursor, getHiddenMints, getSwitches, ledgerBalance, Prisma } from "@holderflow/database";
import { feePlanFor, walletEligibility, type CampaignAnalytics } from "@holderflow/engine";
import { isValidAddress } from "@holderflow/security";
import { CampaignStateSchema, CursorQuery, SolanaAddress } from "@holderflow/types";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ApiDeps } from "../deps";
import { cached, notFound, parse } from "../http";

const PUBLIC_STATES = { not: "DRAFT" as const };

/**
 * Mints the owner has taken out of the site's lists (the Village, the feeds, the leaderboards).
 * A hidden coin keeps its own page and its vault, and every total still counts it.
 */
const hiddenMints = (deps: ApiDeps): Promise<string[]> => cached(deps, "hidden-mints", 10, () => getHiddenMints(deps.ctx.db));
const notHidden = (hidden: string[]): Prisma.CampaignWhereInput => (hidden.length ? { mint: { notIn: hidden } } : {});
const notHiddenSql = (hidden: string[]): Prisma.Sql => (hidden.length ? Prisma.sql`AND c."mint" NOT IN (${Prisma.join(hidden)})` : Prisma.empty);

const TokensQuery = CursorQuery.extend({
  status: CampaignStateSchema.optional(),
  search: z.string().trim().min(1).max(64).optional(),
  sort: z.enum(["recent", "retention", "reach", "spend"]).default("recent"),
});

const LeaderboardQuery = z.object({ window: z.enum(["24h", "7d", "30d", "all"]).default("all"), limit: z.coerce.number().int().min(1).max(100).default(50) });
const NetworkQuery = z.object({ mint: SolanaAddress.optional(), limit: z.coerce.number().int().min(10).max(1_000).default(300), since: z.iso.datetime().optional() });
const ActivityQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), before: z.iso.datetime().optional() });
const MintParams = z.object({ mint: SolanaAddress });
const BurnsQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(12) });
const IglooBoardQuery = z.object({ by: z.enum(["frozen", "blocks", "spent"]).default("frozen"), limit: z.coerce.number().int().min(1).max(100).default(50) });

/** `part` as millionths of `whole`, rounded down. Null when the whole is zero. Integer maths only. */
function partsPerMillion(part: bigint, whole: bigint): string | null {
  return whole > 0n ? ((part * 1_000_000n) / whole).toString() : null;
}

/** Seconds without a sign of life from the worker after which the site says so. The worker reports every 15 seconds. */
const WORKER_SILENT_AFTER_MS = 120_000;
const IN_PURCHASE = new Set(["QUOTING", "PURCHASING"]);
const AFTER_PURCHASE = new Set(["PURCHASE_CONFIRMED", "SELECTING_RECIPIENTS", "DISTRIBUTING", "RECONCILING"]);
const DEFER_REASON: Record<string, string> = {
  BELOW_MINIMUM_BALANCE: "At the last check the vault held less than it needs for a block.",
  DAILY_LIMIT_REACHED: "The vault has reached its spending limit for the day.",
  NO_SUPPORTED_ROUTE: "At the last check there was no supported way to buy the coin.",
  PURCHASE_REJECTED: "The last purchase was refused before it was sent, and nothing was spent. It is tried again.",
  PRICE_IMPACT_TOO_HIGH: "At the last check the purchase would have moved the price more than the vault allows.",
};

/**
 * Where a vault is on the way to its next purchase, from what is already recorded: the campaign's
 * state, the vault's observed balance, the time of the last purchase and the worker's last sign of
 * life. Nothing here promises a purchase at a set time: a vault buys only when a check finds every
 * condition met.
 */
function purchaseStatus(
  deps: ApiDeps,
  c: { state: string; pauseRequested: boolean; nextEligibleAt: Date | null; lastEvaluatedAt: Date | null; lastDeferReason: string | null; lastRoundAt: Date | null },
  input: { balance: bigint | null; observedAt: Date | null; minRound: bigint | null; intervalSeconds: number | null; paired: boolean; workerAt: string | null; executionPaused: boolean },
) {
  const now = deps.ctx.now().getTime();
  const reserve = deps.ctx.limits.operationalReserveLamports;
  // A paired coin buys with its pair token, so its SOL balance says nothing about the next block.
  const required = input.paired || input.minRound === null ? null : input.minRound + reserve;
  const remaining = required === null || input.balance === null ? null : input.balance >= required ? 0n : required - input.balance;
  const cooldownEndsAt = c.nextEligibleAt && c.nextEligibleAt.getTime() > now ? c.nextEligibleAt : null;
  const workerAt = input.workerAt ? new Date(input.workerAt) : null;
  const workerSilent = !workerAt || now - workerAt.getTime() > WORKER_SILENT_AFTER_MS;
  let status: "GATHERING_FEES" | "COOLDOWN_ACTIVE" | "WAITING_FOR_NEXT_CHECK" | "READY_FOR_EVALUATION" | "PURCHASE_SUBMITTED" | "PURCHASE_CONFIRMED" | "BURN_CONFIRMED" | "TEMPORARILY_UNAVAILABLE" | "CLOSED";
  let reason: string;
  if (c.state === "CLOSED") [status, reason] = ["CLOSED", "This campaign is closed. Its vault no longer buys."];
  else if (c.state === "PAUSED" || c.pauseRequested) [status, reason] = ["TEMPORARILY_UNAVAILABLE", "This campaign is paused. Nothing is bought until it is resumed."];
  // A coin stops itself when a step of a block is refused or does not add up. It does not start again by itself.
  else if (c.state === "FAILED") [status, reason] = ["TEMPORARILY_UNAVAILABLE", "This vault stopped after its last block did not finish. Nothing is bought until the coin's creator pauses and resumes it. What is in the vault stays there."];
  else if (input.executionPaused) [status, reason] = ["TEMPORARILY_UNAVAILABLE", "Purchases are switched off for the whole site right now. Funds stay in the vault."];
  else if (workerSilent) [status, reason] = ["TEMPORARILY_UNAVAILABLE", workerAt ? "The service that checks the vaults has not reported for a while, so the times here may be out of date." : "The service that checks the vaults has not reported yet."];
  else if (IN_PURCHASE.has(c.state)) [status, reason] = ["PURCHASE_SUBMITTED", "A purchase is being made right now."];
  else if (AFTER_PURCHASE.has(c.state)) [status, reason] = ["PURCHASE_CONFIRMED", "The purchase has landed. The burn decision follows."];
  else if (c.lastRoundAt && now - c.lastRoundAt.getTime() < 120_000) [status, reason] = ["BURN_CONFIRMED", "A block was just built and its burn is confirmed."];
  else if (remaining !== null && remaining > 0n) [status, reason] = ["GATHERING_FEES", "The vault does not hold enough for a block yet. Creator fees are collected every few minutes."];
  else if (c.state === "AWAITING_FUNDS") [status, reason] = ["GATHERING_FEES", input.paired ? "The vault is waiting for creator fees in its pair token. They are collected every few minutes." : "The vault is waiting for its balance to be confirmed at the next fee collection."];
  else if (cooldownEndsAt) [status, reason] = ["COOLDOWN_ACTIVE", "The vault waits a set time after each purchase or check before it may buy again."];
  else if (c.lastDeferReason) [status, reason] = ["READY_FOR_EVALUATION", DEFER_REASON[c.lastDeferReason] ?? `The last check put the purchase off: ${c.lastDeferReason.toLowerCase().replace(/_/g, " ")}.`];
  else [status, reason] = ["WAITING_FOR_NEXT_CHECK", "Every condition is met. The vault is evaluated at the next check, and buys if the purchase passes its price rules."];
  return {
    status,
    /** One sentence on why no purchase has happened yet, or what is happening. */
    reason,
    /** The vault's observed SOL balance. For a paired coin this pays network fees only. */
    balanceLamports: input.balance === null ? null : input.balance.toString(),
    balanceObservedAt: input.observedAt,
    /** Round minimum plus the reserve kept for network fees. Null for a paired coin, which buys with its pair token. */
    requiredBalanceLamports: required === null ? null : required.toString(),
    remainingLamports: remaining === null ? null : remaining.toString(),
    minimumReached: remaining === null ? null : remaining === 0n,
    lastPurchaseAt: c.lastRoundAt,
    /** Set while the wait after the last purchase or check is still running. */
    cooldownEndsAt,
    cooldownSeconds: input.intervalSeconds,
    /** The last time this vault itself was evaluated for a purchase. */
    lastEvaluatedAt: c.lastEvaluatedAt,
    /** The last sign of life from the service that checks every vault, about twice a minute. No single next check time is known. */
    serviceSeenAt: workerAt,
    serviceSilent: workerSilent,
  };
}

interface FreezeMilestone {
  percent: number;
  title: string;
  description: string;
}
const DEFAULT_FREEZE_MILESTONES: FreezeMilestone[] = [
  { percent: 15, title: "Frost Bay", description: "A new part of the Village opens: a frozen lake and new decorations." },
  { percent: 20, title: "Rare Penguin Collection", description: "New cosmetic penguins for Residents." },
  { percent: 25, title: "A new mini game", description: "A new game in the Village, with achievements of its own." },
  { percent: 30, title: "Village Season", description: "A new season: new areas and contests." },
  { percent: 40, title: "The Ice Palace", description: "The Central Igloo grows into a larger palace of ice." },
  { percent: 50, title: "The Great Freeze", description: "The whole Village gets its largest change of scenery." },
];
/** The milestones from GREAT_FREEZE_MILESTONES (a JSON list of {percent, title, description}), or the defaults when it is unset or not usable. */
function greatFreezeMilestones(raw: string | undefined): FreezeMilestone[] {
  if (!raw) return DEFAULT_FREEZE_MILESTONES;
  try {
    const parsed = z.array(z.object({ percent: z.number().int().min(1).max(100), title: z.string().min(1).max(60), description: z.string().max(200).default("") })).min(1).max(20).parse(JSON.parse(raw));
    return [...parsed].sort((a, b) => a.percent - b.percent);
  } catch {
    return DEFAULT_FREEZE_MILESTONES;
  }
}

const WEEK_MS = 7 * 86_400_000;
/** Monday 00:00 UTC of the week `now` falls in. */
function weekStart(now: Date): Date {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day;
}

const DECISION_OF: Record<string, "SEAL" | "FRACTURE"> = { "igloo-seal-v1": "SEAL", "igloo-fracture-v1": "FRACTURE" };

const WINDOW_MS = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 } as const;

async function latestAnalytics(deps: ApiDeps, campaignIds: string[]): Promise<Map<string, CampaignAnalytics>> {
  if (campaignIds.length === 0) return new Map();
  const rows = await deps.ctx.db.analyticsSnapshot.findMany({ where: { campaignId: { in: campaignIds } }, orderBy: { computedAt: "desc" }, distinct: ["campaignId"] });
  return new Map(rows.map((r) => [r.campaignId, r.data as unknown as CampaignAnalytics]));
}

type CampaignWithToken = Prisma.CampaignGetPayload<{ include: { token: true; vault: true } }> & { settings?: { minRoundLamports: bigint } | null };

/** Tokens each campaign's vault has burned, as base-unit strings. Campaigns that burned nothing are absent. */
async function burnTotals(deps: ApiDeps, campaignIds: string[]): Promise<Map<string, string>> {
  if (campaignIds.length === 0) return new Map();
  const rows = await deps.ctx.db.$queryRaw<Array<{ campaignId: string; total: string }>>(
    Prisma.sql`SELECT "campaignId", (-SUM("amount"))::text AS total FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN' AND "campaignId" IN (${Prisma.join(campaignIds)}) GROUP BY "campaignId"`,
  );
  return new Map(rows.map((r) => [r.campaignId, r.total]));
}

const SUPPLY_CACHE_SECONDS = 30;

/**
 * Each mint's supply as it stands on Solana now, in base units, read from the mint account itself
 * and at most 30 seconds old. A mint that could not be read is absent: callers then fall back to
 * what the vault's own books say, and never to a guess.
 */
async function currentSupplies(deps: ApiDeps, mints: string[]): Promise<Map<string, string>> {
  const supplies = new Map<string, string>();
  const missing: string[] = [];
  await Promise.all(
    [...new Set(mints)].map(async (mint) => {
      const hit = await deps.cache.get(`supply:${mint}`).catch(() => null);
      if (hit && /^\d+$/.test(hit)) supplies.set(mint, hit);
      else missing.push(mint);
    }),
  );
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    const accounts = await deps.ctx.reader.getMultipleAccounts(chunk.map((m) => new PublicKey(m))).catch(() => null);
    if (!accounts) continue;
    await Promise.all(
      chunk.map(async (mint, index) => {
        const account = accounts[index];
        // A mint account of either token program: the supply is the u64 at byte 36.
        if (!account || !(account.owner.equals(TOKEN_PROGRAM_ID) || account.owner.equals(TOKEN_2022_PROGRAM_ID)) || account.data.length < 82) return;
        const supply = account.data.readBigUInt64LE(36).toString();
        supplies.set(mint, supply);
        await deps.cache.set(`supply:${mint}`, supply, SUPPLY_CACHE_SECONDS).catch(() => undefined);
      }),
    );
  }
  return supplies;
}

/**
 * How much of a coin's supply is gone, from the chain: the supply it had when it was registered
 * minus its supply now. That counts every burn of the coin, whoever made it. Null when the chain
 * could not be read, or when the supply has grown since registration (then nothing can be said).
 */
function supplyFigures(registered: bigint, vaultBurned: bigint, now: string | undefined) {
  if (now === undefined || BigInt(now) > registered) return { supplyNow: now ?? null, supplyBurned: null, burnedByOthers: null };
  const read = registered - BigInt(now);
  // The books can be a few seconds ahead of a cached reading. The vault's burns are confirmed on
  // chain, so the total is at least that much, and "others" is never below zero.
  const gone = read > vaultBurned ? read : vaultBurned;
  return { supplyNow: now, supplyBurned: gone.toString(), burnedByOthers: (gone - vaultBurned).toString() };
}

/** How a pair token is shown: its symbol and decimals. `decimals` is null when neither the checked list nor the chain could give them. */
interface PairInfo {
  mint: string;
  symbol: string;
  name: string;
  decimals: number | null;
}

/**
 * Display facts of pair tokens: from the checked pair list, and for a token the list does not
 * hold, the decimals from its own mint account (kept an hour) and a shortened address as its name.
 */
async function pairTokenInfo(deps: ApiDeps, mints: string[]): Promise<Map<string, PairInfo>> {
  const out = new Map<string, PairInfo>();
  const unique = [...new Set(mints)];
  if (unique.length === 0) return out;
  const catalogue = (await deps.ctx.pairCatalogue?.().catch(() => null)) ?? null;
  for (const mint of unique) {
    const listed = catalogue?.pairs.find((p) => p.mint === mint);
    if (listed && listed.decimals !== null) {
      out.set(mint, { mint, symbol: listed.symbol, name: listed.name, decimals: listed.decimals });
      continue;
    }
    const decimals = await cached(deps, `pairinfo:${mint}`, 3600, async () => {
      const facts = describeQuoteMint(mint, await deps.ctx.reader.getAccount(new PublicKey(mint)));
      if (!facts) throw new Error("not a token mint");
      return facts.decimals;
    }).catch(() => null);
    const short = `${mint.slice(0, 4)}…${mint.slice(-4)}`;
    out.set(mint, { mint, symbol: listed?.symbol ?? short, name: listed?.name ?? short, decimals });
  }
  return out;
}

/**
 * What a vault has received, spent on its own coin, exchanged for SOL and still holds, per pair
 * token, in that token's base units. From the pair-token books, which are checked against the chain.
 */
async function pairBooks(deps: ApiDeps, campaignId: string): Promise<Array<{ mint: string; received: string; spentOnCoin: string; exchangedForSol: string; held: string }>> {
  const rows = await deps.ctx.db.$queryRaw<Array<{ mint: string; type: string; total: string }>>(
    Prisma.sql`SELECT "mint", "type", SUM("amount")::text AS total FROM "QuoteLedgerEntry" WHERE "campaignId" = ${campaignId} GROUP BY "mint", "type" ORDER BY "mint" ASC`,
  );
  const mints = [...new Set(rows.map((r) => r.mint))];
  return mints.map((mint) => {
    const of = (type: string) => BigInt(rows.find((r) => r.mint === mint && r.type === type)?.total.split(".")[0] ?? "0");
    const held = rows.filter((r) => r.mint === mint).reduce((sum, r) => sum + BigInt(r.total.split(".")[0]!), 0n);
    return { mint, received: of("DEPOSIT").toString(), spentOnCoin: (-of("SWAP_OUT")).toString(), exchangedForSol: (-of("CONVERT_OUT")).toString(), held: held.toString() };
  });
}

/** The round types in which a vault bought and then decided what to burn. One such round is one block. */
const BLOCK_ALGORITHMS = ["igloo-seal-v1", "igloo-fracture-v1"];

/** Blocks each campaign's vault has built: purchases made in buy-lock-burn mode. Older distribution rounds are not blocks. */
async function blockCounts(deps: ApiDeps, campaignIds: string[]): Promise<Map<string, number>> {
  if (campaignIds.length === 0) return new Map();
  const rows = await deps.ctx.db.distributionRound.groupBy({ by: ["campaignId"], where: { campaignId: { in: campaignIds }, selectionAlgorithm: { in: BLOCK_ALGORITHMS } }, _count: true });
  return new Map(rows.map((r) => [r.campaignId, r._count]));
}

function summarize(deps: ApiDeps, c: CampaignWithToken, a: CampaignAnalytics | undefined, burned?: Map<string, string>, blocks?: Map<string, number>, supplies?: Map<string, string>) {
  const registered = BigInt(c.token.supply.toFixed(0));
  const supply = supplyFigures(registered, BigInt(burned?.get(c.id) ?? "0"), supplies?.get(c.mint));
  return {
    /** Purchases this vault made in buy-lock-burn mode. `roundCount` also counts failed rounds and rounds from other modes. */
    blocksBuilt: blocks?.get(c.id) ?? 0,
    /** True for the platform's main token, whose vault is the central vault. */
    isMain: Boolean(deps.ctx.central?.mainMint) && (deps.ctx.central?.shareBps ?? 0) > 0 && c.mint === deps.ctx.central?.mainMint,
    /** Base units of this token the vault has burned. From the ledger, which is checked against the chain. */
    tokensBurned: burned?.get(c.id) ?? "0",
    /**
     * From Solana, at most 30 seconds old: the token's supply now; how much of the registered supply
     * is gone (every burn, whoever made it); and the part of that which this vault did not burn.
     * All null when the chain could not be read: `tokensBurned` is then the only burn figure.
     */
    supplyNow: supply.supplyNow,
    supplyBurned: supply.supplyBurned,
    burnedByOthers: supply.burnedByOthers,
    /** `supplyBurned` (or, when it is unknown, `tokensBurned`) as millionths of the registered supply. */
    frozenPpm: partsPerMillion(BigInt(supply.supplyBurned ?? burned?.get(c.id) ?? "0"), registered),
    /** The token's supply as read from chain when the coin was registered, in base units; and its decimals. */
    tokenSupply: c.token.supply.toFixed(0),
    tokenDecimals: c.token.decimals,
    /** SOL in the vault (finalized, last observed) and the least it must hold before it buys. */
    stockpileLamports: (c.vault?.confirmedBalanceLamports ?? 0n).toString(),
    minRoundLamports: c.settings ? c.settings.minRoundLamports.toString() : null,
    /**
     * What a SOL-paired vault has to hold before it buys: the round minimum plus the reserve it
     * always keeps for network fees. Progress towards the next block is `stockpileLamports` against this.
     */
    requiredBalanceLamports: c.settings ? (c.settings.minRoundLamports + deps.ctx.limits.operationalReserveLamports).toString() : null,
    campaignId: c.id,
    mint: c.mint,
    name: c.token.name,
    symbol: c.token.symbol,
    logoUri: c.token.logoUri,
    venue: c.token.venue,
    state: c.state,
    registeredAt: c.createdAt,
    vaultAddress: c.vault?.address ?? null,
    roundCount: c.roundCount,
    lastRoundAt: c.lastRoundAt,
    walletsReached: a?.walletsReached ?? 0,
    retainedRecipients: a?.retainedRecipients ?? null,
    observedRecipients: a?.observedRecipients ?? null,
    retentionBps: a?.retentionBps ?? null,
    solReceivedLamports: a?.solReceivedLamports.total ?? "0",
    solSpentLamports: a?.solSpentLamports.total ?? "0",
    distributionValueUsdMicros: a?.distributionValueUsdMicros ?? null,
    analyticsComputedAt: a?.computedAt ?? null,
    // Market data is not indexed by HOLDERFLOW; clients show these as unavailable rather than guessing.
    marketCapUsd: null,
    volume24hUsd: null,
    liquidityUsd: null,
    links: { solscan: solscanAccount(c.mint, deps.env.NEXT_PUBLIC_SOLANA_NETWORK) },
  };
}

/**
 * What a buy-lock-burn round decided and did, read from the round's stored snapshot. `burned`
 * is only set when a confirmed burn transaction exists; `planned` is what the round set out to burn.
 */
function burnDecision(snapshot: unknown, signature: string | null, network: string) {
  const s = snapshot as {
    mode?: string;
    decision?: "SEAL" | "FRACTURE";
    line?: { round: number; lamports: string; tokens: string } | null;
    price?: { lamports: string; tokens: string };
    lockedBefore?: string;
    burnAmount?: string;
    pair?: { quoteMint: string };
    pairLine?: { round: number; quote: string; tokens: string } | null;
    pairPrice?: { quote: string; tokens: string };
  } | null;
  if (!s || s.mode !== "BURN" || !s.decision) return null;
  const planned = s.burnAmount ?? "0";
  return {
    decision: s.decision,
    // A round of a paired coin has no SOL price: its line and price are in `pairLine` and `pairPrice`, in the pair token.
    line: s.pair ? null : (s.line ?? null),
    price: s.pair ? null : (s.price ?? null),
    pairLine: s.pair ? (s.pairLine ?? null) : null,
    pairPrice: s.pair ? (s.pairPrice ?? null) : null,
    lockedBefore: s.lockedBefore ?? null,
    planned,
    burned: signature ? planned : "0",
    lockedAfter: s.lockedBefore !== undefined ? (BigInt(s.lockedBefore) - (signature ? BigInt(planned) : 0n)).toString() : null,
    signature,
    solscan: signature ? solscanTx(signature, network) : null,
  };
}

export function registerPublicRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const { db } = deps.ctx;
  const network = deps.env.NEXT_PUBLIC_SOLANA_NETWORK;

  app.get("/v1/health", async (_request, reply) => {
    const started = Date.now();
    const [database, redis, rpc, switches, heartbeats] = await Promise.all([
      db.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
      deps.health.redis().catch(() => false),
      deps.ctx.reader.getBlockHeight().then((height) => ({ ok: true, blockHeight: height })).catch(() => ({ ok: false, blockHeight: null })),
      getSwitches(db).catch(() => null),
      deps.health.heartbeats().catch(() => ({})),
    ]);
    const blocks = await deps.ctx.executionBlocks().catch(() => ["UNKNOWN"]);
    const ok = database && redis && rpc.ok;
    return reply.code(ok ? 200 : 503).send({
      status: ok ? "ok" : "degraded",
      network,
      checks: { database, redis, rpc: rpc.ok },
      rpcBlockHeight: rpc.blockHeight,
      execution: { enabled: blocks.length === 0, blockedBy: blocks },
      registrationsOpen: switches ? !switches.registrationsDisabled : null,
      heartbeats,
      inactiveIntegrations: deps.inactive,
      demoMode: deps.env.DEMO_MODE,
      recipientMode: deps.env.RECIPIENT_MODE,
      creatorRefunds: deps.env.CREATOR_REFUNDS_ENABLED,
      mainTokenMint: deps.ctx.central?.mainMint ?? null,
      centralShareBps: deps.ctx.central?.shareBps ?? 0,
      responseMs: Date.now() - started,
      at: deps.ctx.now().toISOString(),
    });
  });

  app.get("/v1/stats", async () =>
    cached(deps, "stats", 15, async () => {
      const dayAgo = new Date(deps.ctx.now().getTime() - 86_400_000);
      const [reached, tokens, active, received, spent, rounds, campaigns, burns, creatorFees, blocksBuilt, dayBlocks, dayBurns, dayBuyback, dayFees] = await Promise.all([
        db.distributionRecipient.findMany({ where: { status: "CONFIRMED" }, distinct: ["wallet"], select: { wallet: true } }).then((r) => r.length),
        db.campaign.count({ where: { state: PUBLIC_STATES } }),
        db.campaign.count({ where: { state: { in: ["AWAITING_FUNDS", "READY", "QUOTING", "PURCHASING", "PURCHASE_CONFIRMED", "SELECTING_RECIPIENTS", "DISTRIBUTING", "RECONCILING", "COMPLETED"] } } }),
        db.feeDeposit.aggregate({ _sum: { amountLamports: true } }),
        db.ledgerEntry.aggregate({ where: { asset: "SOL", type: { in: ["SWAP_SOL_OUT", "NETWORK_FEE", "ACCOUNT_RENT", "PROTOCOL_FEE"] } }, _sum: { amount: true } }),
        db.distributionRound.count({ where: { status: "COMPLETED" } }),
        db.campaign.findMany({ where: { state: PUBLIC_STATES }, select: { id: true } }),
        db.$queryRaw<Array<{ burns: number; campaigns: number }>>(Prisma.sql`SELECT COUNT(*)::int AS burns, COUNT(DISTINCT "campaignId")::int AS campaigns FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN'`),
        db.feeDeposit.aggregate({ where: { source: "VERIFIED_CREATOR_FEE" }, _sum: { amountLamports: true } }),
        db.distributionRound.count({ where: { selectionAlgorithm: { in: BLOCK_ALGORITHMS } } }),
        db.distributionRound.count({ where: { selectionAlgorithm: { in: BLOCK_ALGORITHMS }, completedAt: { gte: dayAgo } } }),
        db.$queryRaw<Array<{ burns: number }>>(Prisma.sql`SELECT COUNT(*)::int AS burns FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN' AND "createdAt" >= ${dayAgo}`),
        db.ledgerEntry.aggregate({ where: { asset: "SOL", type: "SWAP_SOL_OUT", createdAt: { gte: dayAgo } }, _sum: { amount: true } }),
        db.feeDeposit.aggregate({ where: { source: "VERIFIED_CREATOR_FEE", processedAt: { gte: dayAgo } }, _sum: { amountLamports: true } }),
      ]);
      const analytics = [...(await latestAnalytics(deps, campaigns.map((c) => c.id))).values()];
      const usdKnown = analytics.length > 0 && analytics.every((a) => a.distributionValueUsdMicros !== null || a.walletsReached === 0);
      return {
        uniqueWalletsReached: reached,
        registeredTokens: tokens,
        activeCampaigns: active,
        totalSolReceivedLamports: (received._sum.amountLamports ?? 0n).toString(),
        /** The part of the above that arrived as Pump.fun creator fees, as classified from the transactions themselves. */
        creatorFeesLamports: (creatorFees._sum.amountLamports ?? 0n).toString(),
        totalSolSpentLamports: (-(decToBig(spent._sum.amount) ?? 0n)).toString(),
        completedRounds: rounds,
        /** Purchases made in buy-lock-burn mode, across all coins. */
        blocksBuilt,
        // Counts only: amounts of different tokens cannot be added together.
        confirmedBurns: burns[0]?.burns ?? 0,
        campaignsThatBurned: burns[0]?.campaigns ?? 0,
        /** The same counts and sums for the 24 hours before `asOf`, by the time each was recorded here. */
        last24h: {
          blocksBuilt: dayBlocks,
          confirmedBurns: dayBurns[0]?.burns ?? 0,
          buybackLamports: (-(decToBig(dayBuyback._sum.amount) ?? 0n)).toString(),
          creatorFeesLamports: (dayFees._sum.amountLamports ?? 0n).toString(),
        },
        retainedRecipients: analytics.reduce((n, a) => n + a.retainedRecipients, 0),
        observedRecipients: analytics.reduce((n, a) => n + a.observedRecipients, 0),
        // Summed only when every campaign has timestamped price observations; otherwise unknown.
        distributionValueUsdMicros: usdKnown ? analytics.reduce((n, a) => n + BigInt(a.distributionValueUsdMicros ?? "0"), 0n).toString() : null,
        definitions: METRIC_DEFINITIONS,
        asOf: deps.ctx.now().toISOString(),
      };
    }),
  );

  app.get("/v1/tokens", async (request) => {
    const query = parse(TokensQuery, request.query);
    const cursor = decodeCursor(query.cursor);
    const conditions: Prisma.CampaignWhereInput[] = [{ state: query.status ?? PUBLIC_STATES }, notHidden(await hiddenMints(deps))];
    if (query.search) {
      conditions.push({ OR: [{ mint: query.search }, { token: { name: { contains: query.search, mode: "insensitive" } } }, { token: { symbol: { contains: query.search, mode: "insensitive" } } }] });
    }
    if (cursor) conditions.push({ OR: [{ createdAt: { lt: cursor.at } }, { createdAt: cursor.at, id: { lt: cursor.id } }] });
    const where: Prisma.CampaignWhereInput = { AND: conditions };
    const rows = await db.campaign.findMany({ where, include: { token: true, vault: true, settings: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: query.limit + 1 });
    const page = rows.slice(0, query.limit);
    const ids = page.map((c) => c.id);
    const [analytics, burned, blocks, supplies] = await Promise.all([latestAnalytics(deps, ids), burnTotals(deps, ids), blockCounts(deps, ids), currentSupplies(deps, page.map((c) => c.mint))]);
    const items = page.map((c) => summarize(deps, c, analytics.get(c.id), burned, blocks, supplies));
    if (query.sort !== "recent") {
      const key = { retention: (i: (typeof items)[number]) => Number(i.retentionBps ?? -1), reach: (i: (typeof items)[number]) => i.walletsReached, spend: (i: (typeof items)[number]) => Number(BigInt(i.solSpentLamports) / 1_000n) }[query.sort];
      items.sort((a, b) => key(b) - key(a));
    }
    const last = page[page.length - 1];
    return { items, nextCursor: rows.length > query.limit && last ? encodeCursor(last.createdAt, last.id) : null };
  });

  app.get("/v1/tokens/:mint", async (request) => {
    const { mint } = parse(MintParams, request.params);
    const campaign = await db.campaign.findUnique({ where: { mint }, include: { token: true, vault: true, settings: true } });
    if (!campaign || campaign.state === "DRAFT") throw notFound("Campaign");
    const listed = !(await hiddenMints(deps)).includes(mint);
    const [heartbeats, executionBlocks] = await Promise.all([
      cached(deps, "heartbeats", 10, () => deps.health.heartbeats().catch(() => ({}) as Record<string, string | null>)),
      cached(deps, "execution-blocks", 10, () => deps.ctx.executionBlocks().catch(() => ["UNKNOWN"])),
    ]);
    const creatorRefunds = deps.env.CREATOR_REFUNDS_ENABLED;
    // Asked of the signing service itself, so the page only says "refuses" when it does.
    const signerRefusesRefunds = await cached(deps, "signer:refuses-refunds", 60, async () => (await deps.ctx.signer.refusesRefunds?.()) === true).catch(() => false);
    const burnMode = deps.env.RECIPIENT_MODE === "burn";
    const signerRefusesTransfers = burnMode ? await cached(deps, "signer:refuses-transfers", 60, async () => (await deps.ctx.signer.refusesTransfers?.()) === true).catch(() => false) : false;
    const analytics = (await latestAnalytics(deps, [campaign.id])).get(campaign.id);
    const [book, pump, burned, plan, shared, blocks, supplies, pairRows, exchanged] = await Promise.all([
      ledgerBalance(db, campaign.id),
      cached(deps, `pump:${mint}`, 30, () => deps.ctx.readPumpState(mint)).catch(() => null),
      burnTotals(deps, [campaign.id]),
      feePlanFor(deps.ctx, campaign),
      // SOL this vault received in transactions that paid another campaign's vault too: fee payouts it shares with other coins.
      db.$queryRaw<Array<{ total: string | null; coins: number }>>(
        Prisma.sql`SELECT
          (SELECT SUM(a."amountLamports") FROM "FeeDeposit" a WHERE a."campaignId" = ${campaign.id} AND EXISTS (SELECT 1 FROM "FeeDeposit" b WHERE b."signature" = a."signature" AND b."campaignId" <> a."campaignId"))::text AS total,
          (SELECT COUNT(DISTINCT b."campaignId") FROM "FeeDeposit" a JOIN "FeeDeposit" b ON b."signature" = a."signature" AND b."campaignId" <> a."campaignId" WHERE a."campaignId" = ${campaign.id})::int AS coins`,
      ),
      blockCounts(deps, [campaign.id]),
      currentSupplies(deps, [mint]),
      pairBooks(deps, campaign.id),
      // SOL this vault got by exchanging pair tokens. It is in the vault's SOL books but is not a fee deposit.
      db.$queryRaw<Array<{ total: string | null; count: number }>>(Prisma.sql`SELECT SUM("amount")::text AS total, COUNT(*)::int AS count FROM "LedgerEntry" WHERE "campaignId" = ${campaign.id} AND "asset"::text = 'SOL' AND "type"::text = 'DEPOSIT' AND "idempotencyKey" LIKE 'convert:%:sol'`),
    ]);
    const routing = pump && campaign.vault ? evaluateFeeRouting(pump, campaign.vault.address) : null;
    // The token this coin trades against on Pump.fun, when that is not SOL. Read from the coin's own curve; null when it could not be read.
    const ownPair = pump && pump.venue !== "NOT_PUMP" && !pump.quoteIsSol && pump.quoteMint ? pump.quoteMint : null;
    const pairInfo = await pairTokenInfo(deps, [...(ownPair ? [ownPair] : []), ...pairRows.map((r) => r.mint)]);
    return {
      ...summarize(deps, campaign, analytics, burned, blocks, supplies),
      /**
       * The split the "lock fees" button sets for this coin. What is actually set on-chain is in
       * `feeRouting.shareholders`; the two can differ for a coin that was locked another way.
       */
      /** For the central vault: what arrived from other coins' fee payouts, and from how many coins. */
      sharedPayouts: { lamports: shared[0]?.total ?? "0", coins: shared[0]?.coins ?? 0 },
      /** False when the owner has taken this coin out of the site's lists. Nothing else about it changes. */
      listed,
      /** The pair token this coin trades against, or null for a SOL-paired coin (and when the curve could not be read). */
      pair: ownPair ? pairInfo.get(ownPair)! : null,
      /**
       * Pair tokens that have passed through this vault, in each token's own base units. A paired
       * coin's vault buys its coin with its own pair token; any other pair token (the central
       * vault's share of paired coins' fees) is exchanged for SOL. Amounts in different tokens are never added together.
       */
      pairTokens: pairRows.map((r) => ({ ...pairInfo.get(r.mint)!, isOwnPair: r.mint === ownPair, received: r.received, spentOnCoin: r.spentOnCoin, exchangedForSol: r.exchangedForSol, held: r.held })),
      /** What the lock sends to the vault from the creator's wallet when the vault holds less than `below`: more for a paired coin, whose vault earns no SOL. */
      vaultStarter: { lamports: vaultStarter(Boolean(ownPair)).lamports.toString(), below: vaultStarter(Boolean(ownPair)).below.toString() },
      /** SOL received by exchanging pair tokens, and in how many exchanges. Not part of `solReceivedLamports` or of any fee figure. */
      exchangedSol: { lamports: exchanged[0]?.total?.split(".")[0] ?? "0", exchanges: exchanged[0]?.count ?? 0 },
      feePlan: { isMain: plan.isMain, ownShareBps: plan.ownShareBps, centralShareBps: plan.centralShareBps, centralVault: plan.central?.address ?? null, centralMint: plan.central?.mint ?? null, notReady: plan.notReady },
      decimals: campaign.token.decimals,
      tokenProgram: campaign.token.tokenProgram,
      warnings: campaign.token.warnings,
      creatorWallet: campaign.creatorWallet,
      creatorEvidence: campaign.creatorEvidence,
      pauseRequested: campaign.pauseRequested,
      lastDeferReason: campaign.lastDeferReason,
      lastEvaluatedAt: campaign.lastEvaluatedAt,
      nextEligibleAt: campaign.nextEligibleAt,
      /** Where the vault is on the way to its next purchase, and why none has happened yet. */
      purchaseStatus: purchaseStatus(deps, campaign, {
        balance: campaign.vault?.confirmedBalanceLamports ?? null,
        observedAt: campaign.vault?.balanceObservedAt ?? null,
        minRound: campaign.settings?.minRoundLamports ?? null,
        intervalSeconds: campaign.settings?.intervalSeconds ?? null,
        paired: ownPair !== null,
        workerAt: heartbeats.worker ?? null,
        executionPaused: executionBlocks.length > 0,
      }),
      vault: campaign.vault && {
        address: campaign.vault.address,
        custody: campaign.vault.custody,
        custodyExplanation: burnMode
          ? `Custodial: this vault is an ordinary Solana account whose key is held by the platform's isolated signing service. Here the vault is only ever asked to do three things: collect this coin's Pump.fun creator fees, buy this token, and burn it. ${
              signerRefusesTransfers && signerRefusesRefunds
                ? "The signing service itself refuses to send the vault's tokens to any wallet and refuses any payout to the creator, so tokens the vault holds can leave it only by being burned."
                : signerRefusesTransfers
                  ? "The signing service itself refuses to send the vault's tokens to any wallet."
                  : "The signing service on this deployment has not been switched to burn-only, so it would still sign a transfer to a round's recipients if the application asked; the application never does in this mode."
            } "Locked" means held by this vault under those rules. It is enforced by the platform's software and its operator, not by an on-chain program.`
          : creatorRefunds
          ? "Custodial: this vault is an ordinary Solana account whose key is held by the platform's isolated signing service. The service only signs purchases of this token, transfers of it to the recipients of a round, collection of this coin's Pump.fun creator fees into the vault, and — once the campaign is closed — the return of what is left to the creator, within spending limits. That restriction is enforced by the platform's software, not by an on-chain program."
          : signerRefusesRefunds
            ? "Custodial: this vault is an ordinary Solana account whose key is held by the platform's isolated signing service. The service only signs purchases of this token, transfers of it to the recipients of a round, and collection of this coin's Pump.fun creator fees into the vault. It refuses any payout to the creator, and the campaign cannot be closed: what enters the vault stays in the coin. That is enforced by the platform's software and its operator, not by an on-chain program."
            : "Custodial: this vault is an ordinary Solana account whose key is held by the platform's isolated signing service. The campaign cannot be closed and the application never asks for a payout to the creator, but the signing service on this deployment has not yet been updated to refuse one itself. Enforced by the platform's software and its operator, not by an on-chain program.",
        /** Whether anything can be paid from this vault back to its creator. */
        fundsPolicy: { creatorRefunds, signerRefusesRefunds, signerRefusesTransfers },
        confirmedBalanceLamports: campaign.vault.confirmedBalanceLamports,
        balanceObservedAt: campaign.vault.balanceObservedAt,
        bookBalanceLamports: book.sol,
        bookTokenBalance: book.token,
        /** The account in which the vault holds this token. Anyone can read its balance from Solana. */
        tokenAccount: getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(campaign.vault.address), true, new PublicKey(campaign.token.tokenProgram)).toBase58(),
        solscan: solscanAccount(campaign.vault.address, network),
      },
      /** Pump.fun's fee-sharing account for this coin, when it has one: where the split and the lock can be read on-chain. */
      feeSharing: pump?.feeSharing ? { address: pump.feeSharing.address, adminRevoked: pump.feeSharing.adminRevoked, solscan: solscanAccount(pump.feeSharing.address, network) } : null,
      feeRouting: routing && { ...routing, targetShareBps: campaign.settings?.feeAllocationBps ?? null, shareholders: pump?.feeSharing?.shareholders ?? [] },
      bondingCurve: pump && { migrated: pump.migrated, venue: pump.venue, virtualTokenReserves: pump.virtualTokenReserves, virtualQuoteReserves: pump.virtualQuoteReserves },
      settings: campaign.settings,
      analytics: analytics ?? null,
      definitions: METRIC_DEFINITIONS,
    };
  });

  app.get("/v1/tokens/:mint/analytics", async (request) => {
    const { mint } = parse(MintParams, request.params);
    const campaign = await db.campaign.findUnique({ where: { mint } });
    if (!campaign || campaign.state === "DRAFT") throw notFound("Campaign");
    const [history, rounds, deposits] = await Promise.all([
      db.analyticsSnapshot.findMany({ where: { campaignId: campaign.id }, orderBy: { computedAt: "desc" }, take: 500 }),
      db.distributionRound.findMany({ where: { campaignId: campaign.id, status: "COMPLETED" }, orderBy: { number: "asc" }, select: { number: true, completedAt: true, solSpentLamports: true, feesLamports: true, rentLamports: true, confirmedRecipients: true, tokensDistributed: true } }),
      db.feeDeposit.findMany({ where: { campaignId: campaign.id }, orderBy: { processedAt: "asc" }, take: 2_000, select: { processedAt: true, blockTime: true, amountLamports: true, source: true } }),
    ]);
    let cumulative = 0;
    const snapshots = history.reverse().map((h) => h.data as unknown as CampaignAnalytics);
    return {
      latest: snapshots[snapshots.length - 1] ?? null,
      series: {
        recipientGrowth: rounds.map((r) => ({ at: r.completedAt, round: r.number, recipients: r.confirmedRecipients, cumulative: (cumulative += r.confirmedRecipients) })),
        retention: snapshots.map((s) => ({ at: s.computedAt, retentionBps: s.retentionBps, observed: s.observedRecipients, retained: s.retainedRecipients })),
        expenditure: rounds.map((r) => ({ at: r.completedAt, round: r.number, purchaseLamports: r.solSpentLamports, feesLamports: r.feesLamports, rentLamports: r.rentLamports })),
        inflow: deposits.map((d) => ({ at: d.blockTime ?? d.processedAt, lamports: d.amountLamports, source: d.source })),
        distribution: rounds.map((r) => ({ at: r.completedAt, round: r.number, tokens: r.tokensDistributed })),
      },
      // Price and trading-volume series require a market-data source that this deployment does not index.
      unavailable: ["tokenPrice", "tradingVolume"],
      definitions: METRIC_DEFINITIONS,
      asOf: deps.ctx.now().toISOString(),
    };
  });

  const ROUND_INCLUDE = {
    swap: { select: { adapter: true, signature: true, priceImpactBps: true, status: true } },
    transactions: { where: { kind: "DISTRIBUTION_BATCH", status: "CONFIRMED" }, select: { signature: true } },
  } satisfies Prisma.DistributionRoundInclude;
  type RoundRow = Prisma.DistributionRoundGetPayload<{ include: typeof ROUND_INCLUDE }>;

  /** Rounds as the public pages show them: the list of a coin's blocks, and one block's receipt. */
  const presentRounds = async (page: RoundRow[]) => {
  const burnRows = page.length
    ? await db.$queryRaw<Array<{ roundId: string; signature: string }>>(Prisma.sql`SELECT "roundId", "signature" FROM "BlockchainTransaction" WHERE "kind"::text = 'BURN' AND "status"::text = 'CONFIRMED' AND "roundId" IN (${Prisma.join(page.map((r) => r.id))})`)
    : [];
  const burnOf = new Map(burnRows.map((b) => [b.roundId, b.signature]));
  // Rounds of a paired coin spent the pair token, not SOL: what each spent is in the pair-token books.
  const pairOf = new Map(page.flatMap((r) => { const pair = (r.eligibleSnapshot as { pair?: { quoteMint: string; spend: string } } | null)?.pair; return pair ? [[r.id, pair] as const] : []; }));
  const pairInfo = await pairTokenInfo(deps, [...pairOf.values()].map((p) => p.quoteMint));
  const pairSpent = pairOf.size
    ? new Map((await db.$queryRaw<Array<{ roundId: string; total: string }>>(Prisma.sql`SELECT "roundId", (-SUM("amount"))::text AS total FROM "QuoteLedgerEntry" WHERE "type" = 'SWAP_OUT' AND "roundId" IN (${Prisma.join([...pairOf.keys()])}) GROUP BY "roundId"`)).map((row) => [row.roundId, row.total.split(".")[0]!]))
    : new Map<string, string>();
    return page.map((r) => ({
      /** Set on a round of a paired coin: the pair token, and how much of it the purchase spent (null until the purchase has landed). */
      pair: pairOf.has(r.id) ? { ...pairInfo.get(pairOf.get(r.id)!.quoteMint)!, spent: pairSpent.get(r.id) ?? null } : null,
      burn: burnDecision(r.eligibleSnapshot, burnOf.get(r.id) ?? null, network),
      id: r.id,
      number: r.number,
      status: r.status,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      solSpentLamports: r.solSpentLamports,
      feesLamports: r.feesLamports,
      rentLamports: r.rentLamports,
      tokensPurchased: r.tokensPurchased,
      tokensDistributed: r.tokensDistributed,
      eligibleCount: r.eligibleCount,
      recipients: r.confirmedRecipients,
      amountPerRecipient: r.amountPerRecipient,
      selection: r.selectionSeed ? { algorithm: r.selectionAlgorithm, seed: r.selectionSeed, eligibleSetHash: r.eligibleSetHash } : null,
      note: r.error ?? r.deferReason,
      purchase: r.swap && { adapter: r.swap.adapter, status: r.swap.status, priceImpactBps: r.swap.priceImpactBps, signature: r.swap.signature, solscan: r.swap.signature ? solscanTx(r.swap.signature, network) : null },
      distributionTransactions: r.transactions.map((t) => ({ signature: t.signature, solscan: solscanTx(t.signature, network) })),
    }));
  };

  app.get("/v1/tokens/:mint/rounds", async (request) => {
    const { mint } = parse(MintParams, request.params);
    const query = parse(CursorQuery, request.query);
    const campaign = await db.campaign.findUnique({ where: { mint }, select: { id: true } });
    if (!campaign) throw notFound("Campaign");
    const cursor = decodeCursor(query.cursor);
    const rows = await db.distributionRound.findMany({
      where: { campaignId: campaign.id, ...(cursor ? { OR: [{ startedAt: { lt: cursor.at } }, { startedAt: cursor.at, id: { lt: cursor.id } }] } : {}) },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
      include: ROUND_INCLUDE,
    });
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: await presentRounds(page),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last.startedAt, last.id) : null,
    };
  });

  /** One block of one coin: the purchase and what became of it. A shared receipt is drawn from this. */
  app.get("/v1/tokens/:mint/blocks/:number", async (request) => {
    const { mint, number } = parse(MintParams.extend({ number: z.coerce.number().int().min(1).max(100_000_000) }), request.params);
    const campaign = await db.campaign.findUnique({ where: { mint }, include: { token: true } });
    if (!campaign || campaign.state === "DRAFT") throw notFound("Campaign");
    const round = await db.distributionRound.findFirst({ where: { campaignId: campaign.id, number }, include: ROUND_INCLUDE });
    if (!round) throw notFound("Block");
    const isBlock = { campaignId: campaign.id, selectionAlgorithm: { in: BLOCK_ALGORITHMS } };
    const [[block], built, before, after, sums] = await Promise.all([
      presentRounds([round]),
      db.distributionRound.count({ where: { ...isBlock, number: { lte: number } } }),
      db.distributionRound.findFirst({ where: { ...isBlock, number: { lt: number } }, orderBy: { number: "desc" }, select: { number: true } }),
      db.distributionRound.findFirst({ where: { ...isBlock, number: { gt: number } }, orderBy: { number: "asc" }, select: { number: true } }),
      // What each block of this coin burned, from the ledger: the total before this block, the largest before it, the largest of all, and this block's own.
      db.$queryRaw<Array<{ before: string; maxBefore: string; maxAll: string; own: string }>>(
        Prisma.sql`SELECT COALESCE(SUM(x.b) FILTER (WHERE x.n < ${number}), 0)::text AS before, COALESCE(MAX(x.b) FILTER (WHERE x.n < ${number}), 0)::text AS "maxBefore", COALESCE(MAX(x.b), 0)::text AS "maxAll", COALESCE(SUM(x.b) FILTER (WHERE x.n = ${number}), 0)::text AS own
          FROM (SELECT r."number" AS n, -SUM(l."amount") AS b FROM "LedgerEntry" l JOIN "DistributionRound" r ON r."id" = l."roundId" WHERE l."campaignId" = ${campaign.id} AND l."type"::text = 'TOKEN_BURN' GROUP BY r."number") x`,
      ),
    ]);
    const whole = (value: string | undefined) => BigInt((value ?? "0").split(".")[0]!);
    const burned = BigInt(block!.burn?.burned ?? "0");
    const supply = decToBig(campaign.token.supply) ?? 0n;
    const burnedBefore = whole(sums[0]?.before);
    const purchased = BigInt(block!.tokensPurchased?.toString() ?? "0");
    const lockedBefore = block!.burn?.lockedBefore ? BigInt(block!.burn.lockedBefore) : null;
    // Milestones this block reached, each from the ledger. They are labels on a receipt and change nothing else.
    const milestones: string[] = [];
    if (block!.burn) {
      const count = ({ 1: "FIRST_BLOCK", 10: "BLOCK_10", 50: "BLOCK_50", 100: "BLOCK_100", 500: "BLOCK_500", 1000: "BLOCK_1000" } as Record<number, string>)[built];
      if (count) milestones.push(count);
      if (supply > 0n && burned > 0n) for (const percent of [1n, 5n, 10n]) if (burnedBefore * 100n < supply * percent && (burnedBefore + burned) * 100n >= supply * percent) milestones.push(`SUPPLY_${percent}`);
      if (burned > 0n && built > 1 && burned > whole(sums[0]?.maxBefore)) milestones.push(burned >= whole(sums[0]?.maxAll) ? "LARGEST_BURN" : "RECORD_AT_THE_TIME");
    }
    return {
      mint,
      name: campaign.token.name,
      symbol: campaign.token.symbol,
      decimals: campaign.token.decimals,
      isMain: mint === deps.ctx.central?.mainMint,
      block: block!,
      /** How many blocks the vault had built once this one was laid. Round numbers also count rounds that bought nothing, so this can be lower than the number. */
      built,
      /** The numbers of the blocks before and after this one, or null at either end. */
      previous: before?.number ?? null,
      next: after?.number ?? null,
      /**
       * Why a block can burn more than it bought: a seal also burns what earlier fractures left
       * locked. `previouslyLocked` is what the vault held before this purchase. Null until the burn decision exists.
       */
      breakdown: block!.burn && lockedBefore !== null ? { purchased: purchased.toString(), previouslyLocked: (lockedBefore > purchased ? lockedBefore - purchased : 0n).toString(), burned: burned.toString(), remainingLocked: block!.burn.lockedAfter } : null,
      /** What this vault had burned in all once this block's burn landed. */
      burnedThrough: (burnedBefore + burned).toString(),
      milestones,
      /** What this block burned, as millionths of the supply the coin had when it was registered. Null until something has been burned. */
      burnedPpm: burned > 0n ? partsPerMillion(burned, supply) : null,
      asOf: deps.ctx.now().toISOString(),
    };
  });

  /** The days on which this coin's vault burned, for a calendar. Days are UTC days; a day without a burn is left out. */
  app.get("/v1/tokens/:mint/burn-days", async (request) => {
    const { mint } = parse(MintParams, request.params);
    const query = parse(z.object({ days: z.coerce.number().int().min(7).max(371).default(182) }), request.query);
    const campaign = await db.campaign.findUnique({ where: { mint }, include: { token: { select: { decimals: true, supply: true } } } });
    if (!campaign || campaign.state === "DRAFT") throw notFound("Campaign");
    return cached(deps, `burn-days:${mint}:${query.days}`, 30, async () => {
      const now = deps.ctx.now();
      const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (query.days - 1)));
      const rows = await db.$queryRaw<Array<{ day: string; burns: number; amount: string; sol: string | null; blocks: number[] | null }>>(
        Prisma.sql`SELECT to_char(l."createdAt", 'YYYY-MM-DD') AS day, COUNT(*)::int AS burns, (-SUM(l."amount"))::text AS amount, SUM(r."solSpentLamports")::text AS sol, array_remove(array_agg(r."number" ORDER BY r."number"), NULL) AS blocks
          FROM "LedgerEntry" l LEFT JOIN "DistributionRound" r ON r."id" = l."roundId" WHERE l."campaignId" = ${campaign.id} AND l."type"::text = 'TOKEN_BURN' AND l."createdAt" >= ${from} GROUP BY 1 ORDER BY 1`,
      );
      return {
        mint,
        decimals: campaign.token.decimals,
        from: from.toISOString().slice(0, 10),
        to: now.toISOString().slice(0, 10),
        timezone: "UTC",
        /** The coin's supply when it was registered, to show a day's burn as a share of it. */
        tokenSupply: campaign.token.supply.toFixed(0),
        registeredAt: campaign.createdAt,
        /** Per day: `solSpentLamports` is what that day's blocks spent buying (0 for a paired coin, which spends its pair token), `blocks` their numbers. */
        days: rows.map((r) => ({ day: r.day, burns: r.burns, amount: r.amount.split(".")[0]!, solSpentLamports: (r.sol ?? "0").split(".")[0]!, blocks: r.blocks ?? [] })),
        asOf: now.toISOString(),
      };
    });
  });

  app.get("/v1/tokens/:mint/recipients", async (request) => {
    const { mint } = parse(MintParams, request.params);
    const query = parse(CursorQuery, request.query);
    const campaign = await db.campaign.findUnique({ where: { mint }, select: { id: true } });
    if (!campaign) throw notFound("Campaign");
    const cursor = decodeCursor(query.cursor);
    const rows = await db.distributionRecipient.findMany({
      where: { campaignId: campaign.id, status: "CONFIRMED", ...(cursor ? { OR: [{ createdAt: { lt: cursor.at } }, { createdAt: cursor.at, id: { lt: cursor.id } }] } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const latest = page.length
      ? await db.tokenBalanceSnapshot.findMany({ where: { mint, wallet: { in: page.map((r) => r.wallet) } }, orderBy: { observedAt: "desc" }, distinct: ["wallet"] })
      : [];
    const byWallet = new Map(latest.map((s) => [s.wallet, s]));
    const last = page[page.length - 1];
    return {
      items: page.map((r) => {
        const snapshot = byWallet.get(r.wallet);
        const observedAfter = snapshot && r.confirmedAt && snapshot.observedAt > r.confirmedAt;
        return {
          wallet: r.wallet,
          amount: r.amount,
          distributedAt: r.confirmedAt,
          currentBalance: snapshot?.balance ?? null,
          balanceObservedAt: snapshot?.observedAt ?? null,
          retention: observedAfter ? (decToBig(snapshot.balance) > 0n ? "RETAINED" : "NOT_RETAINED") : "NOT_YET_OBSERVED",
          signature: r.signature,
          solscan: r.signature ? solscanTx(r.signature, network) : null,
        };
      }),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last.createdAt, last.id) : null,
    };
  });

  app.get("/v1/leaderboard", async (request) => {
    const query = parse(LeaderboardQuery, request.query);
    return cached(deps, `leaderboard:${query.window}:${query.limit}`, 20, async () => {
      const since = query.window === "all" ? null : new Date(deps.ctx.now().getTime() - WINDOW_MS[query.window]);
      const sinceFilter = since ? Prisma.sql`AND r."confirmedAt" >= ${since}` : Prisma.empty;
      const hiddenFilter = notHiddenSql(await hiddenMints(deps));
      const rows = await db.$queryRaw<Array<{ id: string; mint: string; state: string; name: string | null; symbol: string | null; logoUri: string | null; reached: number; observed: number; retained: number }>>(Prisma.sql`
        WITH latest AS (
          SELECT DISTINCT ON (s."mint", s."wallet") s."mint", s."wallet", s."balance", s."observedAt"
          FROM "TokenBalanceSnapshot" s ORDER BY s."mint", s."wallet", s."observedAt" DESC
        )
        SELECT c."id", c."mint", c."state"::text AS state, t."name", t."symbol", t."logoUri",
               COUNT(DISTINCT r."wallet")::int AS reached,
               COUNT(DISTINCT l."wallet") FILTER (WHERE l."observedAt" > r."confirmedAt")::int AS observed,
               COUNT(DISTINCT l."wallet") FILTER (WHERE l."observedAt" > r."confirmedAt" AND l."balance" > 0)::int AS retained
        FROM "Campaign" c
        JOIN "Token" t ON t."mint" = c."mint"
        LEFT JOIN "DistributionRecipient" r ON r."campaignId" = c."id" AND r."status" = 'CONFIRMED' ${sinceFilter}
        LEFT JOIN latest l ON l."mint" = c."mint" AND l."wallet" = r."wallet"
        WHERE c."state" <> 'DRAFT' ${hiddenFilter}
        GROUP BY c."id", t."mint"
      `);
      const ids = rows.map((r) => r.id);
      const [spend, rounds, analytics] = await Promise.all([
        db.ledgerEntry.groupBy({ by: ["campaignId"], where: { campaignId: { in: ids }, asset: "SOL", type: { in: ["SWAP_SOL_OUT", "NETWORK_FEE", "ACCOUNT_RENT"] }, ...(since ? { createdAt: { gte: since } } : {}) }, _sum: { amount: true } }),
        db.distributionRound.groupBy({ by: ["campaignId"], where: { campaignId: { in: ids }, status: "COMPLETED", ...(since ? { completedAt: { gte: since } } : {}) }, _count: true }),
        latestAnalytics(deps, ids),
      ]);
      const ranked = rows
        .map((r) => ({
          campaignId: r.id,
          mint: r.mint,
          name: r.name,
          symbol: r.symbol,
          logoUri: r.logoUri,
          state: r.state,
          walletsReached: r.reached,
          observedRecipients: r.observed,
          retainedRecipients: r.retained,
          retentionBps: r.observed > 0 ? Math.floor((r.retained * 10_000) / r.observed) : null,
          solDistributedLamports: (-(decToBig(spend.find((s) => s.campaignId === r.id)?._sum.amount ?? null) ?? 0n)).toString(),
          distributionValueUsdMicros: query.window === "all" ? (analytics.get(r.id)?.distributionValueUsdMicros ?? null) : null,
          completedRounds: rounds.find((x) => x.campaignId === r.id)?._count ?? 0,
        }))
        // Ranked by observed retained recipients, then retention rate — never by reach alone.
        .sort((a, b) => b.retainedRecipients - a.retainedRecipients || (b.retentionBps ?? -1) - (a.retentionBps ?? -1) || b.walletsReached - a.walletsReached)
        .slice(0, query.limit)
        .map((entry, index) => ({ rank: index + 1, ...entry }));
      return {
        window: query.window,
        ranking: "Observed retained recipients, then retention rate. Wallets reached is shown but is not the ranking key.",
        note: "All figures count distribution recipients only. Organic purchasers are not identified or included.",
        items: ranked,
        definitions: METRIC_DEFINITIONS,
        asOf: deps.ctx.now().toISOString(),
      };
    });
  });

  app.get("/v1/network", async (request) => {
    const query = parse(NetworkQuery, request.query);
    const campaigns = await db.campaign.findMany({ where: { state: PUBLIC_STATES, ...(query.mint ? { mint: query.mint } : notHidden(await hiddenMints(deps))) }, include: { token: true }, orderBy: { createdAt: "desc" }, take: 50 });
    const ids = campaigns.map((c) => c.id);
    const where = { campaignId: { in: ids }, status: "CONFIRMED" as const, ...(query.since ? { confirmedAt: { gte: new Date(query.since) } } : {}) };
    const [total, recipients] = await Promise.all([
      db.distributionRecipient.count({ where }),
      db.distributionRecipient.findMany({ where, orderBy: { confirmedAt: "desc" }, take: query.limit, include: { round: { select: { number: true } } } }),
    ]);
    const mintOf = new Map(campaigns.map((c) => [c.id, c.mint]));
    const snapshots = recipients.length
      ? await db.tokenBalanceSnapshot.findMany({ where: { wallet: { in: recipients.map((r) => r.wallet) }, mint: { in: campaigns.map((c) => c.mint) } }, orderBy: { observedAt: "desc" }, distinct: ["mint", "wallet"] })
      : [];
    const balance = new Map(snapshots.map((s) => [`${s.mint}:${s.wallet}`, s]));
    return {
      tokens: campaigns.map((c) => ({ id: c.mint, kind: "token" as const, symbol: c.token.symbol, name: c.token.name, state: c.state })),
      wallets: [...new Set(recipients.map((r) => r.wallet))].map((wallet) => ({ id: wallet, kind: "wallet" as const })),
      edges: recipients.map((r) => {
        const mint = mintOf.get(r.campaignId)!;
        const snapshot = balance.get(`${mint}:${r.wallet}`);
        const observed = snapshot && r.confirmedAt && snapshot.observedAt > r.confirmedAt;
        return { token: mint, wallet: r.wallet, round: r.round.number, at: r.confirmedAt, signature: r.signature, retained: observed ? decToBig(snapshot.balance) > 0n : null };
      }),
      coverage: {
        returned: recipients.length,
        total,
        sampled: total > recipients.length,
        note: "This graph shows HOLDERFLOW distribution events only — the most recent ones when sampled. It is not a map of the Solana ecosystem or of a token's full holder base.",
      },
      asOf: deps.ctx.now().toISOString(),
    };
  });

  app.get("/v1/activity", async (request) => {
    const query = parse(ActivityQuery, request.query);
    const before = query.before ? new Date(query.before) : deps.ctx.now();
    const take = query.limit;
    const hidden = new Set(await hiddenMints(deps));
    const [deposits, swaps, batches, registrations, refunds] = await Promise.all([
      db.feeDeposit.findMany({ where: { processedAt: { lt: before } }, orderBy: { processedAt: "desc" }, take, include: { campaign: { include: { token: true } } } }),
      db.blockchainTransaction.findMany({ where: { kind: "SWAP", status: "CONFIRMED", confirmedAt: { lt: before } }, orderBy: { confirmedAt: "desc" }, take, include: { campaign: { include: { token: true } }, round: { select: { solSpentLamports: true, swap: { select: { adapter: true } } } } } }),
      db.blockchainTransaction.findMany({ where: { kind: "DISTRIBUTION_BATCH", status: "CONFIRMED", confirmedAt: { lt: before } }, orderBy: { confirmedAt: "desc" }, take, include: { campaign: { include: { token: true } }, round: { select: { number: true, amountPerRecipient: true } } } }),
      db.campaign.findMany({ where: { state: PUBLIC_STATES, createdAt: { lt: before } }, orderBy: { createdAt: "desc" }, take, include: { token: true } }),
      db.ledgerEntry.findMany({ where: { type: "WITHDRAWAL", asset: "SOL", createdAt: { lt: before } }, orderBy: { createdAt: "desc" }, take, include: { campaign: { include: { token: true } } } }),
    ]);
    const token = (c: { mint: string; token: { symbol: string | null; name: string | null; logoUri: string | null } }) => ({ mint: c.mint, symbol: c.token.symbol, name: c.token.name, logoUri: c.token.logoUri });
    const burns = await db.$queryRaw<Array<{ signature: string; at: Date; amount: string; mint: string; symbol: string | null; name: string | null; logoUri: string | null; algorithm: string | null }>>(
      Prisma.sql`SELECT l."signature", l."createdAt" AS at, (-l."amount")::text AS amount, c."mint", t."symbol", t."name", t."logoUri", r."selectionAlgorithm" AS algorithm
        FROM "LedgerEntry" l JOIN "Campaign" c ON c."id" = l."campaignId" JOIN "Token" t ON t."mint" = c."mint" LEFT JOIN "DistributionRound" r ON r."id" = l."roundId"
        WHERE l."type"::text = 'TOKEN_BURN' AND l."createdAt" < ${before} ORDER BY l."createdAt" DESC LIMIT ${take}`,
    );
    // Rounds that pay holders have no single per-recipient amount; show what each transaction carried in total.
    const variable = batches.filter((b) => b.round && b.round.amountPerRecipient === null).map((b) => b.signature);
    const totals = variable.length ? await db.distributionRecipient.groupBy({ by: ["signature"], where: { signature: { in: variable }, status: "CONFIRMED" }, _sum: { amount: true } }) : [];
    const totalOf = new Map(totals.map((t) => [t.signature, t._sum.amount]));
    const items = [
      ...deposits.map((d) => ({ type: "deposit.confirmed", at: d.processedAt, ...token(d.campaign), amount: d.amountLamports.toString(), amountKind: "LAMPORTS", signature: d.signature, status: d.commitment, detail: d.source })),
      ...swaps.map((s) => ({ type: "swap.confirmed", at: s.confirmedAt ?? s.createdAt, ...token(s.campaign!), amount: s.round?.solSpentLamports.toString() ?? null, amountKind: "LAMPORTS", signature: s.signature, status: "CONFIRMED", detail: s.round?.swap?.adapter ?? null })),
      ...batches.map((b) => ({ type: "distribution.confirmed", at: b.confirmedAt ?? b.createdAt, ...token(b.campaign!), amount: b.round?.amountPerRecipient?.toFixed(0) ?? totalOf.get(b.signature)?.toFixed(0) ?? null, amountKind: b.round?.amountPerRecipient ? "TOKEN_BASE_UNITS_PER_RECIPIENT" : "TOKEN_BASE_UNITS", signature: b.signature, status: "CONFIRMED", detail: b.round ? `round ${b.round.number}` : null })),
      ...burns.map((b) => ({ type: "burn.confirmed", at: b.at, mint: b.mint, symbol: b.symbol, name: b.name, logoUri: b.logoUri, amount: b.amount, amountKind: "TOKEN_BASE_UNITS", signature: b.signature, status: "CONFIRMED", detail: b.algorithm === "igloo-fracture-v1" ? "fracture" : "seal" })),
      ...registrations.map((c) => ({ type: "campaign.registered", at: c.createdAt, ...token(c), amount: null, amountKind: null, signature: null, status: "RECORDED", detail: null })),
      ...refunds.map((r) => ({ type: "refund.confirmed", at: r.createdAt, ...token(r.campaign), amount: r.amount.abs().toFixed(0), amountKind: "LAMPORTS", signature: r.signature, status: "CONFIRMED", detail: "returned to creator" })),
    ]
      .filter((item) => !hidden.has(item.mint))
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, take)
      .map((item) => ({ ...item, solscan: item.signature ? solscanTx(item.signature, network) : null }));
    return { items, nextBefore: items.length === take ? items[items.length - 1]!.at.toISOString() : null };
  });

  /**
   * What each coin has sent to the central vault: SOL the central vault received in a fee payout
   * that paid that coin's own vault in the same transaction. A payout is one coin's fee collection,
   * so each transaction is attributed to exactly one coin.
   */
  app.get("/v1/central/contributors", async () => {
    const mainMint = deps.ctx.central?.mainMint;
    const main = mainMint && (deps.ctx.central?.shareBps ?? 0) > 0 ? await db.campaign.findUnique({ where: { mint: mainMint }, select: { id: true } }) : null;
    if (!main) throw notFound("Central vault");
    return cached(deps, "central:contributors", 30, async () => {
      const rows = await db.$queryRaw<Array<{ mint: string; symbol: string | null; name: string | null; total: string; payouts: number; last: Date }>>(
        Prisma.sql`SELECT c."mint", t."symbol", t."name", SUM(a."amountLamports")::text AS total, COUNT(*)::int AS payouts, MAX(a."processedAt") AS last
          FROM "FeeDeposit" a
          JOIN "FeeDeposit" b ON b."signature" = a."signature" AND b."campaignId" <> a."campaignId"
          JOIN "Campaign" c ON c."id" = b."campaignId" JOIN "Token" t ON t."mint" = c."mint"
          WHERE a."campaignId" = ${main.id} AND c."state"::text <> 'DRAFT'
          GROUP BY c."mint", t."symbol", t."name" ORDER BY SUM(a."amountLamports") DESC, c."mint" ASC LIMIT 200`,
      );
      const total = rows.reduce((sum, r) => sum + BigInt(r.total), 0n);
      // A paired coin's share arrives in its pair token, in a payout that also paid the coin's own vault in that token.
      const pairRows = await db.$queryRaw<Array<{ mint: string; symbol: string | null; name: string | null; token: string; total: string; payouts: number; last: Date }>>(
        Prisma.sql`SELECT c."mint", t."symbol", t."name", a."mint" AS token, SUM(a."amount")::text AS total, COUNT(*)::int AS payouts, MAX(a."createdAt") AS last
          FROM "QuoteLedgerEntry" a
          JOIN "QuoteLedgerEntry" b ON b."signature" = a."signature" AND b."campaignId" <> a."campaignId" AND b."type" = 'DEPOSIT' AND b."mint" = a."mint"
          JOIN "Campaign" c ON c."id" = b."campaignId" JOIN "Token" t ON t."mint" = c."mint"
          WHERE a."campaignId" = ${main.id} AND a."type" = 'DEPOSIT' AND c."state"::text <> 'DRAFT'
          GROUP BY c."mint", t."symbol", t."name", a."mint" ORDER BY c."mint" ASC, a."mint" ASC LIMIT 400`,
      );
      const info = await pairTokenInfo(deps, pairRows.map((r) => r.token));
      const inPairTokens = (coin: string) => pairRows.filter((r) => r.mint === coin).map((r) => ({ ...info.get(r.token)!, amount: r.total.split(".")[0]!, payouts: r.payouts }));
      const pairTotals = new Map<string, bigint>();
      for (const r of pairRows) pairTotals.set(r.token, (pairTotals.get(r.token) ?? 0n) + BigInt(r.total.split(".")[0]!));
      // Coins that have only ever sent pair tokens follow the SOL ranking, without a rank or a share: amounts in different assets cannot be ranked against each other.
      const pairOnly = [...new Map(pairRows.filter((r) => !rows.some((s) => s.mint === r.mint)).map((r) => [r.mint, r])).values()];
      return {
        items: [
          ...rows.map((r, index) => ({
            rank: index + 1 as number | null,
            mint: r.mint,
            symbol: r.symbol,
            name: r.name,
            lamports: r.total,
            /** This coin's part of everything the coins have sent in SOL, in millionths. */
            sharePpm: partsPerMillion(BigInt(r.total), total),
            payouts: r.payouts,
            lastAt: r.last,
            /** What this coin has sent in pair tokens, per token, in that token's base units. Not part of `lamports` or of the share. */
            pairTokens: inPairTokens(r.mint),
          })),
          ...pairOnly.map((r) => ({ rank: null, mint: r.mint, symbol: r.symbol, name: r.name, lamports: "0", sharePpm: null, payouts: inPairTokens(r.mint).reduce((sum, t) => sum + t.payouts, 0), lastAt: pairRows.filter((x) => x.mint === r.mint).reduce((latest, x) => (x.last > latest ? x.last : latest), r.last), pairTokens: inPairTokens(r.mint) })),
        ],
        totalLamports: total.toString(),
        /** Everything the coins have sent in pair tokens, per token. Never added to `totalLamports`. */
        pairTotals: [...pairTotals.entries()].map(([mint, amount]) => ({ ...info.get(mint)!, amount: amount.toString() })),
        coins: rows.length + pairOnly.length,
        asOf: deps.ctx.now().toISOString(),
      };
    });
  });

  /** The latest confirmed burns across every coin, newest first. Read from the ledger; nothing is estimated. */
  /**
   * This week's race: the blocks each coin's own vault has built since Monday 00:00 UTC.
   * There is no prize, and nothing about price, volume or holders is part of it.
   */
  app.get("/v1/race/week", async () =>
    cached(deps, "race-week", 20, async () => {
      const now = deps.ctx.now();
      const start = weekStart(now);
      const previous = new Date(start.getTime() - WEEK_MS);
      const campaigns = await db.campaign.findMany({ where: { state: PUBLIC_STATES, ...notHidden(await hiddenMints(deps)) }, include: { token: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1_000 });
      const ids = campaigns.map((c) => c.id);
      const tally = async (from: Date, to: Date) => {
        if (ids.length === 0) return [];
        const [blocks, burned] = await Promise.all([
          db.distributionRound.groupBy({ by: ["campaignId"], where: { campaignId: { in: ids }, selectionAlgorithm: { in: BLOCK_ALGORITHMS }, completedAt: { gte: from, lt: to } }, _count: { _all: true }, _max: { completedAt: true } }),
          db.$queryRaw<Array<{ campaignId: string; total: string }>>(
            Prisma.sql`SELECT "campaignId", (-SUM("amount"))::text AS total FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN' AND "createdAt" >= ${from} AND "createdAt" < ${to} AND "campaignId" IN (${Prisma.join(ids)}) GROUP BY "campaignId"`,
          ),
        ]);
        const burnedOf = new Map(burned.map((b) => [b.campaignId, b.total.split(".")[0]!]));
        const blocksOf = new Map(blocks.map((b) => [b.campaignId, b]));
        return campaigns
          .flatMap((c) => {
            const row = blocksOf.get(c.id);
            if (!row || row._count._all === 0) return [];
            return [{ mint: c.mint, name: c.token.name, symbol: c.token.symbol, isMain: c.mint === deps.ctx.central?.mainMint, blocks: row._count._all, tokensBurned: burnedOf.get(c.id) ?? "0", tokenDecimals: c.token.decimals, lastBlockAt: row._max.completedAt, registeredAt: c.createdAt }];
          })
          // Most blocks first. A tie goes to the coin that got there first, then to the older coin.
          .sort((a, b) => b.blocks - a.blocks || (a.lastBlockAt?.getTime() ?? 0) - (b.lastBlockAt?.getTime() ?? 0) || a.registeredAt.getTime() - b.registeredAt.getTime());
      };
      const rank = (rows: Awaited<ReturnType<typeof tally>>) => rows.filter((r) => !r.isMain).map(({ registeredAt: _registeredAt, isMain: _isMain, ...row }, index) => ({ rank: index + 1, ...row }));
      const [thisWeek, lastWeek] = await Promise.all([tally(start, new Date(start.getTime() + WEEK_MS)), tally(previous, start)]);
      const central = thisWeek.find((r) => r.isMain);
      return {
        week: { start: start.toISOString(), end: new Date(start.getTime() + WEEK_MS).toISOString() },
        items: rank(thisWeek),
        /** The main token, shown beside the race and not ranked in it: 30% of every other coin's creator fees goes to it. */
        central: central ? { mint: central.mint, name: central.name, symbol: central.symbol, blocks: central.blocks, tokensBurned: central.tokensBurned, tokenDecimals: central.tokenDecimals, lastBlockAt: central.lastBlockAt } : null,
        previous: { start: previous.toISOString(), end: start.toISOString(), podium: rank(lastWeek).slice(0, 3) },
        coins: campaigns.filter((c) => c.mint !== deps.ctx.central?.mainMint).length,
        note: "Counts the purchases each coin's own vault made in the week, Monday 00:00 UTC to the next Monday. A coin with no block this week is not listed. There is no prize. Price, trading volume and holder counts are not part of it, and a high place says nothing about a coin's future price.",
        asOf: now.toISOString(),
      };
    }),
  );

  /**
   * What has happened since a visitor was last here: blocks built, burns, new igloos and changes
   * of place in this week's race. With `mints` it covers those coins only. The time is the
   * visitor's own, kept in their browser; nothing about the visitor is stored here.
   */
  app.get("/v1/village/since", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request) => {
    const query = parse(z.object({ since: z.string().datetime(), mints: z.string().max(30 * 45).optional() }), request.query);
    const now = deps.ctx.now();
    // Not before 30 days ago, and never in the future.
    const since = new Date(Math.min(now.getTime(), Math.max(new Date(query.since).getTime(), now.getTime() - 30 * 86_400_000)));
    const wanted = query.mints ? [...new Set(query.mints.split(",").filter((m) => isValidAddress(m)))].slice(0, 30) : null;
    // Whole minutes, so that visitors arriving together share one answer.
    const key = `since:${Math.floor(since.getTime() / 60_000)}:${wanted ? wanted.join(",") : "*"}`;
    return cached(deps, key, 15, async () => {
      const listed = await db.campaign.findMany({ where: { state: PUBLIC_STATES, ...notHidden(await hiddenMints(deps)) }, include: { token: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1_000 });
      // A followed coin is reported even when it is hidden from the lists: its own page is public.
      const followed = wanted ? await db.campaign.findMany({ where: { state: PUBLIC_STATES, mint: { in: wanted } }, include: { token: true } }) : null;
      const scope = followed ?? listed;
      const ids = scope.map((c) => c.id);
      const main = deps.ctx.central?.mainMint;
      const [blocks, burned] = ids.length
        ? await Promise.all([
            db.distributionRound.groupBy({ by: ["campaignId"], where: { campaignId: { in: ids }, selectionAlgorithm: { in: BLOCK_ALGORITHMS }, completedAt: { gte: since } }, _count: { _all: true }, _max: { completedAt: true } }),
            db.$queryRaw<Array<{ campaignId: string; total: string; burns: number }>>(
              Prisma.sql`SELECT "campaignId", (-SUM("amount"))::text AS total, COUNT(*)::int AS burns FROM "LedgerEntry" WHERE "type"::text = 'TOKEN_BURN' AND "createdAt" >= ${since} AND "campaignId" IN (${Prisma.join(ids)}) GROUP BY "campaignId"`,
            ),
          ])
        : [[], []];
      // Places in this week's race, among every listed coin but the main token: now, and as they stood at `since`.
      const start = weekStart(now);
      const racers = listed.filter((c) => c.mint !== main);
      const placesAt = async (to: Date): Promise<Map<string, number>> => {
        if (racers.length === 0 || to <= start) return new Map();
        const rows = await db.distributionRound.groupBy({ by: ["campaignId"], where: { campaignId: { in: racers.map((c) => c.id) }, selectionAlgorithm: { in: BLOCK_ALGORITHMS }, completedAt: { gte: start, lt: to } }, _count: { _all: true }, _max: { completedAt: true } });
        const of = new Map(rows.map((r) => [r.campaignId, r]));
        return new Map(
          racers
            .filter((c) => (of.get(c.id)?._count._all ?? 0) > 0)
            .sort((a, b) => of.get(b.id)!._count._all - of.get(a.id)!._count._all || (of.get(a.id)!._max.completedAt?.getTime() ?? 0) - (of.get(b.id)!._max.completedAt?.getTime() ?? 0) || a.createdAt.getTime() - b.createdAt.getTime())
            .map((c, index) => [c.mint, index + 1]),
        );
      };
      const [placesNow, placesThen] = await Promise.all([placesAt(new Date(now.getTime() + 1)), since > start ? placesAt(since) : Promise.resolve(null)]);
      const blocksOf = new Map(blocks.map((b) => [b.campaignId, b]));
      const burnedOf = new Map(burned.map((b) => [b.campaignId, b]));
      const coins = scope
        .map((c) => ({
          mint: c.mint,
          name: c.token.name,
          symbol: c.token.symbol,
          tokenDecimals: c.token.decimals,
          blocks: blocksOf.get(c.id)?._count._all ?? 0,
          burns: burnedOf.get(c.id)?.burns ?? 0,
          /** In the coin's own base units. Amounts of different coins are never added together. */
          tokensBurned: (burnedOf.get(c.id)?.total ?? "0").split(".")[0]!,
          lastBlockAt: blocksOf.get(c.id)?._max.completedAt ?? null,
          /** Place in this week's race now, and at `since`. Null when the coin had built no block this week at that time, when it is the main token, or when `since` is before this week began. */
          placeNow: placesNow.get(c.mint) ?? null,
          placeThen: placesThen ? (placesThen.get(c.mint) ?? null) : null,
          registeredSince: c.createdAt >= since,
        }))
        .filter((c) => c.blocks > 0 || c.burns > 0 || c.registeredSince || (c.placeNow !== null && placesThen !== null && c.placeNow !== c.placeThen))
        .sort((a, b) => b.blocks - a.blocks || (b.lastBlockAt?.getTime() ?? 0) - (a.lastBlockAt?.getTime() ?? 0));
      return {
        since: since.toISOString(),
        until: now.toISOString(),
        scope: followed ? "followed" : "village",
        blocks: coins.reduce((n, c) => n + c.blocks, 0),
        burns: coins.reduce((n, c) => n + c.burns, 0),
        /** Igloos registered since then. For the whole village only: a visitor's own list does not grow by itself. */
        newIgloos: followed ? 0 : listed.filter((c) => c.createdAt >= since).length,
        /** True when places could be compared: `since` falls inside the current race week. */
        placesCompared: placesThen !== null,
        coins,
        asOf: now.toISOString(),
      };
    });
  });

  /**
   * The Great Freeze: how much of the main token's supply is burned, read from Solana, against a
   * list of milestones. The milestones are labels for the site to draw; reaching one changes
   * nothing about the token, its supply or the fees.
   */
  app.get("/v1/great-freeze", async () =>
    cached(deps, "great-freeze", 30, async () => {
      const mainMint = deps.ctx.central?.mainMint;
      const campaign = mainMint ? await db.campaign.findUnique({ where: { mint: mainMint }, include: { token: true, vault: true, settings: true } }) : null;
      if (!campaign || campaign.state === "DRAFT") throw notFound("Main token");
      const [burned, supplies] = await Promise.all([burnTotals(deps, [campaign.id]), currentSupplies(deps, [campaign.mint])]);
      const summary = summarize(deps, campaign, undefined, burned, undefined, supplies);
      const ppm = summary.frozenPpm === null ? null : BigInt(summary.frozenPpm);
      const milestones = greatFreezeMilestones(deps.env.GREAT_FREEZE_MILESTONES).map((m) => ({ ...m, reached: ppm === null ? null : ppm >= BigInt(m.percent) * 10_000n }));
      return {
        mint: campaign.mint,
        symbol: campaign.token.symbol,
        /** Millionths of the registered supply that are gone, from the supply on Solana. Null when the chain could not be read just now. */
        burnedPpm: summary.frozenPpm,
        tokensBurned: summary.tokensBurned,
        supplyBurned: summary.supplyBurned,
        burnedByOthers: summary.burnedByOthers,
        tokenSupply: summary.tokenSupply,
        tokenDecimals: summary.tokenDecimals,
        milestones,
        next: milestones.find((m) => m.reached === false) ?? null,
        note: "Milestones open new parts of the site. They are cosmetic: nothing is burned, minted or changed about the fees to reach one.",
        asOf: deps.ctx.now().toISOString(),
      };
    }),
  );

  app.get("/v1/burns", async (request) => {
    const query = parse(BurnsQuery, request.query);
    return cached(deps, `burns:${query.limit}`, 10, async () => {
      // Hidden coins are left out of the feed. The totals below still count their burns.
      const hiddenFilter = notHiddenSql(await hiddenMints(deps));
      const [rows, totals] = await Promise.all([
        db.$queryRaw<Array<{ signature: string | null; at: Date; amount: string; mint: string; symbol: string | null; name: string | null; decimals: number; supply: string; algorithm: string | null; round: number | null }>>(
          Prisma.sql`SELECT l."signature", l."createdAt" AS at, (-l."amount")::text AS amount, c."mint", t."symbol", t."name", t."decimals", t."supply"::text AS supply, r."selectionAlgorithm" AS algorithm, r."number" AS round
            FROM "LedgerEntry" l JOIN "Campaign" c ON c."id" = l."campaignId" JOIN "Token" t ON t."mint" = c."mint" LEFT JOIN "DistributionRound" r ON r."id" = l."roundId"
            WHERE l."type"::text = 'TOKEN_BURN' AND c."state"::text <> 'DRAFT' ${hiddenFilter} ORDER BY l."createdAt" DESC LIMIT ${query.limit}`,
        ),
        db.$queryRaw<Array<{ burns: number; coins: number }>>(
          Prisma.sql`SELECT COUNT(*)::int AS burns, COUNT(DISTINCT l."campaignId")::int AS coins FROM "LedgerEntry" l JOIN "Campaign" c ON c."id" = l."campaignId" WHERE l."type"::text = 'TOKEN_BURN' AND c."state"::text <> 'DRAFT'`,
        ),
      ]);
      return {
        items: rows.map((r) => ({
          mint: r.mint,
          symbol: r.symbol,
          name: r.name,
          decimals: r.decimals,
          amount: r.amount,
          /** This burn as millionths of the supply the coin had when it was registered. */
          supplyPpm: partsPerMillion(BigInt(r.amount), BigInt(r.supply.split(".")[0]!)),
          decision: r.algorithm ? (DECISION_OF[r.algorithm] ?? null) : null,
          block: r.round,
          at: r.at,
          signature: r.signature,
          solscan: r.signature ? solscanTx(r.signature, network) : null,
        })),
        totals: { burns: totals[0]?.burns ?? 0, coins: totals[0]?.coins ?? 0 },
        asOf: deps.ctx.now().toISOString(),
      };
    });
  });

  /** Every coin ranked by what its own vault has done. No price, volume or holder figure is part of the ranking. */
  app.get("/v1/igloos/leaderboard", async (request) => {
    const query = parse(IglooBoardQuery, request.query);
    return cached(deps, `igloo-board:${query.by}:${query.limit}`, 20, async () => {
      const campaigns = await db.campaign.findMany({ where: { state: PUBLIC_STATES, ...notHidden(await hiddenMints(deps)) }, include: { token: true, vault: true, settings: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1_000 });
      const ids = campaigns.map((c) => c.id);
      const [burned, blocks, supplies, spend] = await Promise.all([
        burnTotals(deps, ids),
        blockCounts(deps, ids),
        currentSupplies(deps, campaigns.map((c) => c.mint)),
        ids.length ? db.ledgerEntry.groupBy({ by: ["campaignId"], where: { campaignId: { in: ids }, asset: "SOL", type: "SWAP_SOL_OUT" }, _sum: { amount: true } }) : Promise.resolve([]),
      ]);
      const spentOf = new Map(spend.map((s) => [s.campaignId, -(decToBig(s._sum.amount ?? null) ?? 0n)]));
      const rows = campaigns.map((c) => {
        const summary = summarize(deps, c, undefined, burned, blocks, supplies);
        return {
          mint: c.mint,
          name: summary.name,
          symbol: summary.symbol,
          isMain: summary.isMain,
          state: c.state,
          blocksBuilt: summary.blocksBuilt,
          tokensBurned: summary.tokensBurned,
          supplyBurned: summary.supplyBurned,
          burnedByOthers: summary.burnedByOthers,
          tokenSupply: summary.tokenSupply,
          tokenDecimals: summary.tokenDecimals,
          frozenPpm: summary.frozenPpm,
          buybackLamports: (spentOf.get(c.id) ?? 0n).toString(),
          lastRoundAt: c.lastRoundAt,
          registeredAt: c.createdAt,
        };
      });
      const key = {
        frozen: (r: (typeof rows)[number]) => BigInt(r.frozenPpm ?? "0"),
        blocks: (r: (typeof rows)[number]) => BigInt(r.blocksBuilt),
        spent: (r: (typeof rows)[number]) => BigInt(r.buybackLamports),
      }[query.by];
      const compare = (a: bigint, b: bigint) => (a === b ? 0 : a > b ? -1 : 1);
      const ranked = rows
        // Ties fall back to blocks built, then to the older coin.
        .sort((a, b) => compare(key(a), key(b)) || b.blocksBuilt - a.blocksBuilt || a.registeredAt.getTime() - b.registeredAt.getTime())
        .slice(0, query.limit)
        .map((row, index) => ({ rank: index + 1, ...row }));
      return {
        by: query.by,
        ranking: { frozen: "Share of the coin's registered supply that has been burned, read from Solana. It counts every burn of the coin; `tokensBurned` is the part its own vault burned.", blocks: "Purchases the coin's vault has made.", spent: "SOL the coin's vault has spent buying its own token." }[query.by],
        note: "Blocks and SOL spent count only what each coin's own vault did. Supply burned is the coin's real supply on Solana and includes burns by anyone. Price, trading volume and holder counts are not part of the ranking, and a high rank says nothing about a coin's future price.",
        coins: campaigns.length,
        items: ranked,
        asOf: deps.ctx.now().toISOString(),
      };
    });
  });

  /** The coins one wallet registered here, each with what is set on-chain for its creator fees. */
  app.get("/v1/creators/:wallet", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request) => {
    const { wallet } = parse(z.object({ wallet: SolanaAddress }), request.params);
    if (!isValidAddress(wallet)) throw notFound("Creator");
    const campaigns = await db.campaign.findMany({ where: { creatorWallet: wallet, state: PUBLIC_STATES }, include: { token: true, vault: true, settings: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 });
    if (campaigns.length === 0) throw notFound("Creator");
    const ids = campaigns.map((c) => c.id);
    const [burned, blocks, supplies] = await Promise.all([burnTotals(deps, ids), blockCounts(deps, ids), currentSupplies(deps, campaigns.map((c) => c.mint))]);
    const coins = await Promise.all(
      campaigns.map(async (c) => {
        // Read from Pump.fun's accounts (briefly cached). Null when the chain could not be read just now: never guessed.
        const pump = await cached(deps, `pump:${c.mint}`, 30, () => deps.ctx.readPumpState(c.mint)).catch(() => null);
        const routing = pump && c.vault ? evaluateFeeRouting(pump, c.vault.address) : null;
        const summary = summarize(deps, c, undefined, burned, blocks, supplies);
        return {
          mint: c.mint,
          name: summary.name,
          symbol: summary.symbol,
          isMain: summary.isMain,
          state: c.state,
          registeredAt: c.createdAt,
          vaultAddress: summary.vaultAddress,
          blocksBuilt: summary.blocksBuilt,
          tokensBurned: summary.tokensBurned,
          supplyBurned: summary.supplyBurned,
          burnedByOthers: summary.burnedByOthers,
          tokenSupply: summary.tokenSupply,
          tokenDecimals: summary.tokenDecimals,
          frozenPpm: summary.frozenPpm,
          lastRoundAt: c.lastRoundAt,
          feeRouting: routing && { status: routing.status, vaultShareBps: routing.vaultShareBps, locked: routing.locked },
          migrated: pump ? pump.migrated : null,
        };
      }),
    );
    return {
      wallet,
      solscan: solscanAccount(wallet, network),
      coins,
      totals: {
        coins: coins.length,
        lockedToVault: coins.filter((c) => c.feeRouting?.status === "ACTIVE" && c.feeRouting.locked).length,
        blocksBuilt: coins.reduce((sum, c) => sum + c.blocksBuilt, 0),
      },
      note: "Coins this wallet registered on this site, at most the 50 newest. Coins the same wallet created elsewhere are not listed, and a wallet is not a person: one person can use many wallets.",
      asOf: deps.ctx.now().toISOString(),
    };
  });

  app.get("/v1/wallets/:address", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request) => {
    const { address } = parse(z.object({ address: SolanaAddress }), request.params);
    if (!isValidAddress(address)) throw notFound("Wallet");
    const [eligibility, received] = await Promise.all([
      walletEligibility(deps.ctx, address),
      db.distributionRecipient.findMany({ where: { wallet: address, status: "CONFIRMED" }, orderBy: { confirmedAt: "desc" }, take: 100, include: { campaign: { include: { token: true } } } }),
    ]);
    const snapshots = received.length
      ? await db.tokenBalanceSnapshot.findMany({ where: { wallet: address, mint: { in: received.map((r) => r.campaign.mint) } }, orderBy: { observedAt: "desc" }, distinct: ["mint"] })
      : [];
    const byMint = new Map(snapshots.map((s) => [s.mint, s]));
    return {
      ...eligibility,
      distributions: received.map((r) => ({
        mint: r.campaign.mint,
        symbol: r.campaign.token.symbol,
        decimals: r.campaign.token.decimals,
        amount: r.amount,
        distributedAt: r.confirmedAt,
        signature: r.signature,
        solscan: r.signature ? solscanTx(r.signature, network) : null,
        lastObservedBalance: byMint.get(r.campaign.mint)?.balance ?? null,
        balanceObservedAt: byMint.get(r.campaign.mint)?.observedAt ?? null,
      })),
      privacy: "This page shows public blockchain data and enrollment status only. HOLDERFLOW does not attempt to identify who controls a wallet.",
    };
  });
}
