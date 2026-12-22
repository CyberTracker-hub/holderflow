import { classifyDeposit, type DepositClassification } from "@holderflow/core";
import { SystemProgram } from "@solana/web3.js";
import { CREATOR_FEE_DISTRIBUTION_INSTRUCTIONS, PROGRAM_IDS } from "./constants";
import type { TxFacts } from "./reader";

const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

const startsWith = (data: Uint8Array, prefix: readonly number[]) => prefix.every((byte, i) => data[i] === byte);

/** Derives deposit facts for `vault` from a landed transaction and classifies the inflow. */
export function classifyVaultDeposit(tx: TxFacts, vault: string, mint: string): DepositClassification & { slot: number; blockTime: number | null } {
  const index = tx.accountKeys.indexOf(vault);
  const delta = index === -1 ? 0n : (tx.postBalances[index] ?? 0n) - (tx.preBalances[index] ?? 0n);

  const hasCreatorFeeDistributionForMint = tx.instructions.some((ix) => {
    if (ix.programId !== PROGRAM_IDS.PUMP) return false;
    const match = CREATOR_FEE_DISTRIBUTION_INSTRUCTIONS.find((d) => startsWith(ix.data, d.discriminator));
    // The instruction must be for this campaign's mint and must reference the vault as a paid shareholder.
    return Boolean(match && ix.accounts[match.mintAccountIndex] === mint && ix.accounts.includes(vault));
  });

  const transfers = tx.instructions.filter(
    (ix) =>
      ix.programId === SystemProgram.programId.toBase58() &&
      ix.data.length === 12 &&
      new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength).getUint32(0, true) === 2 &&
      ix.accounts[1] === vault,
  );
  const sources = new Set(transfers.map((ix) => ix.accounts[0] ?? ""));

  const classification = classifyDeposit({
    vaultLamportDelta: delta,
    failed: tx.err !== null,
    hasCreatorFeeDistributionForMint,
    systemTransferSource: sources.size === 1 ? [...sources][0]! : null,
    vaultIsSigner: tx.signers.includes(vault),
  });
  return { ...classification, slot: tx.slot, blockTime: tx.blockTime };
}

/** A pair token that arrived in a vault in one transaction. */
export interface QuoteDeposit {
  mint: string;
  /** Base units of `mint` the vault's token accounts gained, summed over its accounts of that mint. */
  amount: bigint;
  /** VERIFIED_CREATOR_FEE when the transaction pays out this campaign's own creator fees; otherwise UNCLASSIFIED. */
  source: "VERIFIED_CREATOR_FEE" | "UNCLASSIFIED";
}

/**
 * What a landed transaction added to a vault in tokens other than SOL and other than the
 * campaign's own coin, read from the transaction's own before-and-after token balances.
 * A failed transaction added nothing. Wrapped SOL is not a pair token: it is SOL.
 */
export function classifyVaultQuoteDeposits(tx: TxFacts, vault: string, campaignMint: string): QuoteDeposit[] {
  if (tx.err !== null) return [];
  const gained = new Map<string, bigint>();
  const accounts = new Set<string>();
  for (const post of tx.postTokenBalances) {
    if (post.owner !== vault || post.mint === campaignMint || post.mint === WRAPPED_SOL_MINT) continue;
    const before = tx.preTokenBalances.find((pre) => pre.account === post.account)?.amount ?? 0n;
    gained.set(post.mint, (gained.get(post.mint) ?? 0n) + post.amount - before);
    accounts.add(post.account);
  }
  const paysOutThisCoin = tx.instructions.some((ix) => {
    if (ix.programId !== PROGRAM_IDS.PUMP) return false;
    const match = CREATOR_FEE_DISTRIBUTION_INSTRUCTIONS.find((d) => startsWith(ix.data, d.discriminator));
    return Boolean(match && ix.accounts[match.mintAccountIndex] === campaignMint && ix.accounts.some((a) => a === vault || accounts.has(a)));
  });
  return [...gained.entries()].filter(([, amount]) => amount > 0n).map(([mint, amount]) => ({ mint, amount, source: paysOutThisCoin ? ("VERIFIED_CREATOR_FEE" as const) : ("UNCLASSIFIED" as const) }));
}
