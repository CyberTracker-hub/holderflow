import { classifyWalletAccounts, readTokenBalances } from "@holderflow/blockchain";
import { evaluateEligibility, type EligibilityRules, type ExclusionReason } from "@holderflow/core";
import { isOnCurveAddress } from "@holderflow/security";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { EngineContext } from "./context";

export interface EligibleSet {
  takenAt: string;
  candidatesExamined: number;
  eligible: string[];
  /** How many candidates were excluded for each reason (a candidate can count under several). */
  excluded: Partial<Record<ExclusionReason, number>>;
}

export type HolderExclusion = "NOT_A_WALLET" | "CREATOR" | "VAULT" | "OPTED_OUT" | "DENYLISTED";

/** Snapshot for a round that pays holders. `eligible` is ordered largest balance first. */
export interface HolderSet extends Omit<EligibleSet, "excluded"> {
  mode: "HOLDERS";
  excluded: Partial<Record<HolderExclusion, number>>;
  /**
   * The largest holders (at most the campaign's recipients-per-round), with their balances.
   * `hasTokenAccount` is false when the wallet holds the token somewhere other than its
   * standard token account, which the vault would then have to pay rent to create.
   */
  holders: Array<{ wallet: string; balance: string; hasTokenAccount: boolean }>;
}

export interface CampaignForHolders {
  mint: string;
  tokenProgramId: string;
  creatorWallet: string;
  /** Keep at most this many holders in the snapshot. */
  keep: number;
}

/**
 * Wallets whose most recent word to the site is a signed opt-out: they have a signed opt-out
 * on record and have not enrolled again after it.
 */
export async function optedOutWallets(ctx: EngineContext, wallets: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < wallets.length; i += 5_000) {
    const rows = await ctx.db.walletConsent.findMany({
      where: { walletAddress: { in: wallets.slice(i, i + 5_000) } },
      select: { walletAddress: true, grantedAt: true, revokedAt: true, revokeSignature: true },
    });
    const lastOptOut = new Map<string, number>();
    const lastGrant = new Map<string, number>();
    for (const row of rows) {
      if (row.revokeSignature && row.revokedAt) lastOptOut.set(row.walletAddress, Math.max(lastOptOut.get(row.walletAddress) ?? 0, row.revokedAt.getTime()));
      lastGrant.set(row.walletAddress, Math.max(lastGrant.get(row.walletAddress) ?? 0, row.grantedAt.getTime()));
    }
    for (const [wallet, at] of lastOptOut) if ((lastGrant.get(wallet) ?? 0) <= at) out.add(wallet);
  }
  return out;
}

/**
 * Builds the snapshot for a round that pays holders: everyone holding the token right now,
 * read from chain, except addresses that are not ordinary wallets (the bonding curve, pools
 * and other program addresses), the coin's creator, campaign vaults, and wallets that opted
 * out or are denylisted. Nothing about who controls a wallet is looked up or inferred.
 */
export async function buildHolderSet(ctx: EngineContext, campaign: CampaignForHolders): Promise<HolderSet> {
  const now = ctx.now();
  const mint = new PublicKey(campaign.mint);
  const tokenProgram = new PublicKey(campaign.tokenProgramId);
  const holdings = await ctx.reader.getTokenHoldings(mint, tokenProgram);

  const balances = new Map<string, bigint>();
  const accountsOf = new Map<string, Set<string>>();
  for (const holding of holdings) {
    accountsOf.set(holding.owner, (accountsOf.get(holding.owner) ?? new Set()).add(holding.account));
    if (holding.amount > 0n) balances.set(holding.owner, (balances.get(holding.owner) ?? 0n) + holding.amount);
  }

  const excluded: Partial<Record<HolderExclusion, number>> = {};
  const drop = (reason: HolderExclusion) => void (excluded[reason] = (excluded[reason] ?? 0) + 1);
  const owners = [...balances.keys()];
  const [vaults, optedOut, denied] = await Promise.all([
    ctx.db.campaignVault.findMany({ select: { address: true } }),
    optedOutWallets(ctx, owners),
    ctx.db.wallet.findMany({ where: { OR: [{ denylisted: true }, { underReview: true }] }, select: { address: true } }),
  ]);
  const vaultSet = new Set(vaults.map((v) => v.address));
  const deniedSet = new Set(denied.map((w) => w.address));

  const kept: Array<{ wallet: string; balance: bigint }> = [];
  for (const [wallet, balance] of balances) {
    if (!isOnCurveAddress(wallet)) drop("NOT_A_WALLET");
    else if (wallet === campaign.creatorWallet) drop("CREATOR");
    else if (vaultSet.has(wallet)) drop("VAULT");
    else if (optedOut.has(wallet)) drop("OPTED_OUT");
    else if (deniedSet.has(wallet)) drop("DENYLISTED");
    else kept.push({ wallet, balance });
  }
  kept.sort((a, b) => (a.balance === b.balance ? (a.wallet < b.wallet ? -1 : 1) : a.balance > b.balance ? -1 : 1));

  const hasTokenAccount = (wallet: string) => accountsOf.get(wallet)?.has(getAssociatedTokenAddressSync(mint, new PublicKey(wallet), false, tokenProgram).toBase58()) === true;
  const top = kept.slice(0, Math.max(1, campaign.keep));
  return {
    mode: "HOLDERS",
    takenAt: now.toISOString(),
    candidatesExamined: owners.length,
    eligible: top.map((holder) => holder.wallet),
    excluded,
    holders: top.map((holder) => ({ wallet: holder.wallet, balance: holder.balance.toString(), hasTokenAccount: hasTokenAccount(holder.wallet) })),
  };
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
