import type { ResidentView } from "@holderflow/types";

/** Shapes of the V2 Village endpoints (apps/api/src/routes/village.ts). */
export interface Features {
  residents: boolean;
  map: boolean;
  communityPick: boolean;
  battles: boolean;
  terminal: boolean;
  wrapped: boolean;
}

export interface CoinLabel {
  mint: string;
  name: string | null;
  symbol: string | null;
}

export interface Weather {
  kind: "STILL" | "SNOW" | "NORTHERN_LIGHTS" | "ICE_STORM";
  seals: number;
  fractures: number;
  blocks: number;
  hours: number;
  rule: string;
  asOf: string;
}

export interface HallOfFame {
  king: (CoinLabel & { blocks: number; week: string }) | null;
  weeks: Array<{ start: string; end: string; podium: Array<CoinLabel & { place: number; blocks: number }> }>;
  crowns: Array<CoinLabel & { crowns: number }>;
  note: string;
}

export interface CommunityPick {
  day: string;
  endsAt: string;
  candidates: CoinLabel[];
  tally: Array<CoinLabel & { votes: number }>;
  votes: number;
  yesterday: { day: string; pick: (CoinLabel & { votes: number }) | null };
  mine: { resident: boolean; vote: string | null; canVote: boolean; reason: string | null } | null;
  note: string;
}

export interface Battles {
  day: string;
  resetsAt: string;
  snowballsPerDay: number;
  targets: Array<CoinLabel & { isMain: boolean }>;
  snowed: Array<CoinLabel & { hits: number; throws: number }>;
  throwers: Array<{ points: number; throws: number; resident: ResidentView }>;
  mine: { resident: boolean; left: number; canThrow: boolean; reason: string | null; throws: Array<{ slot: number; target: string; outcome: string; points: number }> } | null;
  odds: { hit: number; splash: number; miss: number };
  note: string;
}

export interface ThrowResult {
  outcome: "HIT" | "SPLASH" | "MISS";
  points: number;
  target: string;
  slot: number;
  left: number;
}

export interface Terminal {
  window: string;
  from: string | null;
  to: string;
  totals: { igloos: number; active: number; blocks: number; seals: number; fractures: number; burns: number; solSpentLamports: string };
  items: Array<CoinLabel & { isMain: boolean; decimals: number; blocks: number; seals: number; fractures: number; solSpentLamports: string; burns: number; tokensBurned: string; burnedPpm: string | null; lastBlockAt: string | null; registeredAt: string }>;
  unavailable: Array<{ key: string; label: string; reason: string }>;
  note: string;
}

export interface WrappedIgloo extends CoinLabel {
  isMain: boolean;
  decimals: number;
  registeredAt: string;
  daysInVillage: number;
  blocks: number;
  seals: number;
  fractures: number;
  solSpentLamports: string;
  burns: number;
  tokensBurned: string;
  burnedPpm: string | null;
  firstBlockAt: string | null;
  lastBlockAt: string | null;
  biggestBurn: { amount: string; block: number | null; at: string } | null;
  busiestDay: { day: string; blocks: number } | null;
  crowns: number;
  podiums: number;
  asOf: string;
}

export interface WrappedResident {
  resident: ResidentView;
  votes: number;
  snowballs: number;
  directHits: number;
  snowPoints: number;
  pauses: number;
}

export const coinName = (c: { symbol: string | null; name: string | null }): string => (c.symbol ? `$${c.symbol}` : (c.name ?? "An igloo"));

/** How far an igloo has come, by the blocks its own vault has built. Drawn bigger on the map; nothing else changes. */
export const IGLOO_LEVELS = [
  { min: 0, name: "Foundation" },
  { min: 1, name: "Snow hut" },
  { min: 10, name: "Igloo" },
  { min: 50, name: "Great igloo" },
  { min: 100, name: "Ice hall" },
] as const;

export function iglooLevel(blocks: number): { index: number; name: string; next: number | null } {
  let index = 0;
  IGLOO_LEVELS.forEach((level, i) => {
    if (blocks >= level.min) index = i;
  });
  return { index, name: IGLOO_LEVELS[index]!.name, next: IGLOO_LEVELS[index + 1]?.min ?? null };
}
