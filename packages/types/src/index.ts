import { CAMPAIGN_STATES } from "@holderflow/core";
import { z } from "zod";

/** Shape check only; real validation happens server-side with PublicKey. */
export const SolanaAddress = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "Not a base58 Solana address");
export const SolAmount = z.string().regex(/^\d+(\.\d{1,9})?$/, "Decimal SOL amount with at most 9 decimals");
export const CampaignStateSchema = z.enum(CAMPAIGN_STATES);

export const CursorQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type CursorQuery = z.infer<typeof CursorQuery>;

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export const EligibilityRulesInput = z.object({
  minTransactionCount: z.number().int().min(0).max(100_000).default(5),
  minWalletAgeDays: z.number().int().min(0).max(3650).default(14),
  activeWithinDays: z.number().int().min(0).max(3650).default(90),
});

export const CampaignSettingsInput = z
  .object({
    feeAllocationBps: z.number().int().min(1).max(10_000),
    minRoundSol: SolAmount,
    minValuePerRecipientSol: SolAmount,
    maxRecipientsPerRound: z.number().int().min(1).max(5_000),
    maxRoundSol: SolAmount,
    /** Rolling 24-hour limit; null = no daily limit. */
    maxDailySol: SolAmount.nullable().default(null),
    maxPriceImpactBps: z.number().int().min(1).max(5_000),
    slippageBps: z.number().int().min(1).max(5_000),
    /** Delivery cost may be at most this share of delivered value. 10000 = cost ≤ value. */
    maxCostToValueBps: z.number().int().min(100).max(1_000_000).default(10_000),
    intervalSeconds: z.number().int().min(60).max(30 * 86_400),
    eligibility: EligibilityRulesInput,
    startAt: z.iso.datetime().nullable().default(null),
    stopAt: z.iso.datetime().nullable().default(null),
    /** Stop automatically once this much SOL has been spent in total. */
    stopAfterTotalSol: SolAmount.nullable().default(null),
  })
  .refine((s) => !s.startAt || !s.stopAt || s.startAt < s.stopAt, { message: "stopAt must be after startAt" });
export type CampaignSettingsInput = z.infer<typeof CampaignSettingsInput>;

export const DEFAULT_CAMPAIGN_SETTINGS: CampaignSettingsInput = {
  feeAllocationBps: 5_000,
  minRoundSol: "0.05",
  minValuePerRecipientSol: "0.002",
  maxRecipientsPerRound: 100,
  maxRoundSol: "0.5",
  maxDailySol: null,
  maxPriceImpactBps: 300,
  slippageBps: 150,
  maxCostToValueBps: 10_000,
  intervalSeconds: 900,
  eligibility: { minTransactionCount: 5, minWalletAgeDays: 14, activeWithinDays: 90 },
  startAt: null,
  stopAt: null,
  stopAfterTotalSol: null,
};

export const AUTH_ACTIONS = ["SIGN_IN", "REGISTER_CAMPAIGN", "ENROLL_RECIPIENT", "OPT_OUT_RECIPIENT", "ADMIN_SIGN_IN"] as const;
export type AuthAction = (typeof AUTH_ACTIONS)[number];

export const ChallengeRequest = z.object({
  address: SolanaAddress,
  action: z.enum(AUTH_ACTIONS),
  /** Mint the action refers to (REGISTER_CAMPAIGN) — bound into the signed message. */
  resource: z.string().max(100).optional(),
});

export const VerifyRequest = z.object({
  address: SolanaAddress,
  message: z.string().min(1).max(2_000),
  /** base58-encoded ed25519 signature over the UTF-8 message bytes. */
  signature: z.string().min(64).max(128),
});

export const CreateCampaignRequest = z.object({
  mint: SolanaAddress,
  settings: CampaignSettingsInput,
  acceptedRiskDisclosureVersion: z.string().min(1).max(20),
});

export const LaunchValidateRequest = z.object({
  name: z.string().trim().min(1).max(32),
  symbol: z.string().trim().min(1).max(13),
  description: z.string().trim().max(1_000).default(""),
  website: z.url().max(200).optional(),
  twitter: z.url().max(200).optional(),
  telegram: z.url().max(200).optional(),
  creator: SolanaAddress,
});

export const REALTIME_EVENTS = [
  "campaign.registered",
  "campaign.updated",
  "campaign.paused",
  "deposit.confirmed",
  "swap.confirmed",
  "round.started",
  "round.progress",
  "round.completed",
  "distribution.confirmed",
  "burn.confirmed",
  "refund.confirmed",
  "analytics.updated",
  "system.status",
] as const;
export type RealtimeEventType = (typeof REALTIME_EVENTS)[number];

export interface RealtimeEvent {
  /** Monotonic sequence number assigned by the broadcaster (Redis INCR). */
  seq: number;
  type: RealtimeEventType;
  at: string;
  campaignId?: string;
  mint?: string;
  symbol?: string | null;
  /** Confirmed transaction signature, when the event corresponds to one. */
  signature?: string;
  /** Lamports or token base units as decimal strings; never floats. */
  amount?: string;
  amountKind?: "LAMPORTS" | "TOKEN_BASE_UNITS";
  data?: Record<string, string | number | boolean | null>;
}

export const REALTIME_CHANNEL = "hf:events";
export const REALTIME_SEQ_KEY = "hf:events:seq";
export const REALTIME_BACKLOG_KEY = "hf:events:backlog";

export const QUEUES = {
  deposits: "hf-deposits",
  rounds: "hf-rounds",
  refunds: "hf-refunds",
  reconcile: "hf-reconcile",
  analytics: "hf-analytics",
} as const;

export interface VerifySignatureJob {
  signature: string;
  /** Where the hint came from; the indexer always re-reads the transaction from RPC. */
  hint: "HELIUS_WEBHOOK" | "RPC_POLL" | "MANUAL";
}
export interface RoundJob {
  campaignId: string;
  trigger: "DEPOSIT" | "SCHEDULE" | "RECOVERY" | "MANUAL";
}

export interface RefundJob {
  campaignId: string;
  trigger: "CLOSE" | "SCHEDULE" | "MANUAL";
}

export const RISK_DISCLOSURE_VERSION = "2026-11-28";
export * from "./residents";
