import { formatUnits } from "@holderflow/core";

/** Trims a decimal string to at most `max` fractional digits without rounding through floats. */
function trim(decimal: string, max: number): string {
  const [whole = "0", fraction = ""] = decimal.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cut = fraction.slice(0, max).replace(/0+$/, "");
  return cut ? `${grouped}.${cut}` : grouped;
}

export const fmtSol = (lamports: string | null | undefined, max = 4): string => (lamports === null || lamports === undefined ? "—" : `${trim(formatUnits(BigInt(lamports), 9), max)} SOL`);

export const fmtToken = (units: string | null | undefined, decimals: number, max = 2): string => (units === null || units === undefined ? "—" : trim(formatUnits(BigInt(units.split(".")[0] ?? "0"), decimals), max));

export const fmtBps = (bps: string | number | null | undefined): string => {
  if (bps === null || bps === undefined) return "—";
  const n = BigInt(bps);
  return `${n / 100n}.${(n % 100n).toString().padStart(2, "0").replace(/0+$/, "")}%`.replace(/\.%$/, "%");
};

export const fmtUsdMicros = (micros: string | null | undefined): string => (micros === null || micros === undefined ? "—" : `$${trim(formatUnits(BigInt(micros), 6), 2)}`);

export const fmtCount = (n: number | null | undefined): string => (n === null || n === undefined ? "—" : n.toLocaleString("en-US"));

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const seconds = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

export const fmtDate = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—");

/** What a campaign state is called where vaults buy, lock and burn. Unknown states fall back to the badge's own wording. */
export const IGLOO_STATE: Record<string, string> = {
  AWAITING_FUNDS: "Gathering snow",
  READY: "Ready to build",
  QUOTING: "Building",
  PURCHASING: "Building",
  PURCHASE_CONFIRMED: "Building",
  SELECTING_RECIPIENTS: "Sealing",
  DISTRIBUTING: "Sealing",
  RECONCILING: "Sealing",
  COMPLETED: "Under construction",
  PAUSED: "Paused",
  FAILED: "Needs attention",
  CLOSED: "Closed",
};

/** The same, for a card: a coin that has not bought anything yet is still on its foundation. */
export const iglooState = (state: string, blocks: number): string => (blocks === 0 && (state === "AWAITING_FUNDS" || state === "READY") ? "Foundation" : (IGLOO_STATE[state] ?? state.charAt(0) + state.slice(1).toLowerCase().replace(/_/g, " ")));

export const EVENT_LABEL: Record<string, string> = {
  "campaign.registered": "Campaign registered",
  "deposit.confirmed": "SOL received",
  "swap.confirmed": "Token purchase confirmed",
  "distribution.confirmed": "Distribution completed",
  "burn.confirmed": "Tokens burned",
  "refund.confirmed": "Returned to creator",
  "round.completed": "Round completed",
  "round.started": "Round started",
};
