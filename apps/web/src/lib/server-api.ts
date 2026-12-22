import { API_URL } from "./api";
import type { CampaignDetail } from "./types";

/**
 * Where the site's own server reaches the API. Inside the deployment that is the API container
 * directly (API_INTERNAL_URL); elsewhere it is the public address the browser uses.
 */
const SERVER_API_URL = process.env.API_INTERNAL_URL ?? API_URL;

/**
 * A coin's public figures for server-rendered metadata and the share card. Null when the coin
 * has no campaign or the API did not answer in time: callers then show no figures at all.
 */
export async function fetchCoin(mint: string): Promise<CampaignDetail | null> {
  try {
    const response = await fetch(`${SERVER_API_URL}/v1/tokens/${mint}`, { next: { revalidate: 60 }, signal: AbortSignal.timeout(4_000) });
    if (!response.ok) return null;
    return (await response.json()) as CampaignDetail;
  } catch {
    return null;
  }
}

/** Millionths of the registered supply this coin's vault has burned. Null when the supply is unknown. */
export function frozenPpm(c: Pick<CampaignDetail, "tokensBurned" | "tokenSupply">): string | null {
  const supply = BigInt(c.tokenSupply ?? "0");
  return supply > 0n ? ((BigInt(c.tokensBurned ?? "0") * 1_000_000n) / supply).toString() : null;
}
