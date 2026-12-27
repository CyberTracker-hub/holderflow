import { classifySplit, type SplitView } from "./split";

/**
 * DAM Connect: what DAM can do for a token that already exists, decided from what can be read
 * about it and from nothing else. Something that could not be read is never taken as allowed.
 * Reading needs no wallet. Changing anything needs proof of control over the authority the
 * underlying program names, and connecting a wallet is not that proof.
 */

export type ConnectStatus = "READ_ONLY" | "ELIGIBLE" | "UNSUPPORTED";

export interface ConnectEvidence {
  mint: string;
  /** Null: the mint was not found on the network that was searched. */
  network: string | null;
  simulated: boolean;
  name: string | null;
  symbol: string | null;
  /** The program that owns the mint, or null when it could not be read. */
  tokenProgram: string | null;
  /** Token programs DAM's engine handles. */
  supportedTokenPrograms: string[];
  /** Extensions on the mint that change how transfers work (transfer fee, transfer hook…). Null: could not be read. */
  transferExtensions: string[] | null;
  pool: { address: string; program: string; verified: boolean } | null;
  /** Where creator fees come from, or null when the token has no such source DAM can read. */
  feeSource: "PUMP_CREATOR_FEES" | null;
  /** The receivers of the creator fees as read from the chain. Null: not read. */
  shareholders: Array<{ address: string; shareBps: number }> | null;
  /** True once the creator can no longer change the receivers. Null: not read. */
  feeConfigFinal: boolean | null;
  /** Who may still change the fee receivers. Null: nobody, or not read. */
  feeAuthority: string | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  /** The vaults DAM would use, when the token is already known here. */
  ownVault: string | null;
  bigDamVault: string | null;
  /** True when this token already has a dam on this deployment. */
  knownHere: boolean;
}

export interface ConnectFeature {
  name: "Public dam page" | "Explorer and receipts" | "Read API" | "80/20 fee split" | "Buybacks and liquidity" | "Rewards";
  available: boolean;
  reason: string;
}

export interface ConnectResult {
  mint: string;
  status: ConnectStatus;
  label: "Read only" | "Eligible" | "Unsupported";
  reasons: string[];
  split: SplitView | null;
  features: ConnectFeature[];
  /** What changing anything would require. Never satisfied by a wallet connection alone. */
  proofNeeded: string | null;
  /** What turning the engine on would and would not change, stated before anyone signs. */
  consequences: string[];
}

const feature = (name: ConnectFeature["name"], available: boolean, reason: string): ConnectFeature => ({ name, available, reason });

export function classifyConnect(e: ConnectEvidence): ConnectResult {
  const reasons: string[] = [];
  const unsupported = (reason: string): ConnectResult => ({
    mint: e.mint,
    status: "UNSUPPORTED",
    label: "Unsupported",
    reasons: [reason],
    split: null,
    features: [
      feature("Public dam page", false, reason),
      feature("Explorer and receipts", false, reason),
      feature("Read API", false, reason),
      feature("80/20 fee split", false, reason),
      feature("Buybacks and liquidity", false, reason),
      feature("Rewards", false, reason),
    ],
    proofNeeded: null,
    consequences: ["Nothing is changed for this token."],
  });
  if (!e.network) return unsupported("No token with this mint was found on the network that was searched.");
  if (!e.tokenProgram) return unsupported("The token's program could not be read, so nothing about it is assumed.");
  if (!e.supportedTokenPrograms.includes(e.tokenProgram)) return unsupported("The token is owned by a token program DAM's engine does not handle.");
  if (e.transferExtensions === null) return unsupported("The token's transfer rules could not be read, so nothing about them is assumed.");
  if (e.transferExtensions.length > 0) return unsupported(`The token changes how transfers work (${e.transferExtensions.join(", ")}). DAM's accounting assumes that what is sent is what arrives.`);

  const split = e.shareholders ? classifySplit({ shareholders: e.shareholders, final: e.feeConfigFinal === true, ownVault: e.ownVault, bigDamVault: e.bigDamVault, isMainToken: false }) : null;
  const readable = [feature("Public dam page", true, "Built from public data. No wallet and no permission are needed."), feature("Explorer and receipts", true, "Every event DAM can read for this token gets a receipt."), feature("Read API", true, "The same public data, as JSON.")];
  const readOnly = (why: string, extra: string[] = []): ConnectResult => ({
    mint: e.mint,
    status: "READ_ONLY",
    label: "Read only",
    reasons: [why, ...reasons],
    split,
    features: [...readable, feature("80/20 fee split", false, why), feature("Buybacks and liquidity", false, why), feature("Rewards", true, "A reward pot is funded separately and touches no fee, so it does not depend on the fee split.")],
    proofNeeded: null,
    consequences: ["Nothing is changed for this token. Its fee receivers, its authorities and its mint stay exactly as they are.", ...extra],
  });

  if (!e.feeSource) return readOnly("DAM found no creator-fee source for this token that it can read.");
  if (e.shareholders === null || e.feeConfigFinal === null) return readOnly("The token's fee configuration could not be read. That is not treated as permission to change it.");
  if (!e.pool) reasons.push("The token has no verified pool yet. Liquidity would wait for one.");
  else if (!e.pool.verified) reasons.push("A pool was found but could not be verified as the token's own.");

  if (e.feeConfigFinal) {
    if (split?.status === "LOCKED_80_20") {
      return { mint: e.mint, status: "ELIGIBLE", label: "Eligible", reasons: ["The token's creator fees are already locked 80/20 to its own dam and The Big DAM.", ...reasons], split, features: [...readable, feature("80/20 fee split", true, "Already final."), feature("Buybacks and liquidity", true, "The dam's share is used by the engine once it is turned on for this token."), feature("Rewards", true, "Optional, funded separately.")], proofNeeded: null, consequences: ["Nothing about the fee split changes: it is already final.", "No new mint is created."] };
    }
    return readOnly("The token's fee split is final and is not DAM's. A locked split is kept as it is.", ["An incompatible locked split cannot be converted. DAM does not take over anyone's fees."]);
  }
  // Not final: the split could still be written, but only by whoever the program says may write it.
  if (!e.feeAuthority) return readOnly("The fee split is not final, but DAM could not read who may change it. That is not treated as permission.");
  return {
    mint: e.mint,
    status: "ELIGIBLE",
    label: "Eligible",
    reasons: ["The fee split is not final yet, so it can still be set to 80/20.", ...reasons],
    split,
    features: [...readable, feature("80/20 fee split", true, "Can be written and made final by the fee authority."), feature("Buybacks and liquidity", true, "Available once the 80/20 split is final and both receivers are verified."), feature("Rewards", true, "Optional, funded separately.")],
    proofNeeded: `A signature from the fee authority (${e.feeAuthority.slice(0, 4)}…${e.feeAuthority.slice(-4)}) over a message naming this mint and this change. Connecting a wallet is not proof of that.`,
    consequences: ["80% of the creator fees covered by the new agreement would go to this token's dam and 20% to The Big DAM.", "Making the split final cannot be undone, by the creator or by DAM.", "Fees paid out before that are not moved or divided again.", "No new mint is created, and no authority of the token is taken over."],
  };
}
