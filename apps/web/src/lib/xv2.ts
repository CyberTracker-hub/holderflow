"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { HoldersDto, MarketDto, RewardsDto, Stamp, TradeDto, WalletDto } from "@/lib/v2";

/** V2 on X Layer: what the Terminal, Intelligence, Rewards, Explorer, Verify and Connect pages read. Every amount is an integer string in wei. */
export const OKB = { symbol: "OKB", decimals: 18 };
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const on = (address: string) => ADDRESS.test(address);
const key = (address: string, what: string, ...rest: unknown[]) => ["x", "v2", address.toLowerCase(), what, ...rest];

export type XMarket = Extract<MarketDto, { available: true }> & { tax: { buyBps: number; sellBps: number } };
export type XMarketDto = Extract<MarketDto, { available: false }> | XMarket;
export interface XWalletTx {
  to: string;
  data: string;
  value: string;
}
export interface XQuoteDto {
  quoteId: string;
  mint: string;
  side: "BUY" | "SELL";
  input: string;
  expectedOut: string;
  minOut: string;
  impactPpm: number | null;
  slippageBps: number;
  tradeFee: string | null;
  taxBps: number;
  fetchedAt: string;
  expiresAt: string;
  simulated: boolean;
  /** On a real deployment: the transactions the trader's own wallet is asked to sign. Null in the demo. */
  wallet: { chainId: number; approve: XWalletTx | null; swap: XWalletTx } | null;
}
export interface XFillDto {
  status: "SIMULATED";
  side: "BUY" | "SELL";
  received: string;
  tax: string;
  note: string;
  repeated: boolean;
}
export interface XIntelligenceDto extends Stamp {
  mint: string;
  health: { status: "OK" | "INSUFFICIENT_DATA"; score: number | null; parts: Array<{ name: string; points: number; max: number; explanation: string }>; reason: string; disclaimer: string };
  depth: Array<{ order: string; impactPpm: number | null; expectedOut: string | null }>;
  depthSource: string;
  curve: { status: string | null; reserve: string | null; progressBps: number | null };
  tax: { buyBps: number; sellBps: number; flapFeeBps: number | null; paidToBigDam: string | null; addedAsLiquidity: string | null; burnedTokens: string | null; receiverIsBigDam: boolean | null };
  engine: string;
}
export interface XExplorerDto extends Stamp {
  query: string;
  match: "TOKEN" | "TRANSACTION" | "CREATOR" | "NAME" | "NONE" | null;
  items: Array<{ address: string; name: string; symbol: string; creator: string; txHash: string | null; simRef: string | null; at: string; taxBuyBps: number; taxSellBps: number; firstBuyWei: string; simulated: boolean }>;
  total: number;
}
export interface XShieldDto extends Stamp {
  mint: string;
  name: string;
  symbol: string;
  launchTx: string | null;
  chain: { receiverIsBigDam: boolean | null; splitIsDam: boolean | null; matches: boolean | null; differences: string[] };
  enforcementLabel: string;
  enforcementNote: string;
  available: boolean;
  reason?: string;
  tampered?: string | null;
  attestation?: { terms: { network: string; programId: string; mint: string; creator: string; recipients: Array<{ role: string; address: string; shareBps: number }>; ruleVersion: string; nonce: string; issuedAt: string; expiresAt: string }; algorithm: string; keyId: string; signature: string };
  signedText?: string | null;
  key?: { keyId: string; label: string; test: boolean; algorithm: string; standard: string; publicKey: string };
  checks?: { signatureValid: boolean; keyValidAtIssue: boolean; validAsRecord: boolean; setupMatches: boolean; enforcedOnChain: boolean };
  expired?: boolean;
  differences?: string[];
  note?: string;
}
export interface XConnectDto extends Stamp {
  mint: string;
  status: "LISTED" | "ELIGIBLE" | "READ_ONLY" | "UNSUPPORTED";
  label: string;
  reasons: string[];
  next: string | null;
  token: { name: string | null; symbol: string | null; taxBuyBps: number | null; taxSellBps: number | null; receiver: string | null; split: { bigDamBps: number; burnBps: number; liquidityBps: number; flapFeeBps: number } | null };
  consequences: string[];
}
export interface XTaxSim {
  tax: string;
  flapFee: string;
  burn: string;
  liquidity: string;
  bigDam: string;
  reconciles: boolean;
  note: string;
}

export const useXMarket = (address: string, interval: string) => useQuery({ queryKey: key(address, "market", interval), queryFn: () => api<XMarketDto>(`/v1/x/tokens/${address}/market?interval=${interval}`), enabled: on(address), refetchInterval: 20_000, placeholderData: (previous) => previous, retry: false });
export const useXTrades = (address: string, trader: string | null) => useQuery({ queryKey: key(address, "trades", trader), queryFn: () => api<{ available: boolean; reason?: string; items: TradeDto[] }>(`/v1/x/tokens/${address}/trades${trader ? `?trader=${trader}` : ""}`), enabled: on(address), refetchInterval: 20_000 });
export const useXHolders = (address: string) => useQuery({ queryKey: key(address, "holders"), queryFn: () => api<HoldersDto>(`/v1/x/tokens/${address}/holders`), enabled: on(address) });
export const useXIntelligence = (address: string) => useQuery({ queryKey: key(address, "intelligence"), queryFn: () => api<XIntelligenceDto>(`/v1/x/tokens/${address}/intelligence`), enabled: on(address), refetchInterval: 30_000, retry: false });
export const useXRewards = (address: string) => useQuery({ queryKey: key(address, "rewards"), queryFn: () => api<RewardsDto>(`/v1/x/tokens/${address}/rewards`), enabled: on(address), retry: false });
export const useXDemoWallet = (enabled: boolean) => useQuery({ queryKey: ["x", "v2", "wallet"], queryFn: () => api<WalletDto>("/v1/x/demo/wallet"), enabled, retry: false });
