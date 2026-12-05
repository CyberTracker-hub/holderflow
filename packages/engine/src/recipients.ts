import { classifyWalletAccounts, readTokenBalances } from "@holderflow/blockchain";
import { EXCLUSION_REASONS, evaluateEligibility, type ExclusionReason } from "@holderflow/core";
import { PublicKey } from "@solana/web3.js";
import type { EngineContext } from "./context";
import { refreshWalletActivity } from "./eligibility";

/** Enrollment lapses unless renewed, so the network never keeps sending to abandoned wallets. */
export const ENROLLMENT_TTL_DAYS = 180;

export interface ConsentProof {
  address: string;
  /** The exact challenge text the wallet signed, kept as the consent record. */
  signedMessage: string;
  signature: string;
}

/** Records opt-in consent proven by a signed ENROLL_RECIPIENT challenge. */
export async function enrollRecipient(ctx: EngineContext, proof: ConsentProof): Promise<{ expiresAt: Date }> {
  const now = ctx.now();
  const expiresAt = new Date(now.getTime() + ENROLLMENT_TTL_DAYS * 86_400_000);
  await ctx.db.$transaction(async (db) => {
    await db.wallet.upsert({ where: { address: proof.address }, create: { address: proof.address }, update: {} });
    await db.walletConsent.updateMany({ where: { walletAddress: proof.address, status: "ACTIVE" }, data: { status: "REVOKED", revokedAt: now, revokeMessage: "superseded by renewal" } });
    await db.walletConsent.create({ data: { walletAddress: proof.address, signedMessage: proof.signedMessage, signature: proof.signature, grantedAt: now, expiresAt } });
  });
  // Best effort: eligibility simply stays unverified until these succeed.
  try {
    const [plain] = [...(await classifyWalletAccounts(ctx.reader, [proof.address])).values()];
    await ctx.db.wallet.update({ where: { address: proof.address }, data: { isPlainWallet: plain ?? null, accountCheckedAt: now } });
    await refreshWalletActivity(ctx, proof.address);
  } catch (error) {
    ctx.logger.warn({ address: proof.address, error: String(error) }, "post-enrollment wallet refresh failed");
  }
  return { expiresAt };
}

/** Records an opt-out proven by a signed OPT_OUT_RECIPIENT challenge. Takes effect immediately. */
export async function optOutRecipient(ctx: EngineContext, proof: ConsentProof): Promise<{ revoked: number }> {
  const result = await ctx.db.walletConsent.updateMany({
    where: { walletAddress: proof.address, status: "ACTIVE" },
    data: { status: "REVOKED", revokedAt: ctx.now(), revokeMessage: proof.signedMessage, revokeSignature: proof.signature },
  });
  return { revoked: result.count };
}

export interface WalletEligibility {
  address: string;
  enrolled: boolean;
  enrollmentExpiresAt: string | null;
  campaigns: Array<{ campaignId: string; mint: string; symbol: string | null; eligible: boolean; reasons: Array<{ code: ExclusionReason; message: string }> }>;
}

/** Transparent eligibility: for each active campaign, whether this wallet qualifies and exactly why not. */
export async function walletEligibility(ctx: EngineContext, address: string, campaignLimit = 25): Promise<WalletEligibility> {
  const now = ctx.now();
  const [wallet, consent, campaigns, received, vault] = await Promise.all([
    ctx.db.wallet.findUnique({ where: { address } }),
    ctx.db.walletConsent.findFirst({ where: { walletAddress: address, status: "ACTIVE" }, orderBy: { grantedAt: "desc" } }),
    ctx.db.campaign.findMany({ where: { state: { in: ["AWAITING_FUNDS", "READY", "COMPLETED"] } }, include: { settings: true, token: true }, orderBy: { createdAt: "desc" }, take: campaignLimit }),
    ctx.db.distributionRecipient.findMany({ where: { wallet: address }, select: { campaignId: true } }),
    ctx.db.campaignVault.findUnique({ where: { address } }),
  ]);
  const receivedFrom = new Set(received.map((r) => r.campaignId));
  const out: WalletEligibility["campaigns"] = [];

  for (const campaign of campaigns) {
    if (!campaign.settings) continue;
    let balance: bigint | null = null;
    try {
      balance = (await readTokenBalances(ctx.reader, new PublicKey(campaign.mint), new PublicKey(campaign.token.tokenProgram), [address])).get(address) ?? null;
    } catch {
      balance = null;
    }
    const decision = evaluateEligibility(
      {
        wallet: address,
        enrolled: Boolean(consent),
        consentRevoked: false,
        enrollmentExpiresAt: consent?.expiresAt ?? null,
        tokenBalance: balance,
        alreadyReceived: receivedFrom.has(campaign.id),
        isVaultOrTreasury: Boolean(vault),
        isPlainWallet: wallet?.isPlainWallet === true,
        denylisted: wallet?.denylisted ?? false,
        underReview: wallet?.underReview ?? false,
        observedTransactionCount: wallet?.observedTxCount ?? 0,
        firstSeenAt: wallet?.firstSeenAt ?? null,
        lastActiveAt: wallet?.lastActiveAt ?? null,
      },
      { minTransactionCount: campaign.settings.minTransactionCount, minWalletAgeDays: campaign.settings.minWalletAgeDays, activeWithinDays: campaign.settings.activeWithinDays },
      now,
    );
    out.push({
      campaignId: campaign.id,
      mint: campaign.mint,
      symbol: campaign.token.symbol,
      eligible: decision.eligible,
      reasons: decision.reasons.map((code) => ({ code, message: EXCLUSION_REASONS[code] })),
    });
  }

  return { address, enrolled: Boolean(consent) && consent!.expiresAt > now, enrollmentExpiresAt: consent?.expiresAt.toISOString() ?? null, campaigns: out };
}
