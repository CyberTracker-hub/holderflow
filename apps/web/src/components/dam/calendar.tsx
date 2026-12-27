"use client";

import { useMemo, useState } from "react";
import { fmtTokens, useCalendar } from "@/lib/dam";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * The build calendar: every UTC day on which the dam bought back, burned, added liquidity or
 * locked LP. Burns from before DAM stay on it. A day's marks are counts; press a day to read them.
 */
export function BuildCalendar({ mint, decimals, symbol }: { mint: string; decimals: number; symbol: string | null }) {
  const calendar = useCalendar(mint);
  const days = calendar.data?.days ?? [];
  const byDay = useMemo(() => new Map(days.map((d) => [d.day, d])), [days]);
  const latest = days.at(-1)?.day ?? new Date().toISOString().slice(0, 10);
  const [month, setMonth] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const shown = month ?? latest.slice(0, 7);
  const [year, m] = shown.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(year, m - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const step = (delta: number) => {
    const d = new Date(Date.UTC(year, m - 1 + delta, 1));
    setMonth(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    setPicked(null);
  };
  const detail = picked ? byDay.get(picked) : null;

  return (
    <section aria-label="Build calendar">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-xl">Build calendar</h3>
        <div className="flex items-center gap-1">
          <button onClick={() => step(-1)} className="grid size-10 place-items-center rounded-md border-2 border-pine bg-surface font-bold hover:bg-paper-2" aria-label="Previous month">
            ‹
          </button>
          <span className="tabular w-40 text-center font-semibold" aria-live="polite">
            {MONTHS[m - 1]} {year}
          </span>
          <button onClick={() => step(1)} className="grid size-10 place-items-center rounded-md border-2 border-pine bg-surface font-bold hover:bg-paper-2" aria-label="Next month">
            ›
          </button>
        </div>
      </div>
      <p className="mt-1 text-sm text-muted">Days are UTC days. Brown: buyback or burn. Blue: liquidity added. Orange: LP locked. Pale blue: Igloo block from before DAM.</p>
      <div className="mt-3 grid grid-cols-7 gap-1 text-center">
        {WEEKDAYS.map((d) => (
          <span key={d} className="map-label py-1">
            {d}
          </span>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <span key={`o${i}`} />
        ))}
        {Array.from({ length: count }, (_, i) => {
          const key = `${shown}-${String(i + 1).padStart(2, "0")}`;
          const d = byDay.get(key);
          const total = d ? d.buybacks + d.burns + d.deposits + d.locks + d.legacyBlocks : 0;
          return (
            <button key={key} disabled={!d} onClick={() => setPicked(picked === key ? null : key)} aria-pressed={picked === key} aria-label={d ? `${key}: ${total} build ${total === 1 ? "event" : "events"}` : `${key}: nothing built`}
              className={`tabular relative h-12 rounded-sm border text-sm ${d ? "border-pine bg-surface font-bold hover:bg-paper-2" : "border-line-soft text-muted/70"} ${picked === key ? "outline-3 outline-signal" : ""}`}>
              {i + 1}
              {d && (
                <span className="absolute inset-x-1 bottom-1 flex justify-center gap-0.5" aria-hidden>
                  {d.buybacks + d.burns > 0 && <i className="h-1.5 flex-1 rounded-full bg-timber" />}
                  {d.deposits > 0 && <i className="h-1.5 flex-1 rounded-full bg-river" />}
                  {d.locks > 0 && <i className="h-1.5 flex-1 rounded-full bg-signal" />}
                  {d.legacyBlocks > 0 && <i className="h-1.5 flex-1 rounded-full border border-pine bg-ice" />}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <p className="tabular mt-3 min-h-6 text-sm" role="status">
        {detail
          ? `${detail.day}: ${[detail.buybacks && `${detail.buybacks} buyback${detail.buybacks === 1 ? "" : "s"}`, detail.burns && `${detail.burns} burn${detail.burns === 1 ? "" : "s"} (${fmtTokens(detail.burned, decimals)}${symbol ? ` $${symbol}` : ""})`, detail.deposits && `${detail.deposits} liquidity deposit${detail.deposits === 1 ? "" : "s"}`, detail.locks && `${detail.locks} LP lock${detail.locks === 1 ? "" : "s"}`, detail.legacyBlocks && `${detail.legacyBlocks} Igloo block${detail.legacyBlocks === 1 ? "" : "s"}`].filter(Boolean).join(", ")}.`
          : calendar.isError
            ? "The calendar could not be read."
            : days.length === 0 && !calendar.isLoading
              ? "Nothing has been built yet."
              : "Press a marked day to read what was built."}
      </p>
    </section>
  );
}
