import { RETENTION_WINDOWS, completionRateBps, computeRetention, costPerRecipient, costPerRetainedRecipient, failureRateBps, historicalUsdMicros, type RecipientObservation, type RetentionWindow } from "@holderflow/analytics";
import { readTokenBalances } from "@holderflow/blockchain";
import { bigToDec, decToBig, Prisma } from "@holderflow/database";
import { PublicKey } from "@solana/web3.js";
import type { EngineContext } from "./context";

/** JSON-safe analytics document. Every amount is an integer string in base units. */
export interface CampaignAnalytics {
  computedAt: string;
  walletsReached: number;
  /** Recipients with a positive balance at their most recent observation. */
  retainedRecipients: number;
  /** Recipients that have at least one observation after distribution. */
  observedRecipients: number;
  retentionBps: string | null;
  retention: Record<RetentionWindow, { observed: number; retained: number; notYetDue: number; unobserved: number; rateBps: string | null }>;
  solReceivedLamports: { total: string; verifiedCreatorFee: string; directDeposit: string; unclassified: string };
  solSpentLamports: { total: string; purchases: string; networkFees: string; accountRent: string };
  tokensDistributed: string;
  rounds: { completed: number; failed: number; total: number };
  transactions: { total: number; failed: number; failureRateBps: string | null; averageFeeLamports: string | null };
  completionRateBps: string | null;
  costPerRecipientLamports: string | null;
  costPerRetainedRecipientLamports: string | null;
  /** Null when no SOL/USD observation close to the spend exists. Never back-filled from today's price. */
  distributionValueUsdMicros: string | null;
  lastDistributionAt: string | null;
  lastBalanceObservationAt: string | null;
}

const str = (v: bigint | null): string | null => (v === null ? null : v.toString());

/** Reads current balances of all confirmed recipients and stores them as observations. */
export async function snapshotRecipientBalances(ctx: EngineContext, campaignId: string, chunk = 500): Promise<number> {
  const campaign = await ctx.db.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { token: true } });
  const mint = new PublicKey(campaign.mint);
  const tokenProgram = new PublicKey(campaign.token.tokenProgram);
  // One reading per wallet, however many rounds have paid it.
  let after = "";
  let written = 0;
  for (;;) {
    const page = await ctx.db.distributionRecipient.groupBy({ by: ["wallet"], where: { campaignId, status: "CONFIRMED", wallet: { gt: after } }, orderBy: { wallet: "asc" }, take: chunk });
    if (page.length === 0) break;
    const observedAt = ctx.now();
    const balances = await readTokenBalances(ctx.reader, mint, tokenProgram, page.map((p) => p.wallet));
    await ctx.db.tokenBalanceSnapshot.createMany({ data: page.map((p) => ({ mint: campaign.mint, wallet: p.wallet, balance: bigToDec(balances.get(p.wallet) ?? 0n), observedAt })) });
    written += page.length;
    after = page[page.length - 1]!.wallet;
    if (page.length < chunk) break;
  }
  return written;
}

/** Computes campaign effectiveness from recorded data only, and stores the result. */
export async function computeCampaignAnalytics(ctx: EngineContext, campaignId: string): Promise<CampaignAnalytics> {
  const now = ctx.now();
  const campaign = await ctx.db.campaign.findUniqueOrThrow({ where: { id: campaignId } });

  const [transfers, snapshots, deposits, ledger, rounds, transactions, prices] = await Promise.all([
    ctx.db.distributionRecipient.findMany({ where: { campaignId, status: "CONFIRMED" }, select: { wallet: true, confirmedAt: true } }),
    ctx.db.tokenBalanceSnapshot.findMany({ where: { mint: campaign.mint }, select: { wallet: true, balance: true, observedAt: true }, orderBy: { observedAt: "asc" } }),
    ctx.db.feeDeposit.groupBy({ by: ["source"], where: { campaignId }, _sum: { amountLamports: true } }),
    // Read as text: ledger types added after a build's Prisma client was generated (burns) must not break the sums.
    ctx.db
      .$queryRaw<Array<{ type: string; total: string }>>(Prisma.sql`SELECT "type"::text AS type, SUM("amount")::text AS total FROM "LedgerEntry" WHERE "campaignId" = ${campaignId} GROUP BY "type"`)
      .then((rows) => rows.map((row) => ({ type: row.type, _sum: { amount: new Prisma.Decimal(row.total) } }))),
    ctx.db.distributionRound.findMany({ where: { campaignId }, select: { status: true, plannedRecipients: true, confirmedRecipients: true, solSpentLamports: true, startedAt: true } }),
    ctx.db.blockchainTransaction.findMany({ where: { campaignId }, select: { status: true, feeLamports: true } }),
    ctx.db.priceSnapshot.findMany({ where: { asset: "SOL", quote: "USD" }, select: { observedAt: true, price: true } }),
  ]);

  // A wallet can be paid in many rounds (campaigns that pay holders). Reach and retention count
  // each wallet once, measured from its first confirmed transfer.
  const firstTransfer = new Map<string, { wallet: string; confirmedAt: Date | null }>();
  for (const t of transfers) {
    const seen = firstTransfer.get(t.wallet);
    if (!seen || (t.confirmedAt && (!seen.confirmedAt || t.confirmedAt < seen.confirmedAt))) firstTransfer.set(t.wallet, t);
  }
  const recipients = [...firstTransfer.values()];

  const byWallet = new Map<string, Array<{ observedAt: Date; balance: bigint }>>();
  for (const s of snapshots) byWallet.set(s.wallet, [...(byWallet.get(s.wallet) ?? []), { observedAt: s.observedAt, balance: decToBig(s.balance) }]);

  const observations: RecipientObservation[] = recipients
    .filter((r) => r.confirmedAt)
    .map((r) => ({ wallet: r.wallet, distributedAt: r.confirmedAt!, snapshots: (byWallet.get(r.wallet) ?? []).filter((s) => s.observedAt > r.confirmedAt!) }));

  let observed = 0;
  let retained = 0;
  let lastObservation: Date | null = null;
  for (const o of observations) {
    const latest = o.snapshots[o.snapshots.length - 1];
    if (!latest) continue;
    observed++;
    if (latest.balance > 0n) retained++;
    if (!lastObservation || latest.observedAt > lastObservation) lastObservation = latest.observedAt;
  }

  const retention = Object.fromEntries(
    (Object.keys(RETENTION_WINDOWS) as RetentionWindow[]).map((window) => {
      const r = computeRetention(observations, window, now);
      return [window, { observed: r.observed, retained: r.retained, notYetDue: r.notYetDue, unobserved: r.unobserved, rateBps: str(r.rateBps) }];
    }),
  ) as CampaignAnalytics["retention"];

  const depositSum = (source: string) => deposits.find((d) => d.source === source)?._sum.amountLamports ?? 0n;
  const ledgerSum = (type: string) => -(decToBig(ledger.find((l) => l.type === type)?._sum.amount ?? null) ?? 0n);
  const purchases = ledgerSum("SWAP_SOL_OUT");
  const networkFees = ledgerSum("NETWORK_FEE");
  const accountRent = ledgerSum("ACCOUNT_RENT");
  const totalSpent = purchases + networkFees + accountRent + ledgerSum("PROTOCOL_FEE");

  const completedRounds = rounds.filter((r) => r.status === "COMPLETED");
  const planned = completedRounds.reduce((n, r) => n + r.plannedRecipients, 0);
  const confirmed = completedRounds.reduce((n, r) => n + r.confirmedRecipients, 0);

  const landed = transactions.filter((t) => ["CONFIRMED", "FINALIZED", "FAILED"].includes(t.status));
  const feeSamples = landed.map((t) => t.feeLamports).filter((f): f is bigint => f !== null);

  // USD value per round at the time of the round, using micro-dollar SOL prices.
  const pricePoints = prices.map((p) => ({ observedAt: p.observedAt, solUsdMicros: BigInt(p.price.mul(1_000_000).toFixed(0)) }));
  let usd: bigint | null = pricePoints.length ? 0n : null;
  if (usd !== null) {
    for (const r of completedRounds) {
      const value = historicalUsdMicros(r.solSpentLamports, r.startedAt, pricePoints);
      if (value === null) {
        usd = null;
        break;
      }
      usd += value;
    }
  }

  const lastDistribution = transfers.reduce<Date | null>((latest, r) => (r.confirmedAt && (!latest || r.confirmedAt > latest) ? r.confirmedAt : latest), null);
  const tokensOut = -(decToBig(ledger.find((l) => l.type === "DISTRIBUTION_TOKEN_OUT")?._sum.amount ?? null) ?? 0n);

  const analytics: CampaignAnalytics = {
    computedAt: now.toISOString(),
    walletsReached: recipients.length,
    retainedRecipients: retained,
    observedRecipients: observed,
    retentionBps: observed > 0 ? ((BigInt(retained) * 10_000n) / BigInt(observed)).toString() : null,
    retention,
    solReceivedLamports: {
      total: (depositSum("VERIFIED_CREATOR_FEE") + depositSum("DIRECT_DEPOSIT") + depositSum("UNCLASSIFIED")).toString(),
      verifiedCreatorFee: depositSum("VERIFIED_CREATOR_FEE").toString(),
      directDeposit: depositSum("DIRECT_DEPOSIT").toString(),
      unclassified: depositSum("UNCLASSIFIED").toString(),
    },
    solSpentLamports: { total: totalSpent.toString(), purchases: purchases.toString(), networkFees: networkFees.toString(), accountRent: accountRent.toString() },
    tokensDistributed: tokensOut.toString(),
    rounds: { completed: completedRounds.length, failed: rounds.filter((r) => r.status === "FAILED").length, total: rounds.length },
    transactions: {
      total: landed.length,
      failed: landed.filter((t) => t.status === "FAILED").length,
      failureRateBps: str(failureRateBps(landed.filter((t) => t.status === "FAILED").length, landed.length)),
      averageFeeLamports: feeSamples.length ? (feeSamples.reduce((a, b) => a + b, 0n) / BigInt(feeSamples.length)).toString() : null,
    },
    completionRateBps: str(completionRateBps(confirmed, planned)),
    costPerRecipientLamports: str(costPerRecipient(totalSpent, recipients.length)),
    costPerRetainedRecipientLamports: str(costPerRetainedRecipient(totalSpent, retained)),
    distributionValueUsdMicros: str(usd),
    lastDistributionAt: lastDistribution?.toISOString() ?? null,
    lastBalanceObservationAt: lastObservation?.toISOString() ?? null,
  };

  await ctx.db.analyticsSnapshot.create({ data: { campaignId, data: analytics as unknown as Prisma.InputJsonValue, computedAt: now } });
  await ctx.events.publish({ type: "analytics.updated", campaignId, mint: campaign.mint });
  return analytics;
}
