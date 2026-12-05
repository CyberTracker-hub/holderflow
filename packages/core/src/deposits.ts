export type DepositSource = "VERIFIED_CREATOR_FEE" | "DIRECT_DEPOSIT" | "UNCLASSIFIED";

export interface DepositFacts {
  /** Net lamport change of the vault account in this transaction (post − pre). */
  vaultLamportDelta: bigint;
  /** True when the transaction failed on-chain. */
  failed: boolean;
  /**
   * True when the transaction contains Pump's permissionless `distribute_creator_fees`
   * (or `_v2`) instruction for the campaign's own mint, with the vault among the paid
   * shareholders. Determined by the indexer from instruction discriminators and accounts.
   */
  hasCreatorFeeDistributionForMint: boolean;
  /** Sender of a plain System Program transfer into the vault, when there is exactly one. */
  systemTransferSource: string | null;
  /** True when the vault itself signed the transaction (i.e. it is one of our own). */
  vaultIsSigner: boolean;
}

export interface DepositClassification {
  isDeposit: boolean;
  source: DepositSource;
  sourceWallet: string | null;
  amountLamports: bigint;
}

/**
 * Classifies an inbound lamport movement. Only a Pump creator-fee distribution for the
 * registered mint counts as a verified creator fee; everything else is reported as a
 * direct deposit or left unclassified. Classification never changes how funds are used —
 * it exists so that dashboards do not present arbitrary top-ups as creator fees.
 */
export function classifyDeposit(facts: DepositFacts): DepositClassification {
  const none: DepositClassification = { isDeposit: false, source: "UNCLASSIFIED", sourceWallet: null, amountLamports: 0n };
  if (facts.failed || facts.vaultLamportDelta <= 0n || facts.vaultIsSigner) return none;
  if (facts.hasCreatorFeeDistributionForMint) {
    return { isDeposit: true, source: "VERIFIED_CREATOR_FEE", sourceWallet: null, amountLamports: facts.vaultLamportDelta };
  }
  if (facts.systemTransferSource) {
    return {
      isDeposit: true,
      source: "DIRECT_DEPOSIT",
      sourceWallet: facts.systemTransferSource,
      amountLamports: facts.vaultLamportDelta,
    };
  }
  return { isDeposit: true, source: "UNCLASSIFIED", sourceWallet: null, amountLamports: facts.vaultLamportDelta };
}
