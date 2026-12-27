"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { MINT_RE, type EventLineDto } from "@/lib/dam";

/** V2: what the Explorer, Terminal, Intelligence, Shield, Rewards and Connect pages read. Every amount is an integer string in base units. */

export interface Stamp {
  asOf: string;
  network: string;
  simulated: boolean;
}
export interface ExplorerItem extends EventLineDto {
  mint: string;
  name: string | null;
  symbol: string | null;
  network: string;
}
export type ExplorerMatch = { type: "MINT"; mint: string } | { type: "VAULT"; mint: string; vault: string } | { type: "TRANSACTION"; mint: string; receiptId: string } | { type: "CYCLE"; mint: string; cycle: number } | { type: "NONE"; reason: string };
export interface ExplorerPage extends Stamp {
  query: string;
  match: ExplorerMatch | null;
  items: ExplorerItem[];
  nextCursor: string | null;
  total: number;
  kinds: string[];
}
export interface CandleDto {
  t: string;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
  n: number;
}
export type MarketDto = Stamp &
  (
    | { mint: string; available: false; reason: string }
    | {
        mint: string;
        available: true;
        interval: string;
        name: string | null;
        symbol: string | null;
        decimals: number;
        quote: { symbol: string; decimals: number };
        venue: "CURVE" | "POOL" | "NONE";
        priceE12: string;
        changePpm: { m5: number | null; h1: number | null; h4: number | null; h24: number | null };
        volume24h: string;
        trades24h: number;
        liquidity: string | null;
        marketCap: string;
        fullyDiluted: string;
        supply: { total: string; burned: string; heldByDam: string; circulating: string };
        migration: { progressBps: number; migratedAt: string | null; venueAfter: string };
        candles: CandleDto[];
        delayed: boolean;
        note: string;
      }
  );
export interface TradeDto {
  id: string;
  at: string;
  side: "BUY" | "SELL";
  quote: string;
  base: string;
  priceE12: string;
  trader: string;
  venue: "CURVE" | "POOL";
  mine: boolean;
}
export interface HoldersDto extends Stamp {
  available: boolean;
  reason?: string;
  items: Array<{ address: string; balance: string; label: string | null; excluded: boolean; shareBps: number | null; you: boolean }>;
  holders: number;
  top10ShareBps: number;
  creator: { address: string; balance: string; shareBps: number } | null;
  excluded: Array<{ label: string; reason: string }>;
  rule: string;
  note: string;
}
export interface QuoteDto {
  quoteId: string;
  mint: string;
  side: "BUY" | "SELL";
  input: string;
  expectedOut: string;
  minOut: string;
  impactPpm: number;
  slippageBps: number;
  tradeFee: string;
  networkFee: string;
  venue: string;
  fetchedAt: string;
  expiresAt: string;
}
export interface FillDto {
  status: "SIMULATED";
  tradeId: string;
  side: "BUY" | "SELL";
  input: string;
  received: string;
  note: string;
  repeated: boolean;
}
export interface IntelligenceDto extends Stamp {
  mint: string;
  health: { status: "OK" | "INSUFFICIENT_DATA"; score: number | null; parts: Array<{ name: string; points: number; max: number; explanation: string }>; reason: string; measurements: number; newestAt: string | null; ageSeconds: number | null; stale: boolean; disclaimer: string };
  depth: Array<{ order: string; impactPpm: number | null; expectedOut: string | null; tradeFee: string | null }>;
  depthSource: string;
  volatility: { ppm: number | null; measured: boolean; source: string | null };
  tape: { volume24h: string; twap1hE12: string | null } | null;
  regime: string | null;
  nextBuyback: { state: string; reason: string; available: string; orders: Array<{ id: string; size: string; state: string; waiting: string | null }>; nextEvaluationAt: string | null } | null;
  waiting: Array<{ subject: string; code: string; reason: string }>;
  liquidityJob: { state: string; waiting: string | null; budget: string; heldBase: string; heldQuote: string } | null;
  decisions: Array<{ receiptId: string | null; kind: string; at: string; title: string; reason: string }>;
  execution: { cycle: number; cycleId: string; regime: string; orders: number; budget: string; spent: string; otherCosts: string; tokens: string; costPerTokenE12: string | null; referenceE12: string | null; twapE12: string | null; vsReferenceBps: number | null; vsTwapBps: number | null; durationMs: number; executedBps: number; worseThanReference: boolean | null; referenceRule: string } | null;
  limits: { maxImpactPpm: number; maxParts: number; referenceOrder: string; windowMinutes: number; confirmations: number };
}
export interface RewardsDto extends Stamp {
  mint: string;
  available: boolean;
  enabled: boolean;
  reason?: string;
  source: string;
  funded: string;
  paid: string;
  balance: string;
  periods: Array<{ id: string; pot: string; start: string; end: string; snapshotAt: string; rule: string; excluded: Array<{ address: string; reason: string }>; eligibleTotal: string; holders: number; remainder: string; top: Array<{ holder: string; balance: string; amount: string }>; yours: string | null }>;
  claims: Array<{ id: string; periodId: string; holder: string; amount: string; at: string }>;
  you: { address: string; earned: string; paid: string; available: string };
}
export interface ShieldDto extends Stamp {
  mint: string;
  available: boolean;
  reason?: string;
  name?: string | null;
  symbol?: string | null;
  tampered?: string | null;
  attestation?: { terms: { network: string; programId: string; mint: string; creator: string; recipients: Array<{ role: string; address: string; shareBps: number }>; ruleVersion: string; nonce: string; issuedAt: string; expiresAt: string }; algorithm: string; keyId: string; signature: string };
  signedText?: string | null;
  key?: { keyId: string; label: string; test: boolean; algorithm: string; standard: string };
  checks?: { signatureValid: boolean; keyValidAtIssue: boolean; validAsRecord: boolean; setupMatches: boolean | null; enforcedOnChain: boolean };
  expired?: boolean;
  usableForNewLaunch?: boolean;
  problems?: string[];
  differences?: string[];
  enforcementLabel?: string;
  note?: string;
}
export interface ConnectDto extends Stamp {
  mint: string;
  status: "READ_ONLY" | "ELIGIBLE" | "UNSUPPORTED";
  label: string;
  reasons: string[];
  features: Array<{ name: string; available: boolean; reason: string }>;
  proofNeeded: string | null;
  consequences: string[];
  token: { name: string | null; symbol: string | null; network: string | null; tokenProgram: string | null; pool: string | null; feeSource: string | null; feeAuthority: string | null; knownHere: boolean };
}
export interface WalletDto extends Stamp {
  address: string;
  label: string;
  sol: string;
  holdings: Array<{ mint: string; name: string | null; symbol: string | null; decimals: number; balance: string; valueQuote: string | null }>;
  created: Array<{ mint: string; name: string | null; symbol: string | null; stage: string }>;
  rewards: Array<{ mint: string; symbol: string | null; earned: string; paid: string; available: string }>;
  note: string;
}
export interface MarketsDto {
  available: boolean;
  items: Array<{ mint: string; creator: string; venue: string; volume24h: string; liquidity: string | null; progressBps: number; migrated: boolean }>;
}

const on = (mint: string) => MINT_RE.test(mint);
export const useMarket = (mint: string, interval: string) => useQuery({ queryKey: ["dam", "v2", mint, "market", interval], queryFn: () => api<MarketDto>(`/v1/dam/tokens/${mint}/market?interval=${interval}`), enabled: on(mint), refetchInterval: 20_000, placeholderData: (previous) => previous });
export const useTrades = (mint: string) => useQuery({ queryKey: ["dam", "v2", mint, "trades"], queryFn: () => api<{ available: boolean; reason?: string; items: TradeDto[] }>(`/v1/dam/tokens/${mint}/trades`), enabled: on(mint), refetchInterval: 20_000 });
export const useHolders = (mint: string) => useQuery({ queryKey: ["dam", "v2", mint, "holders"], queryFn: () => api<HoldersDto>(`/v1/dam/tokens/${mint}/holders`), enabled: on(mint) });
export const useIntelligence = (mint: string) => useQuery({ queryKey: ["dam", "v2", mint, "intelligence"], queryFn: () => api<IntelligenceDto>(`/v1/dam/tokens/${mint}/intelligence`), enabled: on(mint), refetchInterval: 30_000 });
export const useRewards = (mint: string) => useQuery({ queryKey: ["dam", "v2", mint, "rewards"], queryFn: () => api<RewardsDto>(`/v1/dam/tokens/${mint}/rewards`), enabled: on(mint) });
export const useMarkets = () => useQuery({ queryKey: ["dam", "v2", "markets"], queryFn: () => api<MarketsDto>("/v1/dam/markets"), staleTime: 30_000 });
export const useDemoWallet = (enabled: boolean) => useQuery({ queryKey: ["dam", "v2", "wallet"], queryFn: () => api<WalletDto>("/v1/dam/demo/wallet"), enabled, retry: false });

/** A price held as quote base units per token base unit times 10^12, as quote units per whole token. */
export function priceNumber(priceE12: string | bigint, decimals: number, quoteDecimals: number): number {
  return (Number(BigInt(priceE12)) / 1e12) * 10 ** (decimals - quoteDecimals);
}
export function fmtPrice(priceE12: string | bigint | null | undefined, decimals: number, quote: { symbol: string; decimals: number }): string {
  if (priceE12 === null || priceE12 === undefined) return "–";
  const n = priceNumber(priceE12, decimals, quote.decimals);
  if (n === 0) return `0 ${quote.symbol}`;
  return `${n >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 4 }) : n.toFixed(Math.min(12, Math.max(2, 3 - Math.floor(Math.log10(n)))))} ${quote.symbol}`;
}
export const fmtChange = (ppm: number | null): string => (ppm === null ? "–" : `${ppm > 0 ? "+" : ""}${(ppm / 10_000).toFixed(2)}%`);
export const fmtBps = (bps: number | null): string => (bps === null ? "–" : `${bps > 0 ? "+" : ""}${bps.toFixed(2)} bps`);
export const shortAddr = (address: string): string => (address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address);
/** Whole-number text typed by a person, as base units. Null when it is not an amount. */
export function toUnits(text: string, decimals: number): bigint | null {
  const m = /^(\d{1,15})(?:\.(\d{0,12}))?$/.exec(text.trim());
  if (!m) return null;
  const fraction = (m[2] ?? "").slice(0, decimals).padEnd(decimals, "0");
  return BigInt(m[1]!) * 10n ** BigInt(decimals) + BigInt(fraction || "0");
}
