import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

export const SELECTION_ALGORITHM = "hf-select-v1";

export interface SelectionInput {
  campaignId: string;
  roundId: string;
  /**
   * Public entropy fixed only after eligibility was snapshotted — the confirmed
   * purchase transaction signature. Neither the operator nor a creator can know it
   * while the eligible set is being assembled.
   */
  entropy: string;
  eligibleWallets: readonly string[];
  count: number;
}

export interface SelectionResult {
  algorithm: typeof SELECTION_ALGORITHM;
  seed: string;
  /** sha256 over the sorted eligible set, so anyone holding the snapshot can check it. */
  eligibleSetHash: string;
  selected: string[];
}

const hashHex = (text: string): string => bytesToHex(sha256(utf8ToBytes(text)));

/**
 * Deterministic, reproducible selection without insider preference.
 *
 *   seed      = sha256("hf-select-v1|campaignId|roundId|entropy")
 *   score(w)  = sha256(seed + "|" + w)
 *   selected  = the `count` wallets with the lowest score (ties broken by address)
 *
 * Anyone with the persisted eligibility snapshot and the purchase signature can
 * recompute the result.
 */
export function selectRecipients(input: SelectionInput): SelectionResult {
  if (!Number.isInteger(input.count) || input.count < 0) throw new Error("count must be a non-negative integer");
  if (!input.entropy) throw new Error("entropy is required");

  const unique = [...new Set(input.eligibleWallets)].sort();
  const seed = hashHex(`${SELECTION_ALGORITHM}|${input.campaignId}|${input.roundId}|${input.entropy}`);
  const eligibleSetHash = hashHex(unique.join("\n"));

  const scored = unique.map((wallet) => ({ wallet, score: hashHex(`${seed}|${wallet}`) }));
  scored.sort((a, b) => (a.score < b.score ? -1 : a.score > b.score ? 1 : a.wallet < b.wallet ? -1 : 1));

  return {
    algorithm: SELECTION_ALGORITHM,
    seed,
    eligibleSetHash,
    selected: scored.slice(0, Math.min(input.count, scored.length)).map((s) => s.wallet),
  };
}
