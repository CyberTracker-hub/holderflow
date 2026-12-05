export const CAMPAIGN_STATES = [
  "DRAFT",
  "VERIFYING",
  "AWAITING_FUNDS",
  "READY",
  "QUOTING",
  "PURCHASING",
  "PURCHASE_CONFIRMED",
  "SELECTING_RECIPIENTS",
  "DISTRIBUTING",
  "RECONCILING",
  "COMPLETED",
  "PAUSED",
  "FAILED",
  "CLOSED",
] as const;

export type CampaignState = (typeof CAMPAIGN_STATES)[number];

/**
 * Allowed transitions. Pausing is only possible at round boundaries: a round that
 * has broadcast a purchase always runs through RECONCILING so that no funds are
 * left unaccounted for.
 */
const TRANSITIONS: Record<CampaignState, readonly CampaignState[]> = {
  DRAFT: ["VERIFYING", "CLOSED"],
  VERIFYING: ["AWAITING_FUNDS", "DRAFT", "FAILED"],
  AWAITING_FUNDS: ["READY", "PAUSED", "CLOSED"],
  READY: ["QUOTING", "AWAITING_FUNDS", "PAUSED", "CLOSED"],
  QUOTING: ["PURCHASING", "READY", "AWAITING_FUNDS", "PAUSED", "FAILED"],
  PURCHASING: ["PURCHASE_CONFIRMED", "RECONCILING", "READY", "FAILED"],
  PURCHASE_CONFIRMED: ["SELECTING_RECIPIENTS", "RECONCILING", "FAILED"],
  SELECTING_RECIPIENTS: ["DISTRIBUTING", "RECONCILING", "FAILED"],
  DISTRIBUTING: ["RECONCILING", "FAILED"],
  RECONCILING: ["COMPLETED", "DISTRIBUTING", "FAILED"],
  COMPLETED: ["AWAITING_FUNDS", "READY", "PAUSED", "CLOSED"],
  PAUSED: ["AWAITING_FUNDS", "READY", "CLOSED"],
  FAILED: ["RECONCILING", "AWAITING_FUNDS", "READY", "PAUSED", "CLOSED"],
  CLOSED: [],
};

export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: CampaignState,
    public readonly to: CampaignState,
  ) {
    super(`Invalid campaign transition ${from} → ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export const canTransition = (from: CampaignState, to: CampaignState): boolean => TRANSITIONS[from].includes(to);

export function assertTransition(from: CampaignState, to: CampaignState): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}

export const allowedTransitions = (from: CampaignState): readonly CampaignState[] => TRANSITIONS[from];

/** States in which a creator or operator pause takes effect immediately. */
export const PAUSABLE_STATES: readonly CampaignState[] = ["AWAITING_FUNDS", "READY", "QUOTING", "COMPLETED", "FAILED"];

/** States in which a round holds the campaign's execution lock. */
export const IN_FLIGHT_STATES: readonly CampaignState[] = [
  "QUOTING",
  "PURCHASING",
  "PURCHASE_CONFIRMED",
  "SELECTING_RECIPIENTS",
  "DISTRIBUTING",
  "RECONCILING",
];

export type RecoveryAction =
  | "NONE"
  | "RESTART_QUOTE" // nothing was broadcast; safe to start over
  | "RECONCILE_PURCHASE" // a purchase may have been broadcast; look up its signature first
  | "RESUME_SELECTION" // purchase settled; continue with recipient selection
  | "RECONCILE_DISTRIBUTION"; // transfers may have been broadcast; verify per recipient

/** What a worker must do when it finds a campaign in this state after a crash or restart. */
export function recoveryActionFor(state: CampaignState): RecoveryAction {
  switch (state) {
    case "QUOTING":
      return "RESTART_QUOTE";
    case "PURCHASING":
      return "RECONCILE_PURCHASE";
    case "PURCHASE_CONFIRMED":
    case "SELECTING_RECIPIENTS":
      return "RESUME_SELECTION";
    case "DISTRIBUTING":
    case "RECONCILING":
      return "RECONCILE_DISTRIBUTION";
    default:
      return "NONE";
  }
}
