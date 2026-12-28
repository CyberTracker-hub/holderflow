"use client";

import { ErrorState, Skeleton } from "@holderflow/ui-igloo";
import { cn } from "@holderflow/ui-igloo/variants";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmtCompactToken, fmtCount, fmtPpm, fmtSol, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { coinName, type Terminal as TerminalData } from "@/lib/village-types";

const WINDOWS: Array<[string, string]> = [["1h", "1H"], ["6h", "6H"], ["24h", "24H"], ["7d", "7D"], ["30d", "30D"], ["all", "All"]];

/** The Terminal: what every vault did in a window of time. Figures with no source are named as unavailable. */
export function Terminal() {
  const [window, setWindow] = useState("24h");
  const now = useNow(30_000);
  const { data, isLoading, error, refetch, isFetching } = useQuery({ queryKey: ["terminal", window], queryFn: () => api<TerminalData>(`/v1/terminal?window=${window}`), refetchInterval: 30_000, placeholderData: (old) => old });
  const cell = "px-4 py-3 text-right tabular whitespace-nowrap";
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex gap-1 rounded-full border-2 border-line bg-surface p-1.5" role="group" aria-label="Time window">
          {WINDOWS.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={window === key} onClick={() => setWindow(key)} className={cn("rounded-full px-4 py-1.5 text-base font-semibold", window === key ? "bg-flow text-white" : "text-sky hover:bg-sky-dim")}>
              {label}
            </button>
          ))}
        </div>
        <p className="text-base text-muted" role="status">
          {data ? `${data.from ? `Since ${new Date(data.from).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC` : "Whole history"} · read ${timeAgo(data.to, now)}${isFetching ? " · updating" : ""}` : ""}
        </p>
      </div>

      {isLoading ? (
        <Skeleton className="h-96 rounded-[22px]" />
      ) : error || !data ? (
        <ErrorState detail={error?.message ?? "No answer."} onRetry={() => void refetch()} />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[22px] border-2 border-line bg-line md:grid-cols-5">
            {(
              [
                ["Blocks built", fmtCount(data.totals.blocks)],
                ["Seals", fmtCount(data.totals.seals)],
                ["Fractures", fmtCount(data.totals.fractures)],
                ["SOL spent on buybacks", fmtSol(data.totals.solSpentLamports, 3)],
                ["Igloos that built", `${fmtCount(data.totals.active)} of ${fmtCount(data.totals.igloos)}`],
              ] as Array<[string, string]>
            ).map(([label, value]) => (
              <div key={label} className="bg-surface px-5 py-4 last:col-span-2 md:last:col-span-1">
                <dt className="text-sm text-muted">{label}</dt>
                <dd className="display tabular mt-1 text-3xl">{value}</dd>
              </div>
            ))}
          </dl>

          <div className="overflow-x-auto rounded-[22px] border-2 border-line bg-surface">
            <table className="w-full min-w-[760px] text-base">
              <thead>
                <tr className="border-b-2 border-line text-sm text-muted">
                  <th className="px-4 py-3 text-left font-semibold">Igloo</th>
                  {["Blocks", "Seals", "Fractures", "SOL spent", "Burned", "Of supply", "Last block"].map((h) => (
                    <th key={h} className="px-4 py-3 text-right font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <tr key={i.mint} className={cn("border-b border-line-soft last:border-0", i.blocks === 0 && "text-muted")}>
                    <td className="px-4 py-3">
                      <Link href={`/coin/${i.mint}`} className="font-semibold hover:text-sky">
                        {coinName(i)}
                      </Link>
                      {i.isMain && <span className="ml-2 rounded-full bg-flow-dim px-2 py-0.5 text-xs font-semibold text-sky">Central</span>}
                    </td>
                    <td className={cn(cell, "font-semibold")}>{fmtCount(i.blocks)}</td>
                    <td className={cell}>{fmtCount(i.seals)}</td>
                    <td className={cell}>{fmtCount(i.fractures)}</td>
                    <td className={cell}>{fmtSol(i.solSpentLamports, 3)}</td>
                    <td className={cell}>{i.tokensBurned === "0" ? "0" : fmtCompactToken(i.tokensBurned, i.decimals)}</td>
                    <td className={cell}>{i.burnedPpm === null ? "—" : i.burnedPpm === "0" ? "0%" : fmtPpm(i.burnedPpm)}</td>
                    <td className={cell}>{i.lastBlockAt ? timeAgo(i.lastBlockAt, now) : "none"}</td>
                  </tr>
                ))}
                {data.items.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-muted">
                      No igloo is registered yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="rounded-[22px] border-2 border-dashed border-line px-5 py-4">
            <p className="text-base font-semibold">Unavailable here</p>
            <ul className="mt-2 grid gap-1 text-base text-muted">
              {data.unavailable.map((u) => (
                <li key={u.key}>
                  <span className="font-semibold text-text">{u.label}:</span> {u.reason}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-sm text-muted">{data.note}</p>
          </div>
        </>
      )}
    </div>
  );
}
