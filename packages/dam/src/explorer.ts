import type { DamDetailDto, DamSummaryDto, EventLineDto } from "./dto";
import type { DamReader } from "./views";

/**
 * DAM Explorer: one search over every dam's books. A query is a mint, a transaction signature
 * (or a simulated event's reference), a vault address or a cycle id. Results are the same
 * events, with the same ids, that a token's own page and its receipts show.
 */

export interface ExplorerItem extends EventLineDto {
  mint: string;
  name: string | null;
  symbol: string | null;
  network: string;
}

export type ExplorerMatch =
  | { type: "MINT"; mint: string }
  | { type: "VAULT"; mint: string; vault: string }
  | { type: "TRANSACTION"; mint: string; receiptId: string }
  | { type: "CYCLE"; mint: string; cycle: number }
  | { type: "NONE"; reason: string };

export interface ExplorerPage {
  query: string;
  match: ExplorerMatch | null;
  items: ExplorerItem[];
  /** Pass back as `cursor` for the next page. Null on the last page. */
  nextCursor: string | null;
  total: number;
}

export const EXPLORER_KINDS = ["FEE", "CYCLE", "BUY", "WAIT", "BURN", "LIQUIDITY", "PERMANENT_SECTION", "LOCK_TIMED", "PROBLEM", "LEGACY"] as const;
export type ExplorerKind = (typeof EXPLORER_KINDS)[number];

const CYCLE = /^cycle:([1-9A-HJ-NP-Za-km-z]{32,44}):(\d{1,9})$/;

/** Reads a query and the filters and returns one page of events, newest first. */
export async function searchExplorer(reader: DamReader, input: { query?: string; mint?: string; kinds?: ExplorerKind[]; cursor?: string; limit?: number }): Promise<ExplorerPage> {
  const query = (input.query ?? "").trim();
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const dams = await reader.list();
  const byMint = new Map<string, DamSummaryDto>(dams.map((d) => [d.mint, d]));
  let scope: string[] = input.mint ? (byMint.has(input.mint) ? [input.mint] : []) : dams.map((d) => d.mint);
  let match: ExplorerMatch | null = null;
  let only: ((line: EventLineDto) => boolean) | null = null;

  if (query) {
    const cycle = CYCLE.exec(query);
    if (byMint.has(query)) {
      match = { type: "MINT", mint: query };
      scope = [query];
    } else if (cycle && byMint.has(cycle[1]!)) {
      // A cycle is everything from the event that opened it until the next cycle opens.
      const number = Number(cycle[2]);
      const opens = ((await reader.activity(cycle[1]!)) ?? []).filter((line) => line.cycle !== null).sort((a, b) => (a.at < b.at ? -1 : 1));
      const open = opens.find((line) => line.cycle === number);
      const next = opens.find((line) => (line.cycle as number) > number);
      if (open) {
        match = { type: "CYCLE", mint: cycle[1]!, cycle: number };
        scope = [cycle[1]!];
        only = (line) => line.at >= open.at && (!next || line.at < next.at);
      } else {
        match = { type: "NONE", reason: "This dam has no cycle with that number." };
        scope = [];
      }
    } else {
      // A vault address or a transaction: both need each dam's own page.
      let found: ExplorerMatch | null = null;
      for (const dam of dams) {
        const detail: DamDetailDto | null = await reader.detail(dam.mint);
        if (detail?.vault === query) {
          found = { type: "VAULT", mint: dam.mint, vault: query };
          break;
        }
        const lines = (await reader.activity(dam.mint)) ?? [];
        const hit = lines.find((line) => line.signature === query || line.simRef === query || line.id === query);
        if (hit) {
          found = { type: "TRANSACTION", mint: dam.mint, receiptId: hit.id };
          only = (line) => line.id === hit.id;
          break;
        }
      }
      match = found ?? { type: "NONE", reason: "No dam, vault, transaction or cycle matches this. Search by the whole mint, signature or address." };
      scope = found ? [found.mint] : [];
    }
  }

  const all: ExplorerItem[] = [];
  for (const mint of scope) {
    const dam = byMint.get(mint)!;
    for (const line of (await reader.activity(mint)) ?? []) {
      if (only && !only(line)) continue;
      if (input.kinds && input.kinds.length > 0 && !input.kinds.includes(line.tone as ExplorerKind)) continue;
      all.push({ ...line, mint, name: dam.name, symbol: dam.symbol, network: dam.network });
    }
  }
  // Newest first; the id breaks ties so that paging is stable and nothing appears twice.
  all.sort((a, b) => (a.at === b.at ? (a.mint + a.id).localeCompare(b.mint + b.id) : a.at < b.at ? 1 : -1));
  const start = input.cursor ? Math.max(0, all.findIndex((item) => `${item.mint}:${item.id}` === input.cursor) + 1) : 0;
  const items = all.slice(start, start + limit);
  const last = items.at(-1);
  return { query, match, items, nextCursor: last && start + limit < all.length ? `${last.mint}:${last.id}` : null, total: all.length };
}
