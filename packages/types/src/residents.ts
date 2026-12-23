/**
 * Igloo Residents: the ranks, the cosmetics and the achievements, shared by the API (which
 * decides what a Resident has earned) and the site (which draws it). Everything here is
 * cosmetic. Nothing is paid out, and nothing has to be sent to the platform.
 */

export const RESIDENT_RANKS = [
  { key: "SNOWFLAKE", name: "Snowflake", minDays: 0, line: "Moved in." },
  { key: "EXPLORER", name: "Explorer", minDays: 3, line: "Knows the paths between the igloos." },
  { key: "BUILDER", name: "Builder", minDays: 7, line: "Carries blocks." },
  { key: "GUARDIAN", name: "Guardian", minDays: 14, line: "Keeps the lantern lit." },
  { key: "ELDER", name: "Elder", minDays: 30, line: "Has seen a month of snow." },
  { key: "LEGEND", name: "Legend", minDays: 90, line: "Ninety days in the Village." },
] as const;

export type ResidentRankKey = (typeof RESIDENT_RANKS)[number]["key"];
export type ResidentRank = (typeof RESIDENT_RANKS)[number];

export const SECONDS_PER_DAY = 86_400;

/** Whole days a Resident has held enough, from the seconds the server has counted. */
export const residentDays = (qualifiedSeconds: number): number => Math.floor(Math.max(0, qualifiedSeconds) / SECONDS_PER_DAY);

export function rankForDays(days: number): ResidentRank {
  let rank: ResidentRank = RESIDENT_RANKS[0];
  for (const r of RESIDENT_RANKS) if (days >= r.minDays) rank = r;
  return rank;
}

export function nextRankAfter(days: number): ResidentRank | null {
  return RESIDENT_RANKS.find((r) => r.minDays > days) ?? null;
}

export const rankIndex = (key: ResidentRankKey): number => RESIDENT_RANKS.findIndex((r) => r.key === key);

/** "Resident #0042". */
export const residentLabel = (number: number): string => `Resident #${String(number).padStart(4, "0")}`;

/** What a penguin can wear, and the rank that unlocks each piece. A piece once unlocked stays unlocked. */
export const RESIDENT_COSMETICS = {
  scarf: [
    { key: "none", name: "No scarf", rank: "SNOWFLAKE" },
    { key: "blue", name: "Blue scarf", rank: "SNOWFLAKE" },
    { key: "ice", name: "Ice scarf", rank: "EXPLORER" },
    { key: "navy", name: "Deep blue scarf", rank: "BUILDER" },
    { key: "snow", name: "Snow scarf", rank: "GUARDIAN" },
  ],
  hat: [
    { key: "none", name: "No hat", rank: "SNOWFLAKE" },
    { key: "beanie", name: "Beanie", rank: "EXPLORER" },
    { key: "builder", name: "Builder's cap", rank: "BUILDER" },
    { key: "hood", name: "Guardian's hood", rank: "GUARDIAN" },
    { key: "fur", name: "Elder's fur hat", rank: "ELDER" },
    { key: "crown", name: "Ice crown", rank: "LEGEND" },
  ],
  item: [
    { key: "none", name: "Nothing", rank: "SNOWFLAKE" },
    { key: "snowflake", name: "Snowflake", rank: "SNOWFLAKE" },
    { key: "map", name: "Map", rank: "EXPLORER" },
    { key: "block", name: "Ice block", rank: "BUILDER" },
    { key: "lantern", name: "Lantern", rank: "GUARDIAN" },
    { key: "staff", name: "Staff", rank: "ELDER" },
    { key: "flag", name: "Village flag", rank: "LEGEND" },
  ],
  scene: [
    { key: "snow", name: "Snow", rank: "SNOWFLAKE" },
    { key: "ice", name: "Ice field", rank: "EXPLORER" },
    { key: "dusk", name: "Dusk", rank: "ELDER" },
    { key: "lights", name: "Northern lights", rank: "LEGEND" },
  ],
} as const satisfies Record<string, ReadonlyArray<{ key: string; name: string; rank: ResidentRankKey }>>;

export type CosmeticSlot = keyof typeof RESIDENT_COSMETICS;
export const COSMETIC_SLOTS = Object.keys(RESIDENT_COSMETICS) as CosmeticSlot[];

export interface ResidentCosmetics {
  scarf: string;
  hat: string;
  item: string;
  scene: string;
}

export const DEFAULT_COSMETICS: ResidentCosmetics = { scarf: "blue", hat: "none", item: "snowflake", scene: "snow" };

/** Whether a rank may wear a piece. */
export function cosmeticUnlocked(slot: CosmeticSlot, key: string, rank: ResidentRankKey): boolean {
  const piece = RESIDENT_COSMETICS[slot].find((p) => p.key === key);
  return piece !== undefined && rankIndex(piece.rank) <= rankIndex(rank);
}

/** Stored cosmetics made safe to draw: unknown or not-yet-unlocked pieces fall back to the default. */
export function cleanCosmetics(value: unknown, rank: ResidentRankKey): ResidentCosmetics {
  const input = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_COSMETICS };
  for (const slot of COSMETIC_SLOTS) {
    const key = input[slot];
    if (typeof key === "string" && cosmeticUnlocked(slot, key, rank)) out[slot] = key;
  }
  return out;
}

export const RESIDENT_ACHIEVEMENTS = {
  MOVED_IN: { name: "Moved in", line: "Became a Resident." },
  FIRST_HUNDRED: { name: "First hundred", line: "One of the first 100 Residents." },
  WINTER_ARRIVAL: { name: "Winter arrival", line: "Moved in between 23 December and 1 January." },
  UNBROKEN_WEEK: { name: "Unbroken week", line: "Seven days without dropping below the line." },
  UNBROKEN_MONTH: { name: "Unbroken month", line: "Thirty days without dropping below the line." },
  CAME_BACK: { name: "Came back", line: "Dropped below the line, then returned." },
} as const;

export type ResidentAchievementKey = keyof typeof RESIDENT_ACHIEVEMENTS;

/** A Resident as the API returns it. The wallet is present only when its owner chose to show it, or is the one asking. */
export interface ResidentView {
  number: number;
  label: string;
  joinedAt: string;
  days: number;
  qualifiedSeconds: number;
  rank: ResidentRankKey;
  nextRank: { key: ResidentRankKey; minDays: number; secondsLeft: number } | null;
  qualifies: boolean;
  pausedAt: string | null;
  cosmetics: ResidentCosmetics;
  achievements: Array<{ key: ResidentAchievementKey; earnedAt: string }>;
  wallet: string | null;
}

/** What only the Resident sees about themself. */
export interface ResidentSelf extends ResidentView {
  showWallet: boolean;
  balance: string;
  requiredBalance: string;
  lastCheckedAt: string;
}
