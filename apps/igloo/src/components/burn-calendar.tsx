"use client";

import { ErrorState, Skeleton } from "@holderflow/ui-igloo";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmtCompactToken, fmtCount, fmtPpm, fmtSol, fmtToken } from "@/lib/format";
import type { BurnDays } from "@/lib/types";

const DAY = 86_400_000;
const PERIODS = [4, 12, 26, 52] as const;
type Weeks = (typeof PERIODS)[number];
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const longDay = (ms: number): string => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Four steps of the same blue. The thresholds are fixed, so two coins' calendars can be compared. */
const LEVELS: ReadonlyArray<readonly [min: number, percent: number, label: string]> = [
  [30, 100, "30 or more"],
  [10, 72, "10 to 29"],
  [3, 46, "3 to 9"],
  [1, 24, "1 or 2"],
];
const shade = (burns: number): string | null => {
  const level = LEVELS.find(([min]) => burns >= min);
  return level ? `color-mix(in srgb, var(--color-flow) ${level[1]}%, #fff)` : null;
};

/** The shortest period that shows the coin's whole life here, so a new coin is not drawn as a field of empty squares. */
function defaultWeeks(registeredAt: string): Weeks {
  const weeks = (Date.now() - new Date(registeredAt).getTime()) / (7 * DAY);
  return PERIODS.find((p) => weeks < p - 1) ?? 26;
}

/** Longest run of consecutive days, and the run that reaches today or yesterday. */
function streaks(active: number[], today: number): { current: number; longest: number } {
  const days = new Set(active);
  let longest = 0;
  for (const day of days) {
    if (days.has(day - DAY)) continue; // not the start of a run
    let length = 1;
    while (days.has(day + length * DAY)) length++;
    longest = Math.max(longest, length);
  }
  let end = days.has(today) ? today : days.has(today - DAY) ? today - DAY : null;
  let current = 0;
  while (end !== null && days.has(end)) {
    current++;
    end -= DAY;
  }
  return { current, longest };
}

/**
 * One square per UTC day, darker the more burns the coin's vault made that day. Days before the
 * coin was registered here are drawn as outlines, so an empty square always means "registered,
 * and no burn that day". A square can be hovered, focused or tapped for that day's figures.
 */
export function BurnCalendar({ mint, decimals, symbol, registeredAt }: { mint: string; decimals: number; symbol: string | null; registeredAt: string }) {
  const [weeks, setWeeks] = useState<Weeks>(() => defaultWeeks(registeredAt));
  const [picked, setPicked] = useState<number | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["token", mint, "burn-days", weeks], queryFn: () => api<BurnDays>(`/v1/tokens/${mint}/burn-days?days=${Math.min(371, weeks * 7 + 6)}`), refetchInterval: 120_000 });
  if (isLoading) return <Skeleton className="h-56 rounded-[22px]" />;
  if (error || !data) return <ErrorState detail={error?.message ?? "No answer."} onRetry={() => void refetch()} />;

  const today = Date.parse(`${data.to}T00:00:00Z`);
  // The grid ends with the week that holds today and starts on a Monday.
  const first = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY - (weeks - 1) * 7 * DAY;
  const registered = Date.parse(`${registeredAt.slice(0, 10)}T00:00:00Z`);
  const byDay = new Map(data.days.map((d) => [d.day, d]));
  const unit = symbol ? ` ${symbol}` : "";
  const cells = Array.from({ length: weeks * 7 }, (_, i) => {
    const at = first + i * DAY;
    return { at, entry: byDay.get(iso(at)) ?? null, future: at > today, before: at < registered };
  });
  const months = Array.from({ length: weeks }, (_, week) => {
    const monday = first + week * 7 * DAY;
    const firstOfMonth = Array.from({ length: 7 }, (_, d) => new Date(monday + d * DAY)).find((d) => d.getUTCDate() === 1);
    return firstOfMonth ? firstOfMonth.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) : week === 0 ? new Date(monday).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) : "";
  });

  const live = cells.filter((c) => !c.future && !c.before);
  const active = live.filter((c) => c.entry);
  const run = streaks(active.map((c) => c.at), today);
  const burns = active.reduce((n, c) => n + c.entry!.burns, 0);
  const largest = active.reduce<(typeof active)[number] | null>((best, c) => (!best || BigInt(c.entry!.amount) > BigInt(best.entry!.amount) ? c : best), null);
  const stats: Array<[string, string, string?]> = [
    ["Active burn days", `${fmtCount(active.length)} of ${fmtCount(live.length)}`, "days since it was registered, in this period"],
    ["Current streak", `${fmtCount(run.current)} ${run.current === 1 ? "day" : "days"}`, run.current > 0 ? "in a row, up to today or yesterday" : "no burn today or yesterday"],
    ["Longest streak", `${fmtCount(run.longest)} ${run.longest === 1 ? "day" : "days"}`],
    ["Largest daily burn", largest ? `${fmtCompactToken(largest.entry!.amount, decimals)}${unit}` : "—", largest ? longDay(largest.at) : undefined],
    ["Total burns", fmtCount(burns)],
    ["Burns per active day", active.length ? (burns / active.length).toLocaleString("en-US", { maximumFractionDigits: 1 }) : "—"],
  ];
  const summary = live.length === 0 ? "This igloo was registered today." : `Burned on ${fmtCount(active.length)} of the ${fmtCount(live.length)} ${live.length === 1 ? "day" : "days"} shown since this igloo was registered.`;
  const chosen = picked === null ? null : (cells.find((c) => c.at === picked) ?? null);
  const supply = data.tokenSupply ? BigInt(data.tokenSupply) : 0n;
  // Small squares when there are many weeks, and never wider than is comfortable when there are few.
  const maxWidth = { 4: 190, 12: 420, 26: 760, 52: 1100 }[weeks];

  return (
    <div className="rounded-[22px] border-2 border-line bg-surface p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Period shown" className="flex flex-wrap gap-1.5">
          {PERIODS.map((p) => (
            <button key={p} type="button" aria-pressed={weeks === p} onClick={() => (setWeeks(p), setPicked(null))} className={`rounded-full border-2 px-3.5 py-1 text-sm font-semibold ${weeks === p ? "border-flow bg-flow-dim text-sky" : "border-line-soft hover:border-flow"}`}>
              {p} weeks
            </button>
          ))}
        </div>
        <p className="text-sm text-muted">{summary}</p>
      </div>

      <div className="mx-auto" style={{ maxWidth }}>
        <div className="grid gap-[3px] pl-9 text-[11px] text-muted" style={{ gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` }} aria-hidden>
          {months.map((label, i) => (
            <span key={i} className="overflow-visible whitespace-nowrap">
              {label}
            </span>
          ))}
        </div>
        <div className="mt-1 flex gap-2">
          <div className="grid w-7 shrink-0 grid-rows-7 gap-[3px] text-[11px] leading-none text-muted" aria-hidden>
            {["Mon", "", "Wed", "", "Fri", "", "Sun"].map((d, i) => (
              <span key={i} className="flex items-center">
                {d}
              </span>
            ))}
          </div>
          <div role="group" aria-label={`Burn calendar. ${summary}`} className="grid flex-1 grid-flow-col gap-[3px]" style={{ gridTemplateRows: "repeat(7, minmax(0, 1fr))", gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` }}>
            {cells.map((c) => {
              if (c.future) return <span key={c.at} className="aspect-square" />;
              const fill = c.entry ? shade(c.entry.burns) : null;
              const label = c.before ? `${longDay(c.at)}: before this igloo was registered` : c.entry ? `${longDay(c.at)}: ${fmtCount(c.entry.burns)} ${c.entry.burns === 1 ? "burn" : "burns"}` : `${longDay(c.at)}: no burn`;
              return (
                <button
                  key={c.at}
                  type="button"
                  aria-label={label}
                  aria-pressed={picked === c.at}
                  onMouseEnter={() => setPicked(c.at)}
                  onFocus={() => setPicked(c.at)}
                  onClick={() => setPicked(c.at)}
                  className={`aspect-square rounded-[3px] outline-offset-1 ${c.before ? "border border-dashed border-line" : fill ? "" : "bg-line-soft"} ${picked === c.at ? "ring-2 ring-[var(--color-sky)]" : ""}`}
                  style={fill ? { background: fill } : undefined}
                />
              );
            })}
          </div>
        </div>
        <ul className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 pl-9 text-xs text-muted">
          <li className="flex items-center gap-1.5">
            <span className="size-3 rounded-[3px] border border-dashed border-line" aria-hidden /> not registered yet
          </li>
          <li className="flex items-center gap-1.5">
            <span className="size-3 rounded-[3px] bg-line-soft" aria-hidden /> no burn
          </li>
          {[...LEVELS].reverse().map(([min, , label]) => (
            <li key={min} className="flex items-center gap-1.5">
              <span className="size-3 rounded-[3px]" style={{ background: shade(min)! }} aria-hidden /> {label}
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-4 min-h-[4.5rem] rounded-lg border border-line bg-ink px-4 py-3 text-sm" aria-live="polite">
        {!chosen ? (
          <p className="text-muted">Hover, focus or tap a square for that day's figures. One square is one day in UTC, counted from this vault's ledger.</p>
        ) : chosen.before ? (
          <p>
            <span className="font-bold">{longDay(chosen.at)}</span> <span className="text-muted">· before this igloo was registered here.</span>
          </p>
        ) : !chosen.entry ? (
          <p>
            <span className="font-bold">{longDay(chosen.at)}</span> <span className="text-muted">· registered, and no burn that day.</span>
          </p>
        ) : (
          <>
            <p className="flex flex-wrap gap-x-4 gap-y-1">
              <span className="font-bold">{longDay(chosen.at)}</span>
              <span className="tabular">
                {fmtCount(chosen.entry.burns)} {chosen.entry.burns === 1 ? "burn" : "burns"}
              </span>
              <span className="tabular">
                {fmtToken(chosen.entry.amount, decimals)}
                {unit} burned
              </span>
              {chosen.entry.solSpentLamports !== undefined && chosen.entry.solSpentLamports !== "0" && <span className="tabular">{fmtSol(chosen.entry.solSpentLamports)} spent buying</span>}
              {supply > 0n && <span className="tabular">{fmtPpm(((BigInt(chosen.entry.amount) * 1_000_000n) / supply).toString())} of the registered supply</span>}
            </p>
            {chosen.entry.blocks && chosen.entry.blocks.length > 0 && (
              <p className="mt-1.5 flex flex-wrap gap-x-2 gap-y-1 text-muted">
                Receipts:
                {chosen.entry.blocks.slice(0, 12).map((n) => (
                  <Link key={n} href={`/coin/${mint}/block/${n}`} className="tabular text-sky hover:underline">
                    #{n}
                  </Link>
                ))}
                {chosen.entry.blocks.length > 12 && <span>and {fmtCount(chosen.entry.blocks.length - 12)} more in the block list</span>}
              </p>
            )}
          </>
        )}
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-3">
        {stats.map(([label, value, sub]) => (
          <div key={label} className="bg-ink px-4 py-3">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="display tabular mt-0.5 text-xl">{value}</dd>
            {sub && <dd className="text-xs text-muted">{sub}</dd>}
          </div>
        ))}
      </dl>
    </div>
  );
}
