import type { DamDetailDto, ReceiptDto } from "@holderflow/dam/dto";
import { API_URL } from "./api";

/** Where the site's own server reaches the API (see server-api.ts). */
const SERVER_API_URL = process.env.API_INTERNAL_URL ?? API_URL;

async function get<T>(path: string): Promise<T | null> {
  try {
    const response = await fetch(`${SERVER_API_URL}${path}`, { next: { revalidate: 30 }, signal: AbortSignal.timeout(4_000) });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

/** A dam's public figures for link previews. Null when it does not exist or the API did not answer in time: previews then show no figures. */
export const fetchDam = (mint: string) => get<DamDetailDto>(`/v1/dam/tokens/${mint}`);
export const fetchReceipt = (mint: string, id: string) => get<ReceiptDto>(`/v1/dam/tokens/${mint}/receipts/${id}`);
