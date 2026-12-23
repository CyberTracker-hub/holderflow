"use client";

import { ErrorState, Skeleton } from "@holderflow/ui";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { fmtCompactToken, fmtCount } from "@/lib/format";
import type { BurnDays } from "@/lib/types";

const DAY = 86_400_000;
const WEEKS = 26;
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

/**
 * The last 26 weeks, one square per UTC day, darker the more burns the coin's vault made that
 * day. Days before the coin was registered here are drawn as outlines, so an empty square always
 * means "registered, and no burn that day".
 */
export function BurnCalendar({ mint, decimals, symbol, registeredAt }: { mint: string; decimals: number; symbol: string | null; registeredAt: string }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["token", mint, "burn-days"], queryFn: () => api<BurnDays>(`/v1/tokens/${mint}/burn-days?days=182`), refetchInterval: 120_000 });
  if (isLoading) return <Skeleton className="h-40" />;
  if (error || !data) return <ErrorState detail={error?.message ?? "No answer."} onRetry={() => void refetch()} />;

  const today = Date.parse(`${data.to}T00:00:00Z`);
  // The grid ends with the week that holds today and starts on a Monday.
  const first = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY - (WEEKS - 1) * 7 * DAY;
  const registered = Date.parse(`${registeredAt.slice(0, 10)}T00:00:00Z`);
  const byDay = new Map(data.days.map((d) => [d.day, d]));
  const unit = symbol ? ` ${symbol}` : "";
  const cells = Array.from({ length: WEEKS * 7 }, (_, i) => {
    const at = first + i * DAY;
    const entry = byDay.get(iso(at)) ?? null;
    return { at, entry, future: at > today, before: at < registered };
  });
  const months = Array.from({ length: WEEKS }, (_, week) => {
    const monday = first + week * 7 * DAY;
    // A label over the week in which a month begins.
    const firstOfMonth = Array.from({ length: 7 }, (_, d) => new Date(monday + d * DAY)).find((d) => d.getUTCDate() === 1);
    return firstOfMonth ? firstOfMonth.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) : week === 0 ? new Date(monday).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) : "";
  });

  const live = cells.filter((c) => !c.future && !c.before);
  const active = live.filter((c) => c.entry);
  const busiest = active.reduce<(typeof active)[number] | null>((best, c) => (!best || c.entry!.burns > best.entry!.burns ? c : best), null);
  const summary =
    live.length === 0
      ? "This igloo was registered today."
      : `Burned on ${fmtCount(active.length)} of the ${fmtCount(live.length)} ${live.length === 1 ? "day" : "days"} shown since this igloo was registered.${busiest ? ` Most in one day: ${fmtCount(busiest.entry!.burns)} ${busiest.entry!.burns === 1 ? "burn" : "burns"} on ${longDay(busiest.at)}.` : ""}`;

  return (
    <div className="rounded-[22px] border-2 border-line bg-surface p-5">
      <div className="mx-auto max-w-[760px]">
        <div className="grid gap-[3px] pl-9 text-[11px] text-muted" style={{ gridTemplateColumns: `repeat(${WEEKS}, minmax(0, 1fr))` }} aria-hidden>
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
          <div role="img" aria-label={`Burn calendar. ${summary}`} className="grid flex-1 grid-flow-col gap-[3px]" style={{ gridTemplateRows: "repeat(7, minmax(0, 1fr))", gridTemplateColumns: `repeat(${WEEKS}, minmax(0, 1fr))` }}>
            {cells.map((c) => {
              if (c.future) return <span key={c.at} className="aspect-square" />;
              const fill = c.entry ? shade(c.entry.burns) : null;
              const title = c.before
                ? `${longDay(c.at)}: before this igloo was registered`
                : c.entry
                  ? `${longDay(c.at)}: ${fmtCount(c.entry.burns)} ${c.entry.burns === 1 ? "burn" : "burns"}, ${fmtCompactToken(c.entry.amount, decimals)}${unit} burned`
                  : `${longDay(c.at)}: no burn`;
              return <span key={c.at} title={title} className={`aspect-square rounded-[3px] ${c.before ? "border border-dashed border-line-soft" : fill ? "" : "bg-line-soft"}`} style={fill ? { background: fill } : undefined} />;
            })}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs text-muted">
          <p className="text-sm text-text">{summary}</p>
          <ul className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <li className="flex items-center gap-1.5">
              <span className="size-3 rounded-[3px] border border-dashed border-line-soft" aria-hidden /> not registered yet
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
        <p className="mt-2 text-xs text-muted">One square is one day in UTC. It counts burns by this coin's own vault, from the vault's ledger. Hover or long-press a square for the day's figures.</p>
      </div>
    </div>
  );
}
