import { classifyDeposit, type DepositClassification } from "@holderflow/core";
import { SystemProgram } from "@solana/web3.js";
import { CREATOR_FEE_DISTRIBUTION_INSTRUCTIONS, PROGRAM_IDS } from "./constants";
import type { TxFacts } from "./reader";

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
