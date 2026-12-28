"use client";

import { XLAYER, type LaunchParams } from "@holderflow/xlayer";
import { useQuery } from "@tanstack/react-query";
import { API_URL, api } from "@/lib/api";

/** The X Layer side of the site: the register read from the API, and the visitor's own EVM wallet. */
export interface XConfig {
  enabled: boolean;
  simulated: boolean;
  chain: { id: number; name: string; currency: { symbol: string; decimals: number }; rpcUrls: string[]; explorer: string };
  portal: string;
  bigDam: string | null;
  mainToken: string | null;
  split: { bigDamBps: number; burnBps: number; liquidityBps: number };
  taxRates: number[];
}
export interface XToken {
  address: string;
  creator: string;
  name: string;
  symbol: string;
  meta: string;
  taxBuyBps: number;
  taxSellBps: number;
  txHash: string;
  firstBuyWei: string;
  createdAtMs: number;
  simulated: boolean;
}

export const useXConfig = () => useQuery({ queryKey: ["x", "config"], queryFn: () => api<XConfig>("/v1/x/config"), staleTime: 60_000 });
export const useXTokens = () => useQuery({ queryKey: ["x", "tokens"], queryFn: () => api<{ items: XToken[] }>("/v1/x/tokens"), refetchInterval: 30_000 });
export const useXToken = (address: string) => useQuery({ queryKey: ["x", "token", address.toLowerCase()], queryFn: () => api<XToken>(`/v1/x/tokens/${address}`), enabled: /^0x[0-9a-fA-F]{40}$/.test(address), retry: false });

/** A listed token's figures as its own contracts answered on X Layer. A null field is one that could not be read. */
export interface XChain {
  address: string;
  simulated: boolean;
  readAtMs: number;
  supplyWei: string | null;
  deadWei: string | null;
  state: "BONDING_CURVE" | "MIGRATING" | "TAX_ENFORCED_ANTI_FARMER" | "TAX_ENFORCED" | "TAX_FREE" | null;
  taxRate: { buy: number; sell: number } | null;
  processor: string | null;
  receiver: string | null;
  receiverIsBigDam: boolean | null;
  split: { bigDamBps: number; burnBps: number; liquidityBps: number; dividendBps: number; flapFeeBps: number; paidInOkb: boolean } | null;
  sentToReceiverWei: string | null;
  waitingForReceiverWei: string | null;
  liquidityQuoteWei: string | null;
  liquidityTokensWei: string | null;
  waitingForLiquidityWei: string | null;
}
export interface XBigDam {
  address: string;
  simulated: boolean;
  balanceWei: string | null;
  readAtMs: number;
  tokens: number;
  /** DAM.FUN's main token, once launched. Null: not launched yet. */
  mainToken: string | null;
  /** What the vault has bought and burned. Null: this deployment does not run the vault's buyback (the demo, or the site on Vercel). */
  vault: { enabled: boolean; readable: boolean; boughtWithWei: string; burnedTokens: string; actions: Array<{ kind: "BUY" | "BURN"; okbWei: string; tokens: string; txHash: string; status: "SENT" | "LANDED" | "FAILED"; atMs: number }> } | null;
}
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const useXChain = (address: string) => useQuery({ queryKey: ["x", "chain", address.toLowerCase()], queryFn: () => api<XChain>(`/v1/x/tokens/${address}/chain`), enabled: ADDRESS.test(address), retry: false, refetchInterval: 60_000 });
export const useXBigDam = () => useQuery({ queryKey: ["x", "big-dam"], queryFn: () => api<XBigDam>("/v1/x/big-dam"), retry: false, refetchInterval: 60_000 });

export const POOL_STATE_LABEL: Record<NonNullable<XChain["state"]>, string> = {
  BONDING_CURVE: "On Flap's bonding curve",
  MIGRATING: "Moving to the exchange",
  TAX_ENFORCED_ANTI_FARMER: "On the exchange, first days: tax on every pool",
  TAX_ENFORCED: "On the exchange",
  TAX_FREE: "The tax has ended",
};

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
export const percent = (bps: number) => `${bps / 100}%`;

/** Uploads the image and description through the API, which stores them with Flap. Returns the CID a launch needs. */
export async function uploadMeta(input: { image: File; description: string; website: string; twitter: string; telegram: string }): Promise<string> {
  const form = new FormData();
  form.append("description", input.description);
  form.append("website", input.website);
  form.append("twitter", input.twitter);
  form.append("telegram", input.telegram);
  // The file goes last: the fields before it are read with it.
  form.append("image", input.image);
  const response = await fetch(`${API_URL}/v1/x/meta`, { method: "POST", body: form });
  const body = (await response.json().catch(() => null)) as { meta?: string; error?: { message?: string } } | null;
  if (!response.ok || !body?.meta) throw new Error(body?.error?.message ?? "The image could not be stored.");
  return body.meta;
}

interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}
declare global {
  interface Window {
    okxwallet?: Eip1193;
    ethereum?: Eip1193;
  }
}

/** The visitor's EVM wallet: OKX Wallet when it is there, otherwise whatever wallet the browser has. */
export const evmWallet = (): Eip1193 | null => (typeof window === "undefined" ? null : (window.okxwallet ?? window.ethereum ?? null));

const CHAIN_HEX = `0x${XLAYER.id.toString(16)}`;
const hex = (value: bigint) => `0x${value.toString(16)}`;

/** A wallet's own words for why it refused, when it gave any. */
export function walletMessage(error: unknown): string {
  const e = error as { code?: number; shortMessage?: string; message?: string; data?: { message?: string } } | null;
  if (e?.code === 4001) return "You declined the request in your wallet. Nothing was sent.";
  return e?.data?.message ?? e?.shortMessage ?? e?.message ?? "The wallet did not answer.";
}

/** Connects the wallet and puts it on X Layer, adding the network to the wallet if it does not know it. Returns the account. */
export async function connectXLayer(): Promise<string> {
  const wallet = evmWallet();
  if (!wallet) throw new Error("No EVM wallet was found in this browser. Install OKX Wallet or MetaMask, then reload.");
  const accounts = (await wallet.request({ method: "eth_requestAccounts" })) as string[];
  const account = accounts[0];
  if (!account) throw new Error("The wallet returned no account.");
  try {
    await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] });
  } catch (error) {
    if ((error as { code?: number }).code !== 4902) throw error;
    await wallet.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: CHAIN_HEX, chainName: XLAYER.name, nativeCurrency: XLAYER.nativeCurrency, rpcUrls: [...XLAYER.rpcUrls], blockExplorerUrls: [XLAYER.explorer] }],
    });
  }
  const chain = (await wallet.request({ method: "eth_chainId" })) as string;
  if (Number(chain) !== XLAYER.id) throw new Error("The wallet is not on X Layer.");
  return account;
}

export interface PreparedTx {
  to: string;
  data: string;
  value: bigint;
}

/**
 * Runs the transaction against the chain's current state without sending it. A launch that
 * would fail fails here, for free, with the chain's own reason. Returns the gas it would use.
 */
export async function simulateOnChain(from: string, tx: PreparedTx): Promise<bigint> {
  const wallet = evmWallet();
  if (!wallet) throw new Error("No EVM wallet was found in this browser.");
  const call = { from, to: tx.to, data: tx.data, value: hex(tx.value) };
  await wallet.request({ method: "eth_call", params: [call, "latest"] });
  return BigInt((await wallet.request({ method: "eth_estimateGas", params: [call] })) as string);
}

/** Asks the wallet to sign and send. Returns the transaction's hash. */
export async function sendFromWallet(from: string, tx: PreparedTx, gas: bigint): Promise<string> {
  const wallet = evmWallet();
  if (!wallet) throw new Error("No EVM wallet was found in this browser.");
  // A margin on the estimate: the state can move between the estimate and the block.
  return (await wallet.request({ method: "eth_sendTransaction", params: [{ from, to: tx.to, data: tx.data, value: hex(tx.value), gas: hex((gas * 12n) / 10n) }] })) as string;
}

/** Waits until a sent transaction is in a block. True when it succeeded, false when it reverted; throws when it has not landed within about two minutes. */
export async function waitForReceipt(hash: string, attempts = 60): Promise<boolean> {
  const wallet = evmWallet();
  if (!wallet) throw new Error("No EVM wallet was found in this browser.");
  for (let i = 0; i < attempts; i++) {
    const receipt = (await wallet.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null)) as { status?: string } | null;
    if (receipt?.status) return Number(receipt.status) === 1;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error("The transaction has not landed yet. Look it up on the explorer before trying again.");
}

/** Reports a landed launch to the register, which reads it from the chain itself. Waits while the chain has not caught up. */
export async function reportLaunch(hash: string, attempts = 40): Promise<XToken> {
  for (let i = 0; ; i++) {
    try {
      return await api<XToken>("/v1/x/tokens", { method: "POST", body: { hash } });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 404 || i >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
  }
}

export type { LaunchParams };
