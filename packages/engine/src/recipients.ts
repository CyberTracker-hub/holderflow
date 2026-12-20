import { classifyWalletAccounts, readTokenBalances } from "@holderflow/blockchain";
import { EXCLUSION_REASONS, evaluateEligibility, type ExclusionReason } from "@holderflow/core";
import { PublicKey } from "@solana/web3.js";
import type { EngineContext } from "./context";
import { isOnCurveAddress } from "@holderflow/security";
import { optedOutWallets, refreshWalletActivity } from "./eligibility";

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

/**
 * Records an opt-out proven by a signed OPT_OUT_RECIPIENT challenge. Takes effect immediately.
 * A wallet that never enrolled can opt out too: the signed refusal is stored on its own, and
 * campaigns that pay holders automatically skip the wallet from then on.
 */
export async function optOutRecipient(ctx: EngineContext, proof: ConsentProof): Promise<{ revoked: number }> {
  const now = ctx.now();
  return ctx.db.$transaction(async (db) => {
    const result = await db.walletConsent.updateMany({
      where: { walletAddress: proof.address, status: "ACTIVE" },
      data: { status: "REVOKED", revokedAt: now, revokeMessage: proof.signedMessage, revokeSignature: proof.signature },
    });
    if (result.count === 0) {
      await db.wallet.upsert({ where: { address: proof.address }, create: { address: proof.address }, update: {} });
      await db.walletConsent.create({
        data: { walletAddress: proof.address, status: "REVOKED", signedMessage: proof.signedMessage, signature: proof.signature, grantedAt: now, expiresAt: now, revokedAt: now, revokeMessage: proof.signedMessage, revokeSignature: proof.signature },
      });
    }
    return { revoked: result.count };
  });
}

/** Why a wallet is left out of a campaign that pays holders. */
export const HOLDER_EXCLUSION_REASONS = {
  OPTED_OUT: "Wallet opted out.",
  DOES_NOT_HOLD: "Wallet does not hold this token. Holders are paid automatically, in proportion to what they hold.",
  BALANCE_UNVERIFIED: "Current token balance could not be verified on-chain.",
  CREATOR: "Wallet is the coin's creator, which is never paid by its own campaign.",
  VAULT_OR_TREASURY: "Wallet is a campaign vault or treasury.",
  NOT_A_PLAIN_WALLET: "Address is a program, PDA, pool or other non-wallet account.",
  DENYLISTED: "Address is on the operator exclusion list (exchange, pool, known program).",
  UNDER_REVIEW: "Wallet is flagged for manual review.",
} as const;

export interface WalletEligibility {
  address: string;
  /** How this deployment chooses recipients. */
  mode: "ENROLLED" | "HOLDERS";
  enrolled: boolean;
  enrollmentExpiresAt: string | null;
  /** The wallet's most recent word is a signed opt-out. */
  optedOut: boolean;
  campaigns: Array<{ campaignId: string; mint: string; symbol: string | null; eligible: boolean; reasons: Array<{ code: ExclusionReason | keyof typeof HOLDER_EXCLUSION_REASONS; message: string }> }>;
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
  const optedOut = (await optedOutWallets(ctx, [address])).has(address);
  const mode = ctx.recipientMode === "HOLDERS" ? "HOLDERS" : "ENROLLED";

  for (const campaign of campaigns) {
    if (!campaign.settings) continue;
    let balance: bigint | null = null;
    try {
      balance = (await readTokenBalances(ctx.reader, new PublicKey(campaign.mint), new PublicKey(campaign.token.tokenProgram), [address])).get(address) ?? null;
    } catch {
      balance = null;
    }
    if (mode === "HOLDERS") {
      const codes: Array<keyof typeof HOLDER_EXCLUSION_REASONS> = [];
      if (optedOut) codes.push("OPTED_OUT");
      if (balance === null) codes.push("BALANCE_UNVERIFIED");
      else if (balance === 0n) codes.push("DOES_NOT_HOLD");
      if (address === campaign.creatorWallet) codes.push("CREATOR");
      if (vault) codes.push("VAULT_OR_TREASURY");
      if (!isOnCurveAddress(address)) codes.push("NOT_A_PLAIN_WALLET");
      if (wallet?.denylisted) codes.push("DENYLISTED");
      if (wallet?.underReview) codes.push("UNDER_REVIEW");
      out.push({ campaignId: campaign.id, mint: campaign.mint, symbol: campaign.token.symbol, eligible: codes.length === 0, reasons: codes.map((code) => ({ code, message: HOLDER_EXCLUSION_REASONS[code] })) });
      continue;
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

  return { address, mode, enrolled: Boolean(consent) && consent!.expiresAt > now, enrollmentExpiresAt: consent?.expiresAt.toISOString() ?? null, optedOut, campaigns: out };
}
