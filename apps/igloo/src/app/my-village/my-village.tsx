"use client";

import { EmptyState, Skeleton } from "@holderflow/ui-igloo";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Bell, BellOff, Star, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { IglooCard } from "@/components/igloo";
import { NotifyToggle, StarButton } from "@/components/watch";
import { ApiError, api } from "@/lib/api";
import { fmtCompactToken, fmtCount, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { useLastVisit } from "@/lib/last-visit";
import type { CampaignDetail, SinceCoin, VillageSince, WeekRace } from "@/lib/types";
import { MAX_FOLLOWED, useWatchlist } from "@/lib/watchlist";

const nameOf = (e: { symbol: string | null; name: string | null }): string => (e.symbol ? `$${e.symbol}` : (e.name ?? "An igloo"));
/** A visit counts as "back" after half an hour away. */
const AWAY_MS = 30 * 60_000;
const INACTIVE_MS = 7 * 86_400_000;
type Sort = "followed" | "activity" | "progress" | "race";
const SORTS: ReadonlyArray<readonly [Sort, string]> = [
  ["followed", "As I followed them"],
  ["activity", "Latest activity"],
  ["progress", "Closest to the next block"],
  ["race", "Place in The Race"],
];

function placeLine(c: SinceCoin): string | null {
  if (c.placeNow === null) return null;
  if (c.placeThen === null) return `${nameOf(c)} entered The Race in place ${c.placeNow}`;
  if (c.placeNow === c.placeThen) return null;
  const by = Math.abs(c.placeNow - c.placeThen);
  return `${nameOf(c)} ${c.placeNow < c.placeThen ? "climbed" : "dropped"} ${by} ${by === 1 ? "place" : "places"} in The Race`;
}

/** What has happened since the visitor's last visit, for their own igloos or for the whole Village. Only what really happened is listed. */
function WhileAway({ since, mints, events }: { since: string; mints: string[]; events: VillageSince | undefined }) {
  const now = useNow(60_000);
  const [scope, setScope] = useState<"followed" | "village">("followed");
  const [closed, setClosed] = useState(false);
  const village = useQuery({ queryKey: ["since", since, "village"], queryFn: () => api<VillageSince>(`/v1/village/since?since=${encodeURIComponent(since)}`), enabled: scope === "village" && !closed, staleTime: 60_000 });
  if (closed) return null;
  const data = scope === "village" ? village.data : events;
  const lines: string[] = [];
  if (data) {
    if (data.blocks > 0) lines.push(`${fmtCount(data.blocks)} new ${data.blocks === 1 ? "block" : "blocks"} built`);
    for (const c of data.coins.filter((c) => c.burns > 0).slice(0, 3)) lines.push(`${nameOf(c)} burned ${fmtCompactToken(c.tokensBurned, c.tokenDecimals)}`);
    if (data.placesCompared) for (const c of data.coins) { const line = placeLine(c); if (line && lines.length < 7) lines.push(line); }
    if (data.newIgloos > 0) lines.push(`${fmtCount(data.newIgloos)} new ${data.newIgloos === 1 ? "igloo" : "igloos"} joined the Village`);
  }
  return (
    <section aria-labelledby="away-title" className="relative rounded-[22px] border-2 border-flow bg-flow-dim px-6 py-5">
      <button type="button" onClick={() => setClosed(true)} aria-label="Close this summary" className="absolute top-3 right-3 grid size-9 place-items-center rounded-full text-sky hover:bg-white">
        <X className="size-5" aria-hidden />
      </button>
      <h2 id="away-title" className="pr-10 text-3xl">
        Welcome back
      </h2>
      <p className="mt-1 text-muted">Your last visit was {timeAgo(since, now)}. This is what has happened since.</p>
      <div role="group" aria-label="What the summary covers" className="mt-3 flex flex-wrap gap-1.5">
        {(
          [
            ["followed", `My igloos (${mints.length})`],
            ["village", "The whole Village"],
          ] as const
        ).map(([key, label]) => (
          <button key={key} type="button" aria-pressed={scope === key} onClick={() => setScope(key)} className={`rounded-full border-2 px-3.5 py-1 text-sm font-semibold ${scope === key ? "border-flow bg-white text-sky" : "border-line bg-transparent hover:border-flow"}`}>
            {label}
          </button>
        ))}
      </div>
      {!data ? (
        <p className="mt-4 text-muted">{scope === "village" && village.error ? "The summary could not be read just now." : "Reading what happened…"}</p>
      ) : lines.length === 0 ? (
        <p className="mt-4 font-semibold">Nothing new since your last visit. No block was built{scope === "followed" ? " by the igloos you follow" : ""}.</p>
      ) : (
        <ul className="mt-4 grid gap-1.5 text-lg font-semibold">
          {lines.map((line) => (
            <li key={line} className="flex items-start gap-2.5">
              <span className="mt-2.5 size-2 shrink-0 rounded-full bg-flow" aria-hidden />
              {line}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function MyVillage() {
  const watch = useWatchlist();
  const now = useNow(60_000);
  const lastVisit = useLastVisit();
  const [sort, setSort] = useState<Sort>("followed");
  const [hideInactive, setHideInactive] = useState(false);
  const coins = useQueries({
    queries: watch.mints.map((mint) => ({ queryKey: ["token", mint], queryFn: () => api<CampaignDetail>(`/v1/tokens/${mint}`), refetchInterval: 60_000, retry: (count: number, error: Error) => !(error instanceof ApiError && error.status === 404) && count < 2 })),
  });
  const race = useQuery({ queryKey: ["race", "week"], queryFn: () => api<WeekRace>("/v1/race/week"), refetchInterval: 60_000, enabled: watch.mints.length > 0 });
  const away = lastVisit !== null && Date.now() - new Date(lastVisit).getTime() > AWAY_MS ? lastVisit : null;
  const events = useQuery({ queryKey: ["since", away, watch.mints.join(",")], queryFn: () => api<VillageSince>(`/v1/village/since?since=${encodeURIComponent(away!)}&mints=${watch.mints.join(",")}`), enabled: away !== null && watch.mints.length > 0, staleTime: 60_000 });

  if (watch.mints.length === 0) {
    return (
      <EmptyState
        title="You follow no igloos yet"
        action={
          <Link href="/explore" className="text-sm text-sky hover:underline">
            Open the Village
          </Link>
        }
      >
        Press the star <Star className="inline size-4 align-[-2px]" aria-label="star" /> on any igloo, in the Village or on its own page, and it shows up here. The list is kept in this browser: it is not sent to us and is not tied to a wallet.
      </EmptyState>
    );
  }

  const place = new Map((race.data?.items ?? []).map((e) => [e.mint, e.rank]));
  const newBlocks = new Map((events.data?.coins ?? []).filter((c) => c.blocks > 0).map((c) => [c.mint, c.blocks]));
  const progress = (c: CampaignDetail): number => {
    const need = BigInt(c.requiredBalanceLamports ?? c.minRoundLamports ?? "0");
    return need === 0n ? -1 : Number((BigInt(c.stockpileLamports ?? "0") * 1000n) / need);
  };
  const rows = watch.mints.map((mint, index) => ({ mint, index, query: coins[index], c: coins[index]?.data ?? null }));
  const order: Record<Sort, (a: (typeof rows)[number], b: (typeof rows)[number]) => number> = {
    followed: (a, b) => a.index - b.index,
    activity: (a, b) => new Date(b.c?.lastRoundAt ?? 0).getTime() - new Date(a.c?.lastRoundAt ?? 0).getTime() || a.index - b.index,
    progress: (a, b) => (b.c ? progress(b.c) : -2) - (a.c ? progress(a.c) : -2) || a.index - b.index,
    // Igloos with no block this week have no place and come last.
    race: (a, b) => (place.get(a.mint) ?? 1e9) - (place.get(b.mint) ?? 1e9) || a.index - b.index,
  };
  const inactive = (c: CampaignDetail | null) => c !== null && (!c.lastRoundAt || now - new Date(c.lastRoundAt).getTime() > INACTIVE_MS);
  const shown = rows.filter((r) => !(hideInactive && inactive(r.c))).sort(order[sort]);
  const hidden = rows.length - shown.length;

  return (
    <div className="grid gap-8">
      {away && <WhileAway since={away} mints={watch.mints} events={events.data} />}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <label className="flex items-center gap-2 text-sm font-semibold">
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="rounded-full border-2 border-line bg-surface px-3 py-1.5 text-sm font-semibold">
            {SORTS.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={hideInactive} onChange={(e) => setHideInactive(e.target.checked)} className="size-4 accent-[var(--color-flow)]" />
          Hide igloos with no block in 7 days
        </label>
        {hidden > 0 && <span className="text-sm text-muted">{fmtCount(hidden)} hidden</span>}
      </div>

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {shown.map(({ mint, query, c }) => {
          if (c) {
            const fresh = newBlocks.get(mint) ?? 0;
            const muted = watch.muted.includes(mint);
            const rank = place.get(mint);
            return (
              <div key={mint} className={`grid content-start gap-2 ${fresh > 0 ? "rounded-[30px] outline outline-2 outline-offset-4 outline-[var(--color-flow)]" : ""}`}>
                <IglooCard c={c} />
                <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 px-2 text-sm">
                  <span className={fresh > 0 ? "font-semibold text-sky" : "text-muted"}>
                    {fresh > 0 ? `${fmtCount(fresh)} new ${fresh === 1 ? "block" : "blocks"} since your last visit` : rank ? `Place ${rank} in The Race` : "No block this week"}
                  </span>
                  {watch.notify && (
                    <button type="button" onClick={() => watch.toggleMuted(mint)} aria-pressed={!muted} aria-label={`${muted ? "Turn on" : "Turn off"} notifications for ${nameOf(c)}`} title={muted ? "Notifications off for this igloo" : "Notifications on for this igloo"} className={`grid size-9 place-items-center rounded-full hover:bg-sky-dim ${muted ? "text-muted" : "text-flow"}`}>
                      {muted ? <BellOff className="size-4" aria-hidden /> : <Bell className="size-4" aria-hidden />}
                    </button>
                  )}
                </div>
              </div>
            );
          }
          if (!query || query.isLoading) return <Skeleton key={mint} className="h-64 rounded-[26px]" />;
          // The coin could not be loaded. It stays in the list so that it can be removed.
          return (
            <div key={mint} className="relative flex min-h-64 flex-col items-center justify-center rounded-[26px] border-2 border-dashed border-line bg-surface px-6 py-6 text-center">
              <p className="font-bold">{query.error instanceof ApiError && query.error.status === 404 ? "No igloo at this address" : "Could not load this igloo"}</p>
              <p className="tabular mt-2 text-xs break-all text-muted">{mint}</p>
              <StarButton mint={mint} name="this coin" className="absolute top-2.5 right-2.5" />
            </div>
          );
        })}
      </div>
      {shown.length === 0 && <p className="rounded-[22px] border-2 border-dashed border-line px-6 py-5 text-muted">Every igloo you follow has been quiet for 7 days. Untick the box above to see them.</p>}
      <p className="text-sm text-muted">
        {watch.mints.length} of {MAX_FOLLOWED} places used. Press a star again to remove an igloo. The list is kept in this browser only, so it does not follow you to another device.
      </p>
      <NotifyToggle />
    </div>
  );
}
