"use client";

import type { DamSummaryDto } from "@holderflow/dam/dto";
import { Search } from "lucide-react";
import Link from "next/link";
import { useDeferredValue, useState } from "react";
import { LP_STATUS_TEXT, STAGE_TEXT, ago, fmtQuote, fmtSummary, shortMint, ticker, useRiver } from "@/lib/dam";
import { useNow } from "@/lib/hooks";
import { useMarkets } from "@/lib/v2";
import { Beaver } from "./art";
import { Chip, FollowButton, MiniDam, SimStamp, SplitBadge, TokenMark } from "./bits";

export function SearchBox({ value, onChange, id = "dam-search", label = "Search dams by name, ticker or mint address", placeholder = "Name, ticker or mint" }: { value: string; onChange: (value: string) => void; id?: string; label?: string; placeholder?: string }) {
  return (
    <div className="relative w-full sm:max-w-sm" role="search">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
      <input id={id} type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoComplete="off" spellCheck={false} className="h-11 w-full rounded-md border-2 border-pine bg-surface pr-3 pl-9 text-base placeholder:text-muted/70" />
    </div>
  );
}

function what(dam: DamSummaryDto): string {
  if (dam.stage !== "ACTIVE") return STAGE_TEXT[dam.stage] ?? dam.stage;
  if (dam.engine === "IGLOO_LEGACY") return dam.legacyBlocks === 1 ? "1 Igloo block" : `${dam.legacyBlocks} Igloo blocks`;
  if (dam.sections > 0) return dam.sections === 1 ? "1 section" : `${dam.sections} sections`;
  return LP_STATUS_TEXT[dam.lpStatus] ?? "Nothing built yet";
}

export function DamRow({ dam, now }: { dam: DamSummaryDto; now: number }) {
  const name = ticker(dam);
  return (
    <li className="flex items-center gap-2 py-2.5 sm:gap-4">
      <Link href={`/dam/${dam.mint}`} className="group flex min-w-0 flex-1 items-center gap-3 rounded-md py-1 sm:gap-4">
        <TokenMark dam={dam} size={40} />
        <span className="min-w-0 flex-[1.4]">
          <span className="flex items-baseline gap-2">
            <span className="display truncate text-lg group-hover:underline">{dam.name ?? name}</span>
            <span className="tabular shrink-0 text-sm font-semibold text-muted">{dam.symbol ? `$${dam.symbol}` : ""}</span>
          </span>
          <span className="tabular block truncate text-xs text-muted">{shortMint(dam.mint)}</span>
        </span>
        <span className="hidden w-[8.5rem] shrink-0 md:block">
          <SplitBadge dam={dam} />
        </span>
        <span className="hidden shrink-0 items-center gap-3 sm:flex sm:w-56">
          <MiniDam sections={dam.sections} legacyBlocks={dam.legacyBlocks} />
          <span className="text-sm font-semibold">{what(dam)}</span>
        </span>
        <span className="hidden w-32 shrink-0 text-right lg:block">
          <span className="tabular block text-sm font-semibold">{fmtQuote(dam.reservoir, dam.quote, 2)}</span>
          <span className="block text-xs text-muted">Reservoir</span>
        </span>
        <span className="hidden w-52 shrink-0 text-right xl:block">
          {dam.lastEvent ? (
            <>
              <span className="block truncate text-sm font-semibold">{dam.lastEvent.title}</span>
              <span className="tabular block text-xs text-muted">
                {fmtSummary(dam.lastEvent.summary, dam)}, {ago(dam.lastEvent.at, now)}
              </span>
            </>
          ) : (
            <span className="text-sm text-muted">No events yet</span>
          )}
        </span>
      </Link>
      <span className="flex shrink-0 flex-col items-end gap-1 sm:hidden">
        <SplitBadge dam={dam} />
        <span className="text-xs font-semibold">{what(dam)}</span>
      </span>
      {dam.simulated && <SimStamp className="hidden 2xl:inline-flex" />}
      <FollowButton mint={dam.mint} name={name} />
    </li>
  );
}

/** The dams as a ruled list: quick to scan, searchable by name, ticker or mint. */
export function RiverList({ limit, heading = true, only }: { limit?: number; heading?: boolean; only?: string[] }) {
  const [search, setSearch] = useState("");
  const deferred = useDeferredValue(search.trim());
  const river = useRiver(deferred);
  const now = useNow(30_000);
  const all = river.data?.items ?? [];
  const markets = useMarkets();
  const market = new Map((markets.data?.items ?? []).map((m) => [m.mint, m]));
  const filters = !heading && !only && markets.data?.available === true;
  const [creator, setCreator] = useState("");
  const [stage, setStage] = useState<"ALL" | "NEAR" | "MIGRATED">("ALL");
  const [sort, setSort] = useState<"DEFAULT" | "VOLUME" | "PROGRESS" | "LIQUIDITY">("DEFAULT");
  let shown = only ? all.filter((d) => only.includes(d.mint)) : all;
  if (filters) {
    const needle = creator.trim().toLowerCase();
    if (needle) shown = shown.filter((d) => (market.get(d.mint)?.creator ?? "").toLowerCase().includes(needle));
    // Near migration: on the curve and at least four fifths of the way.
    if (stage === "NEAR") shown = shown.filter((d) => market.get(d.mint)?.migrated === false && (market.get(d.mint)?.progressBps ?? 0) >= 8_000);
    if (stage === "MIGRATED") shown = shown.filter((d) => market.get(d.mint)?.migrated === true);
    const big = (v: string | null | undefined) => BigInt(v ?? "0");
    if (sort === "VOLUME") shown = [...shown].sort((a, b) => (big(market.get(b.mint)?.volume24h) > big(market.get(a.mint)?.volume24h) ? 1 : -1));
    if (sort === "LIQUIDITY") shown = [...shown].sort((a, b) => (big(market.get(b.mint)?.liquidity) > big(market.get(a.mint)?.liquidity) ? 1 : -1));
    if (sort === "PROGRESS") shown = [...shown].sort((a, b) => (market.get(b.mint)?.progressBps ?? 0) - (market.get(a.mint)?.progressBps ?? 0));
  }
  const items = shown.slice(0, limit ?? 500);
  return (
    <section aria-label="Dams">
      {heading && (
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-3xl">Dams on the river</h2>
            <p className="mt-1 text-sm text-muted">{river.data ? `${river.data.total} ${river.data.total === 1 ? "dam" : "dams"}. One per token, told apart by mint address.` : "Reading the river."}</p>
          </div>
          <SearchBox value={search} onChange={setSearch} />
        </div>
      )}
      {!heading && !only && (
        <div className="mb-3">
          <SearchBox value={search} onChange={setSearch} id="river-search" />
        </div>
      )}
      {filters && (
        <div className="mb-3 flex flex-wrap items-end gap-x-4 gap-y-2" aria-label="Market filters">
          <label className="grid gap-1 text-sm">
            <span className="font-semibold">Creator</span>
            <input value={creator} onChange={(e) => setCreator(e.target.value)} placeholder="Creator address" autoComplete="off" spellCheck={false} className="tabular h-10 w-56 max-w-full rounded-md border-2 border-pine bg-surface px-3" />
          </label>
          <div className="flex gap-1" role="group" aria-label="Migration">
            {(
              [
                ["ALL", "All"],
                ["NEAR", "Near migration"],
                ["MIGRATED", "Migrated"],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={stage === id} onClick={() => setStage(id)} className={`h-10 rounded-md border-2 border-pine px-3 text-sm font-semibold ${stage === id ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2"}`}>
                {label}
              </button>
            ))}
          </div>
          <label className="grid gap-1 text-sm">
            <span className="font-semibold">Sort by</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="h-10 rounded-md border-2 border-pine bg-surface px-2 font-semibold">
              <option value="DEFAULT">Latest event</option>
              <option value="VOLUME">Volume, 24 hours</option>
              <option value="PROGRESS">Progress to migration</option>
              <option value="LIQUIDITY">Liquidity</option>
            </select>
          </label>
          <span className="text-xs text-muted">Market figures are a simulated tape.</span>
        </div>
      )}
      {river.isLoading ? (
        <ul className="ledger border-y-2 border-pine" aria-busy>
          {Array.from({ length: 5 }, (_, i) => (
            <li key={i} className="h-[4.25rem] animate-pulse bg-paper-2/60" />
          ))}
        </ul>
      ) : river.isError ? (
        <div className="sheet flex flex-wrap items-center gap-5 p-6">
          <Beaver pose="wave" className="h-24 w-auto" />
          <div>
            <p className="display text-xl">The river could not be read</p>
            <p className="mt-1 max-w-[52ch] text-sm text-muted">The API did not answer. Nothing is wrong with any dam; this page just cannot show them right now.</p>
            <button onClick={() => void river.refetch()} className="mt-3 inline-flex h-10 items-center rounded-md border-2 border-pine bg-surface px-4 text-sm font-semibold hover:bg-paper-2">
              Read it again
            </button>
          </div>
        </div>
      ) : items.length === 0 ? (
        <div className="sheet flex flex-wrap items-center gap-5 p-6">
          <Beaver pose="swim" className="h-20 w-auto" />
          <div>
            <p className="display text-xl">{deferred ? `No dam matches "${deferred}"` : only ? "You are not following any dam yet" : filters && (creator.trim() || stage !== "ALL") ? "No dam matches these filters" : "No dams yet"}</p>
            <p className="mt-1 max-w-[52ch] text-sm text-muted">{deferred ? "Search looks at names, tickers and mint addresses. Two tokens can share a ticker; the mint address never repeats." : only ? "Press the star on any dam to keep it here. The list stays in this browser." : "The first token launched here builds the first one."}</p>
          </div>
        </div>
      ) : (
        <ul className="ledger border-y-2 border-pine">
          {items.map((dam) => (
            <DamRow key={dam.mint} dam={dam} now={now} />
          ))}
        </ul>
      )}
      {river.data && !river.isError && items.some((d) => d.simulated) && <p className="mt-2 text-xs text-muted">Every dam on this list is test data.</p>}
      {river.isFetching && !river.isLoading && <span className="sr-only" role="status">Updating</span>}
      {heading && limit && all.length > limit && (
        <p className="mt-3">
          <Link href="/river" className="font-semibold text-river-deep underline underline-offset-4">
            See all {river.data?.total} dams on the River
          </Link>
        </p>
      )}
    </section>
  );
}

export { Chip };
