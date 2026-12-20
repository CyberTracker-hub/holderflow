import {
  buildSolRefundTransaction,
  buildTokenRefundTransaction,
  sendRefundTransaction,
  solRefundFeeLamports,
  tokenRefundFeeLamports,
  type RefundParams,
  type RefundSendOutcome,
} from "@holderflow/blockchain";
import { acquireCampaignLock, appendLedger, releaseCampaignLock, writeAudit, type Prisma } from "@holderflow/database";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, type VersionedTransaction } from "@solana/web3.js";
import type { EngineContext } from "./context";

/**
 * Returning a closed campaign's funds to its creator.
 *
 * When a campaign is closed, whatever its vault still holds — SOL and any tokens that were
 * bought but not yet distributed — belongs to the creator. This module sends it to the
 * creator wallet that was verified on-chain at registration. The signing service enforces
 * the same destination independently: the address was bound to the vault key when the key
 * was created, and a refund request cannot name another one.
 *
 * A vault can keep receiving SOL after its campaign is closed (Pump.fun fee sharing may
 * still point at it), so refunds are repeatable: the scheduler runs this again whenever a
 * closed vault holds more than `MIN_AUTO_REFUND_LAMPORTS`.
 */

/** Below this, an automatic sweep is not worth its network fee. A creator can still request one. */
export const MIN_AUTO_REFUND_LAMPORTS = 2_000_000n;
const LOCK_TTL_MS = 120_000;
const TOKEN_ACCOUNT_SIZE = 165;
const MAX_STEPS = 4;

export interface RefundOptions {
  trigger: "CLOSE" | "SCHEDULE" | "MANUAL";
  jobId: string;
}

export type RefundResult =
  | { outcome: "SKIPPED"; reason: string }
  | { outcome: "NOTHING_TO_REFUND" }
  | { outcome: "PENDING"; detail: string }
  | { outcome: "REFUNDED"; lamports: bigint; tokens: bigint; signatures: string[] }
  | { outcome: "FAILED"; error: string };

type LoadedCampaign = Prisma.CampaignGetPayload<{ include: { vault: true; token: true } }>;
type Settled = { status: "CONFIRMED"; lamports: bigint; tokens: bigint } | { status: "FAILED" } | { status: "UNAVAILABLE" };

const tokenAmount = (data: Buffer | undefined): bigint => (data && data.length >= 72 ? data.readBigUInt64LE(64) : 0n);

export async function refundToCreator(ctx: EngineContext, campaignId: string, options: RefundOptions): Promise<RefundResult> {
  if (!ctx.refundsEnabled) return { outcome: "SKIPPED", reason: "refunds are disabled: vault funds stay in the coin" };
  // A pause must never trap a creator's money, so the operator pause switches do not apply.
  // The switches that mean "this deployment may not sign with real SOL at all" still do.
  const blocks = (await ctx.executionBlocks()).filter((b) => b !== "GLOBAL_PAUSE" && b !== "SWAPS_DISABLED");
  if (blocks.length > 0) return { outcome: "SKIPPED", reason: `execution blocked: ${blocks.join(", ")}` };
  if (!(await acquireCampaignLock(ctx.db, campaignId, options.jobId, LOCK_TTL_MS, ctx.now()))) {
    return { outcome: "SKIPPED", reason: "another worker holds the campaign lock" };
  }
  try {
    return await new RefundRunner(ctx, campaignId, options).run();
  } finally {
    await releaseCampaignLock(ctx.db, campaignId, options.jobId);
  }
}

class RefundRunner {
  private lamports = 0n;
  private tokens = 0n;
  private readonly signatures: string[] = [];

  constructor(
    private readonly ctx: EngineContext,
    private readonly campaignId: string,
    private readonly options: RefundOptions,
  ) {}

  async run(): Promise<RefundResult> {
    const { ctx } = this;
    const campaign = await ctx.db.campaign.findUnique({ where: { id: this.campaignId }, include: { vault: true, token: true } });
    if (!campaign || !campaign.vault) return { outcome: "SKIPPED", reason: "campaign or vault not found" };
    if (campaign.state !== "CLOSED") return { outcome: "SKIPPED", reason: "only a closed campaign is refunded" };

    // Anything that may already be in flight is resolved first. Nothing is ever sent twice.
    const pending = await ctx.db.blockchainTransaction.findMany({ where: { campaignId: campaign.id, kind: "REFUND", status: { in: ["SUBMITTED", "AMBIGUOUS"] } }, orderBy: { createdAt: "asc" } });
    for (const tx of pending) {
      const resolved = await this.resolvePending(campaign, tx.signature, tx.lastValidBlockHeight);
      if (resolved === "PENDING") return { outcome: "PENDING", detail: `refund ${tx.signature} is not final yet; it will be reconciled, not resent` };
    }

    for (let step = 0; step < MAX_STEPS; step++) {
      const next = await this.nextTransaction(campaign);
      if (next.kind === "DONE") break;
      if (next.kind === "FAILED") return { outcome: "FAILED", error: next.error };

      const outcome = await this.send(campaign, next.build);
      if ("error" in outcome) {
        ctx.logger.warn({ campaignId: campaign.id, status: outcome.status, error: outcome.error }, "refund transaction was not sent");
        return { outcome: "FAILED", error: `${next.label}: ${outcome.error}` };
      }
      const { signature, status } = outcome;
      if (status === "UNKNOWN") {
        await ctx.db.blockchainTransaction.update({ where: { signature }, data: { status: "AMBIGUOUS" } });
        return { outcome: "PENDING", detail: "refund outcome not yet known; it will be reconciled, not resent" };
      }
      if (status === "EXPIRED") {
        await ctx.db.blockchainTransaction.update({ where: { signature }, data: { status: "EXPIRED" } });
        return { outcome: "FAILED", error: `${next.label}: transaction expired without landing; nothing was sent` };
      }
      const settled = await this.settle(campaign, signature);
      if (settled.status === "UNAVAILABLE") return { outcome: "PENDING", detail: "refund confirmed; waiting for it to finalize before continuing" };
      if (settled.status === "FAILED") return { outcome: "FAILED", error: `${next.label}: transaction failed on-chain; only the network fee was spent` };
    }

    if (this.signatures.length === 0) return { outcome: "NOTHING_TO_REFUND" };
    return { outcome: "REFUNDED", lamports: this.lamports, tokens: this.tokens, signatures: this.signatures };
  }

  private params(c: LoadedCampaign): RefundParams {
    return {
      vault: new PublicKey(c.vault!.address),
      creator: new PublicKey(c.creatorWallet),
      mint: new PublicKey(c.mint),
      tokenProgram: new PublicKey(c.token.tokenProgram),
      decimals: c.token.decimals,
      computeUnitPriceMicroLamports: this.ctx.limits.priorityFeeMicroLamports,
      maxPriorityFeeMicroLamports: this.ctx.limits.maxPriorityFeeMicroLamports,
      maxComputeUnits: this.ctx.limits.maxComputeUnits,
    };
  }

  /** Decides, from chain state alone, what still has to be returned. Tokens go first: moving them needs SOL for fees. */
  private async nextTransaction(c: LoadedCampaign): Promise<{ kind: "DONE" } | { kind: "FAILED"; error: string } | { kind: "SEND"; label: string; build: (blockhash: string) => VersionedTransaction }> {
    const { ctx } = this;
    const params = this.params(c);
    const vaultAta = getAssociatedTokenAddressSync(params.mint, params.vault, true, params.tokenProgram);
    const creatorAta = getAssociatedTokenAddressSync(params.mint, params.creator, true, params.tokenProgram);
    const [balance, vaultAtaAccount, creatorAtaAccount] = await Promise.all([ctx.reader.getBalance(params.vault), ctx.reader.getAccount(vaultAta), ctx.reader.getAccount(creatorAta)]);
    await ctx.db.campaignVault.update({ where: { campaignId: c.id }, data: { confirmedBalanceLamports: balance, balanceObservedAt: ctx.now() } });

    if (vaultAtaAccount) {
      const amount = tokenAmount(vaultAtaAccount.data);
      const rent = amount > 0n && !creatorAtaAccount ? await ctx.reader.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE) : 0n;
      const needed = tokenRefundFeeLamports(params) + rent;
      if (balance < needed) {
        if (amount === 0n) return { kind: "DONE" }; // an empty token account and no SOL for the fee: nothing worth doing
        return { kind: "FAILED", error: `the vault holds ${amount} token base units but only ${balance} lamports; returning the tokens needs ${needed}. Send that much SOL to the vault and request the refund again.` };
      }
      return { kind: "SEND", label: "token refund", build: (blockhash) => buildTokenRefundTransaction(params, amount, blockhash) };
    }

    const fee = solRefundFeeLamports(params);
    if (balance <= fee) return { kind: "DONE" };
    if (this.options.trigger === "SCHEDULE" && this.signatures.length === 0 && balance < MIN_AUTO_REFUND_LAMPORTS) return { kind: "DONE" };
    // Everything except the fee: the vault is left at exactly zero lamports.
    return { kind: "SEND", label: "SOL refund", build: (blockhash) => buildSolRefundTransaction(params, balance - fee, blockhash) };
  }

  private send(c: LoadedCampaign, build: (blockhash: string) => VersionedTransaction): Promise<RefundSendOutcome> {
    const { ctx } = this;
    return sendRefundTransaction({
      runtime: { reader: ctx.reader, signer: ctx.signer, sleep: ctx.sleep },
      params: this.params(c),
      keyId: c.vault!.signerKeyId,
      campaignId: c.id,
      build,
      onSigned: async ({ signature, lastValidBlockHeight }) => {
        // Persisted before broadcast, so a crash after this line is recovered by resolvePending.
        await ctx.db.blockchainTransaction.create({ data: { signature, campaignId: c.id, kind: "REFUND", status: "SUBMITTED", lastValidBlockHeight: BigInt(lastValidBlockHeight), submittedAt: ctx.now() } });
        await ctx.checkpoint?.("refund:signed");
      },
    });
  }

  private async resolvePending(c: LoadedCampaign, signature: string, lastValidBlockHeight: bigint | null): Promise<"RESOLVED" | "PENDING"> {
    const { ctx } = this;
    const status = await ctx.reader.getSignatureStatus(signature);
    if (status.state === "CONFIRMED" || status.state === "FINALIZED") {
      return (await this.settle(c, signature)).status === "UNAVAILABLE" ? "PENDING" : "RESOLVED";
    }
    if (status.state === "NOT_FOUND" && lastValidBlockHeight !== null && BigInt(await ctx.reader.getBlockHeight()) > lastValidBlockHeight) {
      // Its blockhash has expired and the cluster has never seen it: it can no longer land.
      if ((await ctx.reader.getSignatureStatus(signature)).state === "NOT_FOUND") {
        await ctx.db.blockchainTransaction.update({ where: { signature }, data: { status: "EXPIRED" } });
        return "RESOLVED";
      }
    }
    return "PENDING";
  }

  /** Books a landed refund from the transaction itself — never from what was intended. */
  private async settle(c: LoadedCampaign, signature: string): Promise<Settled> {
    const { ctx } = this;
    const facts = await ctx.reader.getTransaction(signature);
    if (!facts) return { status: "UNAVAILABLE" };
    const now = ctx.now();
    const blockTime = facts.blockTime ? new Date(facts.blockTime * 1000) : null;
    const vault = c.vault!.address;
    const fee = facts.feeLamports;

    if (facts.err) {
      await ctx.db.$transaction(async (db) => {
        await appendLedger(db, [{ campaignId: c.id, type: "NETWORK_FEE", asset: "SOL", amount: -fee, signature, idempotencyKey: `fee:${signature}` }]);
        await db.blockchainTransaction.update({ where: { signature }, data: { status: "FAILED", slot: BigInt(facts.slot), blockTime, feeLamports: fee, error: JSON.stringify(facts.err).slice(0, 500) } });
      });
      return { status: "FAILED" };
    }

    const index = facts.accountKeys.indexOf(vault);
    const pre = index === -1 ? 0n : (facts.preBalances[index] ?? 0n);
    const post = index === -1 ? 0n : (facts.postBalances[index] ?? 0n);
    const creatorIndex = facts.accountKeys.indexOf(c.creatorWallet);
    const lamports = creatorIndex === -1 ? 0n : (facts.postBalances[creatorIndex] ?? 0n) - (facts.preBalances[creatorIndex] ?? 0n);
    const vaultAta = getAssociatedTokenAddressSync(new PublicKey(c.mint), new PublicKey(vault), true, new PublicKey(c.token.tokenProgram)).toBase58();
    const tokens = (facts.preTokenBalances.find((b) => b.account === vaultAta)?.amount ?? 0n) - (facts.postTokenBalances.find((b) => b.account === vaultAta)?.amount ?? 0n);
    // What is left of the vault's lamport change after the fee and the payment to the creator is
    // token-account rent: reclaimed from the vault's closed account, minus rent paid to open the creator's.
    const rentEffect = post - pre + fee + lamports;

    await ctx.db.$transaction(async (db) => {
      await appendLedger(db, [
        { campaignId: c.id, type: "WITHDRAWAL", asset: "SOL", amount: -lamports, signature, idempotencyKey: `refund:${signature}:sol`, memo: "returned to creator" },
        { campaignId: c.id, type: "WITHDRAWAL", asset: "TOKEN", amount: -tokens, signature, idempotencyKey: `refund:${signature}:token`, memo: "returned to creator" },
        { campaignId: c.id, type: "NETWORK_FEE", asset: "SOL", amount: -fee, signature, idempotencyKey: `fee:${signature}` },
        { campaignId: c.id, type: "ADJUSTMENT", asset: "SOL", amount: rentEffect, signature, idempotencyKey: `refund:${signature}:rent`, memo: "token account rent: reclaimed from the vault's account, less rent for the creator's" },
      ]);
      await db.blockchainTransaction.update({ where: { signature }, data: { status: "CONFIRMED", slot: BigInt(facts.slot), blockTime, feeLamports: fee, confirmedAt: now } });
      await db.campaignVault.update({ where: { campaignId: c.id }, data: { confirmedBalanceLamports: post, balanceObservedAt: now } });
      await writeAudit(db, {
        actorWallet: null,
        actorRole: "SYSTEM",
        action: "CAMPAIGN_REFUNDED",
        targetType: "Campaign",
        targetId: c.id,
        after: { signature, creator: c.creatorWallet, lamports: lamports.toString(), tokens: tokens.toString(), trigger: this.options.trigger },
      });
    });

    this.lamports += lamports;
    this.tokens += tokens;
    this.signatures.push(signature);
    await ctx.events.publish({ type: "refund.confirmed", campaignId: c.id, mint: c.mint, symbol: c.token.symbol, signature, amount: lamports.toString(), amountKind: "LAMPORTS", data: { tokens: tokens.toString() } });
    await ctx.checkpoint?.("refund:settled");
    return { status: "CONFIRMED", lamports, tokens };
  }
}
