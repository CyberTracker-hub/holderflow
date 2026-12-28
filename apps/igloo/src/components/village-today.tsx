"use client";

import type { ResidentView } from "@holderflow/types";
import { useQuery } from "@tanstack/react-query";
import { Flag, Flame, Star } from "lucide-react";
import Link from "next/link";
import { ApiError, api } from "@/lib/api";
import { fmtCompactToken, fmtCount, fmtPpm, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import type { BurnFeed as BurnFeedData, GreatFreeze, WeekRace } from "@/lib/types";
import { useWatchlist } from "@/lib/watchlist";
import { Penguin, RANK_LOOK } from "./penguin";

const nameOf = (e: { symbol: string | null; name: string | null }): string => (e.symbol ? `$${e.symbol}` : (e.name ?? "An igloo"));
const CARD = "flex min-w-0 flex-col rounded-[22px] border-2 border-line bg-surface px-6 py-5 transition-colors hover:border-flow";

function CardHead({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-sm font-semibold text-muted">
      <span className="grid size-7 place-items-center rounded-full bg-sky-dim text-sky" aria-hidden>
        {icon}
      </span>
      {children}
    </p>
  );
}

/** This week's leader in The Race, the largest burn of the last day, and the visitor's own list: three ways into the Village. */
export function VillageToday() {
  const now = useNow(30_000);
  const race = useQuery({ queryKey: ["race", "week"], queryFn: () => api<WeekRace>("/v1/race/week"), refetchInterval: 30_000 });
  const burns = useQuery({ queryKey: ["burns", 50], queryFn: () => api<BurnFeedData>("/v1/burns?limit=50"), refetchInterval: 30_000 });
  const watch = useWatchlist();
  const leader = race.data?.items[0] ?? null;
  // Shares of each coin's own supply can be compared across coins; raw token amounts cannot.
  const recent = (burns.data?.items ?? []).filter((b) => now - new Date(b.at).getTime() < 86_400_000 && b.supplyPpm !== null);
  const big = recent.reduce<(typeof recent)[number] | null>((best, b) => (!best || BigInt(b.supplyPpm!) > BigInt(best.supplyPpm!) ? b : best), null);
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <Link href="/race" className={CARD}>
        <CardHead icon={<Flag className="size-4" />}>This week's leader</CardHead>
        {leader ? (
          <>
            <p className="display mt-3 truncate text-3xl">{nameOf(leader)}</p>
            <p className="mt-1 text-muted">
              <span className="tabular font-semibold text-text">
                {fmtCount(leader.blocks)} {leader.blocks === 1 ? "block" : "blocks"}
              </span>{" "}
              built since Monday
            </p>
          </>
        ) : (
          <p className="mt-3 text-muted">{race.isLoading ? "Reading the standing…" : race.error ? "The standing could not be read just now." : "No block has been built this week yet. The first one takes the lead."}</p>
        )}
        <span className="mt-auto pt-4 font-semibold text-sky">See The Race</span>
      </Link>

      <Link href={big && big.block !== null ? `/coin/${big.mint}/block/${big.block}` : "/explore"} className={CARD}>
        <CardHead icon={<Flame className="size-4" />}>Largest burn, last 24 hours</CardHead>
        {big ? (
          <>
            <p className="display mt-3 truncate text-3xl">{nameOf(big)}</p>
            <p className="mt-1 text-muted">
              <span className="tabular font-semibold text-text">{fmtPpm(big.supplyPpm)}</span> of its supply, {fmtCompactToken(big.amount, big.decimals)} burned {timeAgo(big.at, now)}
            </p>
          </>
        ) : (
          <p className="mt-3 text-muted">{burns.isLoading ? "Reading the burns…" : burns.error ? "The burns could not be read just now." : "Nothing has been burned in the last 24 hours."}</p>
        )}
        <span className="mt-auto pt-4 font-semibold text-sky">{big && big.block !== null ? "See its receipt" : "Open the Village"}</span>
      </Link>

      <Link href="/my-village" className={CARD}>
        <CardHead icon={<Star className="size-4" />}>My Village</CardHead>
        <p className="display mt-3 text-3xl">{watch.mints.length > 0 ? `${fmtCount(watch.mints.length)} ${watch.mints.length === 1 ? "igloo" : "igloos"} followed` : "Follow an igloo"}</p>
        <p className="mt-1 text-muted">{watch.mints.length > 0 ? "See what they have built since you were last here." : "Press the star on any igloo. No wallet needed: the list stays in your browser."}</p>
        <span className="mt-auto pt-4 font-semibold text-sky">Open My Village</span>
      </Link>
    </div>
  );
}

/**
 * The Great Freeze: how much of the main token's supply is burned, against the next milestone.
 * The figure is the supply on Solana. Renders nothing when no main token is set.
 */
export function GreatFreezeBar() {
  const { data, error } = useQuery({ queryKey: ["great-freeze"], queryFn: () => api<GreatFreeze>("/v1/great-freeze"), refetchInterval: 60_000, retry: (count, e) => !(e instanceof ApiError && e.status === 404) && count < 2 });
  if (error || !data || data.burnedPpm === null) return null;
  const percent = Number(data.burnedPpm) / 10_000;
  const next = data.next;
  // The bar runs from nothing burned to the next milestone, so the distance left is what the eye reads.
  const fill = next ? Math.min(100, (percent / next.percent) * 100) : 100;
  const symbol = data.symbol ? `$${data.symbol}` : "the main token";
  return (
    <section aria-labelledby="freeze-title" className="rounded-[22px] border-2 border-line bg-surface px-6 py-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
        <div>
          <h2 id="freeze-title" className="text-2xl">
            The Great Freeze
          </h2>
          <p className="text-muted">
            <span className="display tabular text-2xl text-text">{fmtPpm(data.burnedPpm)}</span> of {symbol} supply burned for good
          </p>
        </div>
        <p className="text-right text-muted">{next ? <>Next: <span className="font-semibold text-text">{next.title}</span> at {next.percent}%</> : "Every milestone has been reached."}</p>
      </div>
      <div className="mt-3 h-4 overflow-hidden rounded-full bg-line-soft" role="progressbar" aria-valuemin={0} aria-valuemax={next?.percent ?? 100} aria-valuenow={Math.min(percent, next?.percent ?? 100)} aria-label={next ? `Supply burned, towards ${next.percent}%` : "Supply burned"}>
        <div className="h-full rounded-full bg-flow" style={{ width: `${Math.max(2, fill)}%` }} />
      </div>
      <p className="mt-2 flex justify-between text-xs text-muted">
        <span>0%</span>
        <span>{next ? `${next.percent}%: ${next.description}` : ""}</span>
      </p>
      <p className="mt-1 text-xs text-muted">{data.note}</p>
    </section>
  );
}

/**
 * A doorway to the Residents from the front page: the newest penguins and how many have
 * moved in. Draws nothing while Residents are closed or the list cannot be read.
 */
export function ResidentsTeaser() {
  const list = useQuery({ queryKey: ["residents", "list", "newest", 4], queryFn: () => api<{ total: number; items: ResidentView[] }>("/v1/residents?sort=newest&limit=4"), staleTime: 60_000, retry: false });
  if (!list.data) return null;
  const { total, items } = list.data;
  return (
    <Link href="/residents" className="flex flex-col items-center gap-5 rounded-[26px] border-2 border-line bg-surface px-6 py-5 hover:border-flow sm:flex-row sm:px-8">
      <span className="flex shrink-0 -space-x-3">
        {(items.length ? items : [{ number: 1, cosmetics: RANK_LOOK.SNOWFLAKE }]).map((r) => (
          <Penguin key={r.number} number={r.number} cosmetics={r.cosmetics} className="size-16 rounded-full border-[3px] border-surface" />
        ))}
      </span>
      <span className="min-w-0 flex-1 text-center sm:text-left">
        <span className="display block text-3xl">{total > 0 ? `${fmtCount(total)} ${total === 1 ? "Resident lives" : "Residents live"} in the Village` : "The Village is taking Residents"}</span>
        <span className="mt-1 block text-lg text-muted">Hold the Village&apos;s token, move in, and your penguin grows with the days you stay. Cosmetic only.</span>
      </span>
      <span className="shrink-0 text-lg font-semibold text-sky">Meet the Residents</span>
    </Link>
  );
}
