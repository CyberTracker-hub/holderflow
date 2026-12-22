import { PublicKey } from "@solana/web3.js";
import type { SupportedQuote } from "../quote";
import type { AccountData } from "../reader";
import recorded from "./pairMints.mainnet.json";

/**
 * Four entries of Pump.fun's real pair list with their real mint accounts, read from mainnet
 * (see the file's `_about`): USDC (classic token with a freeze authority), PUMP (Token-2022 with
 * an empty transfer-hook extension), GLDx (a tokenised stock: permanent delegate, pausable) and
 * ZCAT (Token-2022 with a transfer fee). USDC's Metaplex metadata account is included.
 */
export const RECORDED_PAIRS = {
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  PUMP: "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn",
  GLDX: "Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re",
  ZCAT: "HcRLc9VDgjLeK154xDawfb1dmVJ98DoSqcwTHGqiDeJR",
} as const;

export const recordedPairList = (): SupportedQuote[] =>
  recorded.listed.map((entry) => ({ mint: entry.mint, source: entry.source as SupportedQuote["source"], initialVirtualQuoteReserves: BigInt(entry.initialVirtualQuoteReserves) }));

/** Every recorded account, by address, with its trimmed zeros restored. */
export function recordedPairAccounts(): Map<string, AccountData> {
  const out = new Map<string, AccountData>();
  for (const [address, a] of Object.entries(recorded.accounts)) {
    const data = Buffer.alloc(a.len);
    Buffer.from(a.head, "base64").copy(data);
    out.set(address, { owner: new PublicKey(a.owner), lamports: BigInt(a.lamports), data, executable: false });
  }
  return out;
}
