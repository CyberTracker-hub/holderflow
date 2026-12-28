"use client";

import { ErrorState, Skeleton } from "@holderflow/ui-igloo";
import { cn } from "@holderflow/ui-igloo/variants";
import { useQuery } from "@tanstack/react-query";
import { Check, Lock, Snowflake } from "lucide-react";
import Link from "next/link";
import { ApiError, api } from "@/lib/api";
import { fmtCompactToken, fmtPpm, timeAgo } from "@/lib/format";
import type { GreatFreeze } from "@/lib/types";

/** The Great Freeze: how much of the main token is burned for good, against cosmetic milestones. */
export function GreatFreezePage() {
  const freeze = useQuery({ queryKey: ["great-freeze"], queryFn: () => api<GreatFreeze>("/v1/great-freeze"), refetchInterval: 60_000, retry: false });
  if (freeze.isLoading) return <Skeleton className="h-96 rounded-[28px]" />;
  if (freeze.error || !freeze.data) {
    const none = freeze.error instanceof ApiError && freeze.error.status === 404;
    return none ? <p className="rounded-[22px] border-2 border-dashed border-line px-6 py-10 text-center text-lg text-muted">There is no main token in this deployment, so there is nothing to freeze yet.</p> : <ErrorState detail={freeze.error?.message ?? "No answer."} onRetry={() => void freeze.refetch()} />;
  }
  const d = freeze.data;
  const known = d.burnedPpm !== null;
  const percent = known ? Number(d.burnedPpm) / 10_000 : 0;
  const end = Math.max(...d.milestones.map((m) => m.percent), 1);
  const symbol = d.symbol ? `$${d.symbol}` : "the main token";
  return (
    <div className="grid gap-10">
      <section className="rounded-[28px] border-2 border-line bg-surface px-6 py-8 sm:px-10">
        <p className="text-lg font-semibold text-muted">Burned for good</p>
        <p className="display mt-1 text-5xl sm:text-7xl">{known ? fmtPpm(d.burnedPpm) : "Unavailable"}</p>
        <p className="mt-2 max-w-[60ch] text-lg text-muted">
          {known
            ? `of ${symbol}'s supply is gone: ${fmtCompactToken(d.supplyBurned ?? d.tokensBurned, d.tokenDecimals)} tokens, read from Solana ${timeAgo(d.asOf)}. The Central Igloo's vault burned ${fmtCompactToken(d.tokensBurned, d.tokenDecimals)} of them.`
            : "Solana could not be read just now, so no figure is shown rather than a guess."}
        </p>
        <div className="relative mt-8 h-9 rounded-full border-2 border-line bg-white" role="progressbar" aria-valuemin={0} aria-valuemax={end} aria-valuenow={Math.min(end, percent)} aria-label={`Burned supply against the last milestone at ${end}%`}>
          <div className="h-full rounded-full bg-flow" style={{ width: `${Math.min(100, (percent / end) * 100)}%` }} />
          {d.milestones.map((m) => (
            <span key={m.percent} className="absolute top-0 h-full w-0.5 bg-line" style={{ left: `${(m.percent / end) * 100}%` }} aria-hidden />
          ))}
        </div>
        <div className="relative mt-1 h-6 text-sm text-muted" aria-hidden>
          <span className="absolute left-0">0%</span>
          {d.milestones.map((m) => (
            <span key={m.percent} className={cn("absolute -translate-x-1/2 last:-translate-x-full", d.next?.percent !== m.percent && m.percent !== end && "hidden sm:block")} style={{ left: `${(m.percent / end) * 100}%` }}>
              {m.percent}%
            </span>
          ))}
        </div>
      </section>

      <section>
        <h2 className="text-4xl sm:text-5xl">The milestones</h2>
        <p className="mt-2 mb-6 max-w-[64ch] text-xl text-muted">Each one opens a new part of the Village when the burned share reaches it. Nothing is burned, minted or changed about the fees to get there.</p>
        <ol className="grid gap-4 md:grid-cols-2">
          {d.milestones.map((m) => {
            const next = d.next?.percent === m.percent;
            return (
              <li key={m.percent} className={cn("flex gap-4 rounded-[22px] border-2 bg-surface px-5 py-5", m.reached ? "border-flow" : next ? "border-ice-edge" : "border-line")}>
                <span className={cn("grid size-14 shrink-0 place-items-center rounded-full", m.reached ? "bg-flow text-white" : next ? "bg-flow-dim text-sky" : "bg-ink text-muted")}>
                  {m.reached ? <Check className="size-7" aria-hidden /> : next ? <Snowflake className="size-7" aria-hidden /> : <Lock className="size-6" aria-hidden />}
                </span>
                <div className="min-w-0">
                  <p className="text-base font-semibold text-muted">
                    {m.percent}% · {m.reached === null ? "unknown right now" : m.reached ? "reached" : next ? `next, ${Math.max(0, m.percent - percent).toFixed(2)} points to go` : "locked"}
                  </p>
                  <p className="display text-2xl">{m.title}</p>
                  <p className="mt-1 text-base text-muted">{m.description}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </section>
      <p className="text-base text-muted">
        {d.note} See the vault and every burn on the <Link href="/central" className="font-semibold text-sky hover:underline">Central Igloo</Link> page.
      </p>
    </div>
  );
}
