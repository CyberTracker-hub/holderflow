import { evaluateFeeRouting, sendFeeCollection, waitForConfirmation, type FeeCollectionParams } from "@holderflow/blockchain";
import { Prisma, acquireCampaignLock, appendLedger, releaseCampaignLock } from "@holderflow/database";
import { randomUUID } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import type { EngineContext } from "./context";
import { recordQuoteDeposits, refreshVaultBalance } from "./deposits";

/**
 * Bringing a coin's Pump.fun creator fees into its campaign vault.
 *
 * When a creator has made the vault a shareholder of the coin's creator fees, Pump holds the
 * fees until someone runs its permissionless distribution. This module runs it on a schedule,
 * with the vault paying the network fee. Nothing here decides where the money goes: the
 * coin's on-chain sharing config does, and the signing service refuses any transaction that
 * contains more than Pump's own collection instructions for this coin.
 */

/**
 * A collection is not worth its network fee below this much for the vault: 0.001 SOL. It was
 * 0.005 SOL until 2026-12-22; after a coin leaves the bonding curve its fees arrive in small
 * pieces, and the higher floor left many five-minute checks with nothing to do. What is skipped
 * is never lost: it is collected with the next payout.
 */
export const MIN_FEE_COLLECTION_LAMPORTS = 1_000_000n;
/** The vault must be able to pay the fee, and the rent floor Pump's sweep may ask of its payer. */
const MIN_VAULT_BALANCE_LAMPORTS = 2_000_000n;
/** A payout in a pair token may have to open token accounts (about 0.002 SOL each) besides paying the network fee. */
const MIN_PAIR_VAULT_BALANCE_LAMPORTS = 7_000_000n;
const LOCK_TTL_MS = 120_000;
/** States in which no round is running and the campaign is still open. */
const IDLE_STATES = ["AWAITING_FUNDS", "READY", "COMPLETED", "PAUSED"];

export type FeeCollectionResult =
  | { outcome: "SKIPPED"; reason: string }
  | { outcome: "NOTHING_TO_COLLECT"; pendingLamports: bigint }
  | { outcome: "PENDING"; detail: string }
  /** `quote`: pair tokens the payout put into this vault, for a coin paired with something other than SOL. */
  | { outcome: "COLLECTED"; lamports: bigint; signature: string; quote?: Array<{ mint: string; amount: bigint }> }
  | { outcome: "FAILED"; error: string };

interface PendingRow {
  signature: string;
  lastValidBlockHeight: bigint | null;
}

export async function collectCreatorFees(ctx: EngineContext, campaignId: string, options: { jobId: string; minLamports?: bigint }): Promise<FeeCollectionResult> {
  const source = ctx.feeSource;
  if (!source) return { outcome: "SKIPPED", reason: "no creator-fee source is configured" };
  // Collecting is not a purchase, so the purchase switch does not apply; every other block does.
  const blocks = (await ctx.executionBlocks()).filter((b) => b !== "SWAPS_DISABLED");
  if (blocks.length > 0) return { outcome: "SKIPPED", reason: `execution blocked: ${blocks.join(", ")}` };
  if (!(await ctx.signer.supports?.("collect-fees"))) return { outcome: "SKIPPED", reason: "the signing service is too old to collect fees; update it" };
  if (!(await acquireCampaignLock(ctx.db, campaignId, options.jobId, LOCK_TTL_MS, ctx.now()))) {
    return { outcome: "SKIPPED", reason: "another worker holds the campaign lock" };
  }
  try {
    const campaign = await ctx.db.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { vault: true, token: true } });
    if (!campaign.vault) return { outcome: "SKIPPED", reason: "campaign has no vault" };
    if (!IDLE_STATES.includes(campaign.state)) return { outcome: "SKIPPED", reason: `campaign is ${campaign.state}` };
    const vault = new PublicKey(campaign.vault.address);
    const mint = new PublicKey(campaign.mint);

    // Anything already signed is resolved from its signature before anything new is sent.
    const pending = await ctx.db.$queryRaw<PendingRow[]>(
      Prisma.sql`SELECT "signature", "lastValidBlockHeight" FROM "BlockchainTransaction" WHERE "campaignId" = ${campaign.id} AND "kind"::text = 'FEE_COLLECTION' AND "status"::text IN ('SUBMITTED', 'AMBIGUOUS') ORDER BY "createdAt" ASC`,
    );
    for (const row of pending) {
      const outcome = await waitForConfirmation({ reader: ctx.reader, sleep: ctx.sleep, confirmTimeoutMs: 20_000 }, row.signature, Number(row.lastValidBlockHeight ?? 0n));
      const settled = await settle(ctx, campaign.id, campaign.vault.address, row.signature, outcome);
      if (settled.outcome !== "NOTHING_TO_COLLECT") return settled;
    }

    const pump = await ctx.readPumpState(campaign.mint);
    const routing = evaluateFeeRouting(pump, campaign.vault.address);
    if (routing.status !== "ACTIVE") return { outcome: "SKIPPED", reason: `creator fees are not routed to this vault (${routing.status})` };

    // A coin paired with something other than SOL earns its fees in that token.
    let quote: FeeCollectionParams["quote"];
    if (!pump.quoteIsSol) {
      if (!ctx.pairingEnabled) return { outcome: "SKIPPED", reason: "this coin is paired with something other than SOL, and pairing is switched off" };
      if (!(await ctx.signer.supports?.("pair-tokens"))) return { outcome: "SKIPPED", reason: "the signing service is too old for pair tokens; update it" };
      const waiting = await source.pendingPair?.(mint);
      if (!waiting) return { outcome: "SKIPPED", reason: "the waiting fees of this paired coin could not be read" };
      if (waiting.unswept + waiting.curveSide + waiting.poolSide === 0n) return { outcome: "NOTHING_TO_COLLECT", pendingLamports: 0n };
      // The first payout also opens the token accounts it pays into, which the vault pays for.
      if ((await ctx.reader.getBalance(vault)) < MIN_PAIR_VAULT_BALANCE_LAMPORTS) return { outcome: "SKIPPED", reason: "the vault holds too little SOL to pay for a pair-token payout" };
      quote = { mint: waiting.quoteMint, tokenProgram: waiting.quoteTokenProgram };
    } else {
      const fees = await source.pending(mint, vault);
      const share = (fees.distributableLamports * BigInt(routing.vaultShareBps)) / 10_000n;
      if (!fees.canDistribute || share < (options.minLamports ?? MIN_FEE_COLLECTION_LAMPORTS)) return { outcome: "NOTHING_TO_COLLECT", pendingLamports: share };
      if ((await ctx.reader.getBalance(vault)) < MIN_VAULT_BALANCE_LAMPORTS) return { outcome: "SKIPPED", reason: "the vault holds too little SOL to pay the network fee" };
    }

    const params: FeeCollectionParams = {
      vault,
      mint,
      tokenProgram: new PublicKey(campaign.token.tokenProgram),
      ...(quote ? { quote } : {}),
      computeUnitPriceMicroLamports: ctx.limits.priorityFeeMicroLamports,
      maxPriorityFeeMicroLamports: ctx.limits.maxPriorityFeeMicroLamports,
      maxComputeUnits: ctx.limits.maxComputeUnits,
    };
    const sent = await sendFeeCollection({
      runtime: { reader: ctx.reader, signer: ctx.signer, sleep: ctx.sleep },
      source,
      params,
      keyId: campaign.vault.signerKeyId,
      campaignId: campaign.id,
      onSigned: async ({ signature, lastValidBlockHeight }) => {
        // Raw SQL: the transaction kind was added after the Prisma client in some build environments was generated.
        await ctx.db.$executeRaw(
          Prisma.sql`INSERT INTO "BlockchainTransaction" ("id", "signature", "campaignId", "kind", "status", "lastValidBlockHeight", "submittedAt", "updatedAt") VALUES (${`fc_${randomUUID()}`}, ${signature}, ${campaign.id}, 'FEE_COLLECTION'::"TxKind", 'SUBMITTED'::"TxStatus", ${BigInt(lastValidBlockHeight)}, ${ctx.now()}, ${ctx.now()})`,
        );
        await ctx.checkpoint?.("fee-collection:signed");
      },
    });
    await ctx.checkpoint?.("fee-collection:broadcast");
    if (sent.status === "SIMULATION_FAILED") return { outcome: "FAILED", error: `simulation failed: ${sent.error}` };
    if (sent.status === "SIGNING_REJECTED") return { outcome: "FAILED", error: `signer rejected the fee collection: ${sent.error}` };
    return await settle(ctx, campaign.id, campaign.vault.address, sent.signature, sent.status);
  } finally {
    await releaseCampaignLock(ctx.db, campaignId, options.jobId);
  }
}

/** Books a collection from the landed transaction itself: what the vault gained, and what it paid. */
async function settle(ctx: EngineContext, campaignId: string, vaultAddress: string, signature: string, outcome: "CONFIRMED" | "FAILED" | "EXPIRED" | "UNKNOWN"): Promise<FeeCollectionResult> {
  const mark = (data: Prisma.BlockchainTransactionUpdateManyMutationInput) => ctx.db.blockchainTransaction.updateMany({ where: { signature }, data });
  if (outcome === "UNKNOWN") {
    await mark({ status: "AMBIGUOUS" });
    return { outcome: "PENDING", detail: "a fee collection is unconfirmed; it will be reconciled, not resent" };
  }
  if (outcome === "EXPIRED") {
    // The blockhash expired and the signature never appeared: nothing happened, nothing was paid.
    await mark({ status: "EXPIRED" });
    return { outcome: "NOTHING_TO_COLLECT", pendingLamports: 0n };
  }
  const facts = await ctx.reader.getTransaction(signature);
  if (!facts) {
    await mark({ status: "AMBIGUOUS" });
    return { outcome: "PENDING", detail: "the confirmed fee collection is not yet readable from RPC" };
  }
  const index = facts.accountKeys.indexOf(vaultAddress);
  const delta = index === -1 ? 0n : (facts.postBalances[index] ?? 0n) - (facts.preBalances[index] ?? 0n);
  const fee = facts.feeLamports;
  const now = ctx.now();
  const blockTime = facts.blockTime ? new Date(facts.blockTime * 1000) : now;

  if (outcome === "FAILED" || facts.err) {
    await ctx.db.$transaction(async (db) => {
      await appendLedger(db, [{ campaignId, type: "NETWORK_FEE", asset: "SOL", amount: -fee, signature, idempotencyKey: `fee:${signature}` }]);
      await db.blockchainTransaction.updateMany({ where: { signature }, data: { status: "FAILED", slot: BigInt(facts.slot), blockTime, feeLamports: fee, error: JSON.stringify(facts.err).slice(0, 500) } });
    });
    return { outcome: "FAILED", error: `the fee collection failed on-chain: ${JSON.stringify(facts.err)}` };
  }

  // The vault paid the fee out of the same balance the fees arrived in: what came in is the change plus the fee.
  const received = delta + fee;
  await ctx.db.$transaction(async (db) => {
    const entries: Parameters<typeof appendLedger>[1] = [{ campaignId, type: "NETWORK_FEE", asset: "SOL", amount: -fee, signature, idempotencyKey: `fee:${signature}` }];
    if (received > 0n) {
      entries.push({ campaignId, type: "DEPOSIT", asset: "SOL", amount: received, signature, idempotencyKey: `deposit:${campaignId}:${signature}`, memo: "VERIFIED_CREATOR_FEE" });
      const exists = await db.feeDeposit.count({ where: { campaignId, signature } });
      if (exists === 0) {
        await db.feeDeposit.create({ data: { campaignId, signature, source: "VERIFIED_CREATOR_FEE", sourceWallet: null, amountLamports: received, slot: BigInt(facts.slot), blockTime, commitment: "CONFIRMED", processedAt: now } });
      }
    } else if (received < 0n) {
      // Nothing arrived, and Pump's sweep took a rent top-up from its payer.
      entries.push({ campaignId, type: "ACCOUNT_RENT", asset: "SOL", amount: received, signature, idempotencyKey: `rent:${signature}`, memo: "creator vault rent floor" });
    }
    await appendLedger(db, entries);
    await db.blockchainTransaction.updateMany({ where: { signature }, data: { status: "CONFIRMED", slot: BigInt(facts.slot), blockTime, feeLamports: fee, confirmedAt: now } });
  });

  // Pair tokens the payout put into this vault, and into any other vault it paid (the central vault's share).
  const quote = await recordQuoteDeposits(ctx, facts, signature);

  if (received > 0n) {
    const campaign = await ctx.db.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { token: true } });
    await ctx.events.publish({ type: "deposit.confirmed", campaignId, mint: campaign.mint, symbol: campaign.token.symbol, signature, amount: received.toString(), amountKind: "LAMPORTS", data: { source: "VERIFIED_CREATOR_FEE" } });
    await refreshVaultBalance(ctx, campaignId);
  }
  const mine = quote.filter((q) => q.campaignId === campaignId).map((q) => ({ mint: q.mint, amount: q.amount }));
  return { outcome: "COLLECTED", lamports: received > 0n ? received : 0n, signature, ...(mine.length ? { quote: mine } : {}) };
}
