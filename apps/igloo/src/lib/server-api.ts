import type { ResidentView } from "@holderflow/types";
import { API_URL } from "./api";
import { burnFigures } from "./supply";
import type { BlockReceipt, CampaignDetail, WeekRace } from "./types";
import type { WrappedIgloo, WrappedResident } from "./village-types";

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

/** Millionths of the registered supply that is burned (see burnFigures). Null when the supply is unknown. */
export function frozenPpm(c: Pick<CampaignDetail, "tokensBurned" | "supplyBurned" | "burnedByOthers" | "tokenSupply">): string | null {
  return burnFigures(c).ppm;
}

async function fetchJson<T>(path: string, revalidate: number): Promise<T | null> {
  try {
    const response = await fetch(`${SERVER_API_URL}${path}`, { next: { revalidate }, signal: AbortSignal.timeout(4_000) });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

/** One block of a coin, for its receipt page and image. Null when there is no such block or no answer in time. */
export const fetchBlock = (mint: string, number: number): Promise<BlockReceipt | null> => fetchJson<BlockReceipt>(`/v1/tokens/${mint}/blocks/${number}`, 60);

/** This week's race, for its page's link preview and image. */
export const fetchRace = (): Promise<WeekRace | null> => fetchJson<WeekRace>("/v1/race/week", 60);

/** One Resident by number, for the profile page and its share image. */
export const fetchResident = (number: number): Promise<ResidentView | null> => fetchJson<ResidentView>(`/v1/residents/${number}`, 30);

/** Wrapped: an igloo's or a Resident's story so far, for the Wrapped page's link preview and its share cards. */
export const fetchWrappedIgloo = (mint: string): Promise<WrappedIgloo | null> => fetchJson<WrappedIgloo>(`/v1/wrapped/igloo/${mint}`, 60);
export const fetchWrappedResident = (number: number): Promise<WrappedResident | null> => fetchJson<WrappedResident>(`/v1/wrapped/resident/${number}`, 60);
