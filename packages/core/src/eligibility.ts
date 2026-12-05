export const EXCLUSION_REASONS = {
  NOT_ENROLLED: "Wallet has not opted in to receive distributions.",
  CONSENT_REVOKED: "Wallet opted out.",
  ENROLLMENT_EXPIRED: "Enrollment expired and has not been renewed.",
  ALREADY_HOLDS_TOKEN: "Wallet already holds the campaign token.",
  BALANCE_UNVERIFIED: "Current token balance could not be verified on-chain.",
  ALREADY_RECEIVED: "Wallet already received a distribution from this campaign.",
  VAULT_OR_TREASURY: "Wallet is a campaign vault or treasury.",
  NOT_A_PLAIN_WALLET: "Address is a program, PDA, pool or other non-wallet account.",
  DENYLISTED: "Address is on the operator exclusion list (exchange, pool, known program).",
  INSUFFICIENT_ACTIVITY: "Wallet does not meet the campaign's on-chain activity requirement.",
  WALLET_TOO_NEW: "Wallet is newer than the campaign's minimum wallet age.",
  INACTIVE: "Wallet has not been active within the campaign's activity window.",
  UNDER_REVIEW: "Wallet is flagged for manual review.",
} as const;

export type ExclusionReason = keyof typeof EXCLUSION_REASONS;

export interface Candidate {
  wallet: string;
  enrolled: boolean;
  consentRevoked: boolean;
  enrollmentExpiresAt: Date | null;
  /** Token balance in base units read at snapshot time; null when the read failed. */
  tokenBalance: bigint | null;
  alreadyReceived: boolean;
  isVaultOrTreasury: boolean;
  /** True when the address is on the ed25519 curve and its account is owned by the System Program. */
  isPlainWallet: boolean;
  denylisted: boolean;
  underReview: boolean;
  observedTransactionCount: number;
  firstSeenAt: Date | null;
  lastActiveAt: Date | null;
}

export interface EligibilityRules {
  minTransactionCount: number;
  minWalletAgeDays: number;
  /** 0 disables the recency requirement. */
  activeWithinDays: number;
}

export interface EligibilityDecision {
  wallet: string;
  eligible: boolean;
  reasons: ExclusionReason[];
}

const DAY_MS = 86_400_000;

/** Evaluates every rule and returns all exclusion reasons, so decisions can be shown to the wallet owner. */
export function evaluateEligibility(candidate: Candidate, rules: EligibilityRules, now: Date): EligibilityDecision {
  const reasons: ExclusionReason[] = [];

  if (!candidate.enrolled) reasons.push("NOT_ENROLLED");
  if (candidate.consentRevoked) reasons.push("CONSENT_REVOKED");
  if (candidate.enrollmentExpiresAt && candidate.enrollmentExpiresAt.getTime() <= now.getTime()) {
    reasons.push("ENROLLMENT_EXPIRED");
  }
  if (candidate.tokenBalance === null) reasons.push("BALANCE_UNVERIFIED");
  else if (candidate.tokenBalance > 0n) reasons.push("ALREADY_HOLDS_TOKEN");
  if (candidate.alreadyReceived) reasons.push("ALREADY_RECEIVED");
  if (candidate.isVaultOrTreasury) reasons.push("VAULT_OR_TREASURY");
  if (!candidate.isPlainWallet) reasons.push("NOT_A_PLAIN_WALLET");
  if (candidate.denylisted) reasons.push("DENYLISTED");
  if (candidate.underReview) reasons.push("UNDER_REVIEW");
  if (candidate.observedTransactionCount < rules.minTransactionCount) reasons.push("INSUFFICIENT_ACTIVITY");
  if (rules.minWalletAgeDays > 0) {
    const ageOk =
      candidate.firstSeenAt !== null && now.getTime() - candidate.firstSeenAt.getTime() >= rules.minWalletAgeDays * DAY_MS;
    if (!ageOk) reasons.push("WALLET_TOO_NEW");
  }
  if (rules.activeWithinDays > 0) {
    const activeOk =
      candidate.lastActiveAt !== null && now.getTime() - candidate.lastActiveAt.getTime() <= rules.activeWithinDays * DAY_MS;
    if (!activeOk) reasons.push("INACTIVE");
  }

  return { wallet: candidate.wallet, eligible: reasons.length === 0, reasons };
}
