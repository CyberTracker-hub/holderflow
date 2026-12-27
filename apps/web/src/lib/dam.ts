import { formatUnits } from "@holderflow/core";
import type { BigDamDto, CalendarDayDto, DamDetailDto, DamSummaryDto, EventLineDto, RaceDto, ReceiptDto, ReplayDto, StrategyComparisonDto } from "@holderflow/dam/dto";
import { useQuery } from "@tanstack/react-query";
import { NETWORK, XLAYER_ONLY, api } from "./api";

export type { BigDamDto, CalendarDayDto, DamDetailDto, DamSummaryDto, EventLineDto, RaceDto, ReceiptDto, ReplayDto, StrategyComparisonDto };

export interface DamStatus {
  mode: "demo" | "live";
  network: string;
  simulated: boolean;
  executionEnabled: boolean;
  split: { ownBps: number; bigDamBps: number };
  /** What the next fee lock made on this deployment writes. Differs from `split` only where an operator set another value. */
  newLaunchSplit: { ownBps: number; bigDamBps: number };
  level2: Record<"LOW" | "NORMAL" | "HIGH" | "EXTREME_VOLATILITY", { buybackBps: number; liquidityBps: number; reservoirBps: number }>;
  regime: { referenceOrder: string; enterLowPpm: number; exitLowPpm: number; confirmations: number; windowMinutes: number };
  buyback: { maxImpactPpm: number; maxSlippageBps: number; maxQuoteAgeSeconds: number; maxParts: number; minOrder: string };
  note: string;
  asOf: string;
}

export const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Which environment the API is: the local simulation, or a deployment's own data. Unknown until it answers. */
export function useDamStatus() {
  // An X Layer-only deployment has no Solana API to ask.
  return useQuery({ queryKey: ["dam", "status"], queryFn: () => api<DamStatus>("/v1/dam/status"), staleTime: 60_000, retry: 1, enabled: !XLAYER_ONLY });
}

export const useRiver = (search = "") => useQuery({ queryKey: ["dam", "river", search], queryFn: () => api<{ items: DamSummaryDto[]; total: number; asOf: string }>(`/v1/dam/river${search ? `?search=${encodeURIComponent(search)}` : ""}`), refetchInterval: 30_000, placeholderData: (previous) => previous });
export const useDam = (mint: string) => useQuery({ queryKey: ["dam", "token", mint], queryFn: () => api<DamDetailDto>(`/v1/dam/tokens/${mint}`), refetchInterval: 20_000, enabled: MINT_RE.test(mint) });
export const useActivity = (mint: string) => useQuery({ queryKey: ["dam", "token", mint, "activity"], queryFn: () => api<{ items: EventLineDto[]; total: number }>(`/v1/dam/tokens/${mint}/activity?limit=500`), refetchInterval: 20_000 });
export const useReceipt = (mint: string, id: string) => useQuery({ queryKey: ["dam", "token", mint, "receipt", id], queryFn: () => api<ReceiptDto>(`/v1/dam/tokens/${mint}/receipts/${id}`) });
export const useCalendar = (mint: string) => useQuery({ queryKey: ["dam", "token", mint, "calendar"], queryFn: () => api<{ days: CalendarDayDto[] }>(`/v1/dam/tokens/${mint}/calendar`) });
export const useRace = () => useQuery({ queryKey: ["dam", "race"], queryFn: () => api<RaceDto>("/v1/dam/race"), refetchInterval: 60_000 });
export const useBigDam = () => useQuery({ queryKey: ["dam", "big"], queryFn: () => api<BigDamDto>("/v1/dam/big"), refetchInterval: 30_000 });

/* ─────────────── Figures ─────────────── */

function trim(decimal: string, max: number): string {
  const [whole = "0", fraction = ""] = decimal.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cut = fraction.slice(0, max).replace(/0+$/, "");
  return cut ? `${grouped}.${cut}` : grouped;
}

export interface Unit {
  symbol: string;
  decimals: number;
}

/** An amount in a quote currency with its symbol: "32 SOL". Integer maths; rounded down. */
export const fmtQuote = (units: string | null | undefined, quote: Unit, max = 4): string => (units === null || units === undefined ? "–" : `${trim(formatUnits(BigInt(units), quote.decimals), max)} ${quote.symbol}`);

/** A token amount, compact above a thousand: "8.24M". */
export function fmtTokens(units: string | null | undefined, decimals: number): string {
  if (units === null || units === undefined) return "–";
  const whole = BigInt(units) / 10n ** BigInt(decimals);
  for (const [size, suffix] of [
    [1_000_000_000n, "B"],
    [1_000_000n, "M"],
    [1_000n, "K"],
  ] as const) {
    if (whole >= size) {
      const hundredths = (whole * 100n) / size;
      return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}${suffix}`;
    }
  }
  return trim(formatUnits(BigInt(units), decimals), 2);
}

export const fmtLp = (units: string | null | undefined): string => (units === null || units === undefined ? "–" : `${BigInt(units).toLocaleString("en-US")} LP units`);

export const fmtPct = (bps: number | null | undefined): string => (bps === null || bps === undefined ? "–" : `${bps % 100 === 0 ? bps / 100 : (bps / 100).toFixed(2)}%`);
export const fmtPpmPct = (ppm: number): string => `${(ppm / 10_000).toFixed(2)}%`;

/** An event line's one-line figure. The API sends it as "<unit>:<value>" so the site formats it with the token's own decimals. */
export function fmtSummary(summary: string, ctx: { quote: Unit; decimals: number; symbol: string | null }): string {
  const kind = summary.slice(0, 1);
  const value = summary.slice(2);
  if (kind === "q") return fmtQuote(value, ctx.quote);
  if (kind === "t") return `${fmtTokens(value, ctx.decimals)}${ctx.symbol ? ` $${ctx.symbol}` : ""}`;
  if (kind === "l") return fmtLp(value);
  return value;
}

/** A time in the past as "3h ago". A time a little in the future (the simulation's clock) reads as "just now". */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "–";
  const seconds = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.max(1, Math.floor(seconds / 60))} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86_400);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export const utcStamp = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

export const ticker = (d: { symbol: string | null; name: string | null; mint: string }): string => (d.symbol ? `$${d.symbol}` : (d.name ?? `${d.mint.slice(0, 4)}…${d.mint.slice(-4)}`));
export const shortMint = (mint: string): string => `${mint.slice(0, 4)}…${mint.slice(-4)}`;

export const NETWORK_NAME: Record<string, string> = { simulation: "Simulation", localnet: "Local test chain", devnet: "Solana devnet", "mainnet-beta": "Solana mainnet" };

/** A transaction link, only for a real signature on a real network. A simulated event has no transaction and gets no link. */
export function explorerTx(signature: string | null, network: string): string | null {
  if (!signature || network === "simulation" || network === "localnet") return null;
  return `https://solscan.io/tx/${signature}${network === "mainnet-beta" ? "" : `?cluster=${network}`}`;
}
export function explorerAccount(address: string | null, network: string, simulated: boolean): string | null {
  if (!address || simulated || network === "simulation" || network === "localnet") return null;
  return `https://solscan.io/account/${address}${network === "mainnet-beta" ? "" : `?cluster=${network}`}`;
}

export const LP_STATUS_TEXT: Record<string, string> = {
  NONE: "No liquidity added yet",
  WAITING_FOR_POOL: "Waiting for pool",
  IN_PROGRESS: "Deposit in progress",
  LIQUIDITY_ADDED: "Liquidity added, not locked",
  LOCK_PENDING: "Lock pending",
  LOCK_UNVERIFIED: "Lock unverified",
  LOCKED: "Locked",
};

export const STAGE_TEXT: Record<string, string> = { TOKEN_CREATED: "Token created", FEE_SETUP_INCOMPLETE: "Fee setup incomplete", ACTIVE: "Active dam" };

export const LIVE_NETWORK = NETWORK;
