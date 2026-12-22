import { classifyVaultDeposit, classifyVaultQuoteDeposits, type TxFacts } from "@holderflow/blockchain";
import { Prisma, appendLedger, appendQuoteLedger, transitionCampaign } from "@holderflow/database";
import { PublicKey } from "@solana/web3.js";
import type { EngineContext } from "./context";

export interface IngestResult {
  found: boolean;
  recorded: Array<{ campaignId: string; amountLamports: bigint; source: string }>;
}

const isUniqueViolation = (error: unknown): boolean => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/**
 * Verifies one transaction signature against RPC and records any inbound SOL for a
 * registered campaign vault. Webhook payloads only ever supply the signature — amounts,
 * sources and status always come from the chain. Processing the same signature twice
 * has no effect (unique constraint + idempotent ledger key).
 */
export async function ingestSignature(ctx: EngineContext, signature: string): Promise<IngestResult> {
  const tx = await ctx.reader.getTransaction(signature);
  if (!tx) return { found: false, recorded: [] };

  const vaults = await ctx.db.campaignVault.findMany({
    where: { address: { in: tx.accountKeys } },
    include: { campaign: { include: { token: true } } },
  });
  const recorded: IngestResult["recorded"] = [];
  // Pair tokens that arrived in any vault in this transaction (only while pairing is switched on).
  await recordQuoteDeposits(ctx, tx, signature);

  for (const vault of vaults) {
    const deposit = classifyVaultDeposit(tx, vault.address, vault.campaign.mint);
    if (!deposit.isDeposit) continue;
    try {
      await ctx.db.$transaction(async (db) => {
        await db.feeDeposit.create({
          data: {
            campaignId: vault.campaignId,
            signature,
            source: deposit.source,
            sourceWallet: deposit.sourceWallet,
            amountLamports: deposit.amountLamports,
            slot: BigInt(deposit.slot),
            blockTime: deposit.blockTime ? new Date(deposit.blockTime * 1000) : null,
            commitment: "FINALIZED",
            processedAt: ctx.now(),
          },
        });
        await appendLedger(db, [
          {
            campaignId: vault.campaignId,
            type: "DEPOSIT",
            asset: "SOL",
            amount: deposit.amountLamports,
            signature,
            idempotencyKey: `deposit:${vault.campaignId}:${signature}`,
            memo: deposit.source,
          },
        ]);
      });
    } catch (error) {
      if (isUniqueViolation(error)) continue; // already processed (duplicate webhook or overlapping poll)
      throw error;
    }
    recorded.push({ campaignId: vault.campaignId, amountLamports: deposit.amountLamports, source: deposit.source });
    await ctx.events.publish({
      type: "deposit.confirmed",
      campaignId: vault.campaignId,
      mint: vault.campaign.mint,
      symbol: vault.campaign.token.symbol,
      signature,
      amount: deposit.amountLamports.toString(),
      amountKind: "LAMPORTS",
      data: { source: deposit.source },
    });
  }

  for (const campaignId of new Set(recorded.map((r) => r.campaignId))) await refreshVaultBalance(ctx, campaignId);
  return { found: true, recorded };
}

/** Reads the vault's finalized balance and moves AWAITING_FUNDS → READY once the round minimum is covered. */
export async function refreshVaultBalance(ctx: EngineContext, campaignId: string): Promise<bigint> {
  const campaign = await ctx.db.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { vault: true, settings: true } });
  if (!campaign.vault || !campaign.settings) return 0n;
  const balance = await ctx.reader.getBalance(new PublicKey(campaign.vault.address));
  await ctx.db.campaignVault.update({ where: { campaignId }, data: { confirmedBalanceLamports: balance, balanceObservedAt: ctx.now() } });
  const available = balance > ctx.limits.operationalReserveLamports ? balance - ctx.limits.operationalReserveLamports : 0n;
  if (campaign.state === "AWAITING_FUNDS" && !campaign.pauseRequested && available >= campaign.settings.minRoundLamports) {
    await ctx.db
      .$transaction((db) => transitionCampaign(db, { campaignId, from: "AWAITING_FUNDS", to: "READY", trigger: "deposit" }))
      .catch(() => undefined); // another worker advanced it first
  }
  return balance;
}

/**
 * RPC reconciliation fallback: walks the vault's finalized signature history since the
 * last cursor (oldest first) and ingests anything a webhook may have missed.
 */
export async function pollVault(ctx: EngineContext, campaignId: string, pageSize = 100): Promise<number> {
  const vault = await ctx.db.campaignVault.findUniqueOrThrow({ where: { campaignId } });
  const address = new PublicKey(vault.address);
  const collected: string[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await ctx.reader.getSignaturesForAddress(address, { until: vault.lastSeenSignature ?? undefined, before, limit: pageSize });
    collected.push(...page.filter((s) => s.err === null).map((s) => s.signature));
    if (page.length < pageSize) break;
    before = page[page.length - 1]!.signature;
  }
  let recorded = 0;
  for (const signature of collected.reverse()) {
    const result = await ingestSignature(ctx, signature);
    if (!result.found) break; // not finalized yet; resume from here on the next poll
    recorded += result.recorded.length;
    await ctx.db.campaignVault.update({ where: { campaignId }, data: { lastSeenSignature: signature } });
  }
  await refreshVaultBalance(ctx, campaignId);
  return recorded;
}

/**
 * Books every pair token a landed transaction added to a vault: one DEPOSIT per vault and mint
 * in the pair-token books, keyed by the signature so a second reading writes nothing. Vaults are
 * found by who owns the token accounts that changed, because a payout names the token account
 * and not always its owner. Does nothing unless pairing is switched on.
 *
 * No event is published: the site does not show pair-token amounts yet.
 */
export async function recordQuoteDeposits(ctx: EngineContext, tx: TxFacts, signature: string): Promise<Array<{ campaignId: string; mint: string; amount: bigint; source: string }>> {
  if (!ctx.pairingEnabled || tx.err !== null) return [];
  const owners = [...new Set(tx.postTokenBalances.map((b) => b.owner).filter((owner): owner is string => Boolean(owner)))];
  if (owners.length === 0) return [];
  const vaults = await ctx.db.campaignVault.findMany({ where: { address: { in: owners } }, include: { campaign: true } });
  const booked: Array<{ campaignId: string; mint: string; amount: bigint; source: string }> = [];
  for (const vault of vaults) {
    for (const deposit of classifyVaultQuoteDeposits(tx, vault.address, vault.campaign.mint)) {
      const written = await appendQuoteLedger(ctx.db, [
        { campaignId: vault.campaignId, type: "DEPOSIT", mint: deposit.mint, amount: deposit.amount, signature, idempotencyKey: `qdeposit:${vault.campaignId}:${signature}:${deposit.mint}`, source: deposit.source },
      ]);
      if (written === 0) continue;
      booked.push({ campaignId: vault.campaignId, mint: deposit.mint, amount: deposit.amount, source: deposit.source });
      // A waiting campaign whose own pair token just arrived has something to buy with.
      if (vault.campaign.state === "AWAITING_FUNDS" && !vault.campaign.pauseRequested) {
        const pump = await ctx.readPumpState(vault.campaign.mint);
        if (pump.venue !== "NOT_PUMP" && !pump.quoteIsSol && pump.quoteMint === deposit.mint) {
          await ctx.db
            .$transaction((db) => transitionCampaign(db, { campaignId: vault.campaignId, from: "AWAITING_FUNDS", to: "READY", trigger: "pair-token deposit" }))
            .catch(() => undefined); // another worker advanced it first
        }
      }
    }
  }
  return booked;
}
