import { classifyWalletAccounts, readTokenBalances } from "@holderflow/blockchain";
import { evaluateEligibility, type EligibilityRules, type ExclusionReason } from "@holderflow/core";
import { PublicKey } from "@solana/web3.js";
import type { EngineContext } from "./context";

export interface EligibleSet {
  takenAt: string;
  candidatesExamined: number;
  eligible: string[];
  /** How many candidates were excluded for each reason (a candidate can count under several). */
  excluded: Partial<Record<ExclusionReason, number>>;
}

export interface CampaignForEligibility {
  id: string;
  mint: string;
  tokenProgramId: string;
  rules: EligibilityRules;
}

/**
 * Builds the eligibility snapshot for a round. Candidates are exclusively wallets that
 * opted in (active, unexpired consent). Balances and account types are read from chain
 * at snapshot time; anything that cannot be verified is excluded.
 */
export async function buildEligibleSet(ctx: EngineContext, campaign: CampaignForEligibility): Promise<EligibleSet> {
  const now = ctx.now();
  const consents = await ctx.db.walletConsent.findMany({
    where: { status: "ACTIVE", expiresAt: { gt: now } },
    orderBy: { grantedAt: "asc" },
    take: ctx.limits.maxCandidatesPerRound,
    include: { wallet: true },
  });
  const byWallet = new Map(consents.map((c) => [c.walletAddress, c]));
  const wallets = [...byWallet.keys()];

  const [alreadyReceived, vaults] = await Promise.all([
    ctx.db.distributionRecipient.findMany({ where: { campaignId: campaign.id, wallet: { in: wallets } }, select: { wallet: true } }),
    ctx.db.campaignVault.findMany({ where: { address: { in: wallets } }, select: { address: true } }),
  ]);
  const received = new Set(alreadyReceived.map((r) => r.wallet));
  const vaultSet = new Set(vaults.map((v) => v.address));

  const mint = new PublicKey(campaign.mint);
  const tokenProgram = new PublicKey(campaign.tokenProgramId);
  let balances: Map<string, bigint> | null = null;
  try {
    balances = await readTokenBalances(ctx.reader, mint, tokenProgram, wallets);
  } catch (error) {
    ctx.logger.warn({ campaignId: campaign.id, error: String(error) }, "balance read failed; all candidates excluded for this round");
  }

  // Account type is cached per wallet and refreshed weekly.
  const stale = wallets.filter((w) => {
    const checked = byWallet.get(w)!.wallet.accountCheckedAt;
    return !checked || now.getTime() - checked.getTime() > 7 * 86_400_000;
  });
  const plain = new Map<string, boolean | null>(wallets.map((w) => [w, byWallet.get(w)!.wallet.isPlainWallet]));
  if (stale.length) {
    try {
      const fresh = await classifyWalletAccounts(ctx.reader, stale);
      for (const [wallet, isPlain] of fresh) {
        plain.set(wallet, isPlain);
        await ctx.db.wallet.update({ where: { address: wallet }, data: { isPlainWallet: isPlain, accountCheckedAt: now } });
      }
    } catch (error) {
      ctx.logger.warn({ error: String(error) }, "wallet account classification failed");
    }
  }

  const eligible: string[] = [];
  const excluded: EligibleSet["excluded"] = {};
  for (const address of wallets) {
    const consent = byWallet.get(address)!;
    const decision = evaluateEligibility(
      {
        wallet: address,
        enrolled: true,
        consentRevoked: consent.status !== "ACTIVE",
        enrollmentExpiresAt: consent.expiresAt,
        tokenBalance: balances ? (balances.get(address) ?? null) : null,
        alreadyReceived: received.has(address),
        isVaultOrTreasury: vaultSet.has(address),
        isPlainWallet: plain.get(address) === true,
        denylisted: consent.wallet.denylisted,
        underReview: consent.wallet.underReview,
        observedTransactionCount: consent.wallet.observedTxCount,
        firstSeenAt: consent.wallet.firstSeenAt,
        lastActiveAt: consent.wallet.lastActiveAt,
      },
      campaign.rules,
      now,
    );
    if (decision.eligible) eligible.push(address);
    else for (const reason of decision.reasons) excluded[reason] = (excluded[reason] ?? 0) + 1;
  }

  return { takenAt: now.toISOString(), candidatesExamined: wallets.length, eligible, excluded };
}

/**
 * Refreshes the public activity summary of an ENROLLED wallet from its own signature
 * history. Only wallets that opted in are ever looked up; nothing is inferred about
 * who controls a wallet.
 */
export async function refreshWalletActivity(ctx: EngineContext, address: string, sample = 200): Promise<void> {
  const [signatures, existing] = await Promise.all([
    ctx.reader.getSignaturesForAddress(new PublicKey(address), { limit: sample }),
    ctx.db.wallet.findUnique({ where: { address }, select: { firstSeenAt: true } }),
  ]);
  const times = signatures.map((s) => s.blockTime).filter((t): t is number => t !== null);
  // The sample only covers the newest transactions, so it can only ever move "first seen" earlier.
  const oldest = times.length ? new Date(Math.min(...times) * 1000) : null;
  const firstSeenAt = existing?.firstSeenAt && (!oldest || existing.firstSeenAt < oldest) ? existing.firstSeenAt : oldest;
  await ctx.db.wallet.update({
    where: { address },
    data: { observedTxCount: signatures.length, lastActiveAt: times.length ? new Date(Math.max(...times) * 1000) : null, firstSeenAt },
  });
}
