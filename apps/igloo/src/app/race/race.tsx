"use client";

import { Button, EmptyState, ErrorState, Skeleton } from "@holderflow/ui-igloo";
import { buttonStyles } from "@holderflow/ui-igloo/variants";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmtCompactToken, fmtCount, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import type { RaceEntry, WeekRace } from "@/lib/types";

const nameOf = (e: { symbol: string | null; name: string | null }): string => (e.symbol ? `$${e.symbol}` : (e.name ?? "Unnamed"));
const blocksWord = (n: number): string => `${fmtCount(n)} ${n === 1 ? "block" : "blocks"}`;
const utcDay = (iso: string, shift = 0): string => new Date(new Date(iso).getTime() + shift).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function untilReset(endIso: string, now: number): string {
  const seconds = Math.max(0, Math.floor((new Date(endIso).getTime() - now) / 1000));
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function Row({ e, top, now }: { e: RaceEntry; top: number; now: number }) {
  return (
    <li className="grid grid-cols-[2.75rem_1fr] items-center gap-x-4 rounded-[22px] border-2 border-line bg-surface px-4 py-4 sm:grid-cols-[3.25rem_1fr_auto] sm:px-6">
      <span className={`display grid size-11 place-items-center rounded-full text-xl sm:size-13 ${e.rank === 1 ? "bg-flow text-white" : "bg-sky-dim text-sky"}`} aria-label={`Place ${e.rank}`}>
        {e.rank}
      </span>
      <div className="min-w-0">
        <Link href={`/coin/${e.mint}`} className="display block truncate text-2xl hover:text-sky">
          {nameOf(e)}
        </Link>
        <div className="mt-2 h-3 overflow-hidden rounded-full bg-line-soft" aria-hidden>
          <div className="h-full rounded-full bg-[var(--color-ice-edge)]" style={{ width: `${Math.max(4, Math.round((e.blocks / top) * 100))}%` }} />
        </div>
        <p className="mt-1.5 text-xs text-muted">
          {fmtCompactToken(e.tokensBurned, e.tokenDecimals)}
          {e.symbol ? ` ${e.symbol}` : ""} burned this week{e.lastBlockAt ? ` · last block ${timeAgo(e.lastBlockAt, now)}` : ""}
        </p>
      </div>
      <p className="tabular col-start-2 mt-2 text-lg font-bold sm:col-start-3 sm:mt-0 sm:text-right sm:text-2xl">{blocksWord(e.blocks)}</p>
    </li>
  );
}

export function Race() {
  const now = useNow(30_000);
  const [copied, setCopied] = useState(false);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["race", "week"], queryFn: () => api<WeekRace>("/v1/race/week"), refetchInterval: 30_000 });
  if (isLoading) return <div className="grid gap-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24 rounded-[22px]" />)}</div>;
  if (error || !data) return <ErrorState detail={error?.message ?? "No answer."} onRetry={() => void refetch()} />;

  const top = data.items[0]?.blocks ?? 1;
  const url = typeof window === "undefined" ? "" : `${window.location.origin}/race`;
  const standing = data.items.slice(0, 3).map((e) => `${e.rank}. ${nameOf(e)} (${blocksWord(e.blocks)})`);
  const text = standing.length ? `This week's race on IGLOO:\n${standing.join("\n")}\n\nBlocks each igloo's own vault built since Monday.` : "This week's race on IGLOO has started. No block has been built yet.";
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch {
      /* the address is visible in the browser's address bar */
    }
  };

  return (
    <div className="grid gap-10">
      <p className="text-center">
        <span className="inline-flex flex-col items-center justify-center gap-x-3 rounded-[26px] bg-flow-dim px-7 py-2.5 text-lg sm:flex-row sm:rounded-full">
          <span className="text-muted">
            Week of {utcDay(data.week.start)} to {utcDay(data.week.end, -86_400_000)}, UTC
          </span>
          <span aria-hidden className="hidden sm:inline">
            ·
          </span>
          <span className="font-bold">starts again in {untilReset(data.week.end, now)}</span>
        </span>
      </p>

      <section aria-labelledby="race-standing">
        <h2 id="race-standing" className="sr-only">
          This week's standing
        </h2>
        {data.items.length === 0 ? (
          <EmptyState title="No block has been built this week yet">The first igloo whose vault makes a purchase this week takes the lead. {fmtCount(data.coins)} {data.coins === 1 ? "igloo is" : "igloos are"} in the race.</EmptyState>
        ) : (
          <ol className="grid gap-3">
            {data.items.map((e) => (
              <Row key={e.mint} e={e} top={top} now={now} />
            ))}
          </ol>
        )}
        {data.items.length > 0 && (
          <p className="mt-3 text-sm text-muted">
            {fmtCount(data.items.length)} of {fmtCount(data.coins)} igloos have built this week. An igloo with no block this week is not listed.
          </p>
        )}
      </section>

      {data.central && (
        <section className="rounded-[22px] border-2 border-line bg-sky-dim px-6 py-5">
          <h2 className="text-2xl">The Central Igloo is not in the race</h2>
          <p className="mt-1 text-muted">
            A share of every other igloo's creator fees goes to it, so it is not compared with them.{" "}
            <Link href={`/coin/${data.central.mint}`} className="font-semibold text-sky hover:underline">
              {nameOf(data.central)}
            </Link>{" "}
            has built {blocksWord(data.central.blocks)} this week.
          </p>
        </section>
      )}

      <section aria-labelledby="race-last">
        <h2 id="race-last" className="text-4xl">
          Last week
        </h2>
        <p className="mt-2 mb-5 text-lg text-muted">
          {utcDay(data.previous.start)} to {utcDay(data.previous.end, -86_400_000)}, UTC.
        </p>
        {data.previous.podium.length === 0 ? (
          <p className="rounded-[22px] border-2 border-dashed border-line px-6 py-5 text-muted">No igloo in the race built a block that week.</p>
        ) : (
          <ol className="grid gap-4 sm:grid-cols-3">
            {data.previous.podium.map((e) => (
              <li key={e.mint} className="rounded-[22px] border-2 border-line bg-surface px-6 py-5 text-center">
                <p className="display text-4xl text-sky">{e.rank}</p>
                <Link href={`/coin/${e.mint}`} className="display mt-1 block truncate text-2xl hover:text-sky">
                  {nameOf(e)}
                </Link>
                <p className="tabular mt-1 font-semibold">{blocksWord(e.blocks)}</p>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="race-share" className="grid gap-6 rounded-[22px] border-2 border-line bg-surface p-6 lg:grid-cols-[1.1fr_1fr] lg:items-center">
        <img src="/race/opengraph-image" alt="Share card of this week's race: the top three igloos and their blocks." width={1200} height={630} loading="lazy" className="w-full rounded-[14px] border-2 border-line-soft" />
        <div>
          <h2 id="race-share" className="text-2xl">
            Share the race
          </h2>
          <p className="mt-2 text-muted">This card appears when the page's link is posted on X, Telegram or Discord. Its figures are read when the card is made and are at most a minute old.</p>
          <p className="mt-4 rounded-[14px] bg-sky-dim px-4 py-3 text-sm whitespace-pre-line">{text}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <a href={intent} target="_blank" rel="noreferrer noopener" className={buttonStyles({})}>
              Post on X <ExternalLink className="size-4" aria-hidden />
            </a>
            <Button variant="secondary" onClick={() => void copy()}>
              {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
              {copied ? "Link copied" : "Copy link"}
            </Button>
          </div>
        </div>
      </section>

      <p className="text-sm text-muted">{data.note}</p>
    </div>
  );
}
