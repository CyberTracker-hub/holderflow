"use client";

import { Button, ErrorState, Skeleton } from "@holderflow/ui-igloo";
import { cn } from "@holderflow/ui-igloo/variants";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Penguin } from "@/components/penguin";
import { api } from "@/lib/api";
import { fmtCount } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { coinName, type Battles, type ThrowResult } from "@/lib/village-types";

const RESULT: Record<ThrowResult["outcome"], string> = { HIT: "Direct hit! 2 points.", SPLASH: "A splash on the wall. 1 point.", MISS: "Missed. It landed in the snow." };

function until(iso: string, now: number): string {
  const s = Math.max(0, Math.floor((new Date(iso).getTime() - now) / 1000));
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** A small igloo to throw at. The patches are today's snowballs that landed; they are gone tomorrow. */
function Target({ hits, flying, landed }: { hits: number; flying: boolean; landed: ThrowResult["outcome"] | null }) {
  return (
    <svg viewBox="0 0 200 130" className="w-full" aria-hidden>
      <ellipse cx="100" cy="116" rx="92" ry="10" fill="#D3E9F6" />
      <path d="M22 114A78 74 0 0 1 178 114Z" fill="#FFFFFF" stroke="#7FBFE3" strokeWidth="4" />
      <path d="M40 78Q100 62 160 78M62 50Q100 40 138 50M74 78V52M126 78V52M52 114V80M148 114V80" fill="none" stroke="#B5D9EE" strokeWidth="3" />
      <path d="M86 114V96A14 14 0 0 1 114 96V114Z" fill="#2F7396" />
      {Array.from({ length: Math.min(6, hits) }, (_, i) => (
        <circle key={i} cx={52 + ((i * 37) % 96)} cy={62 + ((i * 23) % 34)} r="9" fill="#E2F0F9" stroke="#7FBFE3" strokeWidth="2" />
      ))}
      {flying && (
        <g className="snowball-fly" style={{ transformBox: "fill-box" }}>
          <circle cx={landed === "MISS" ? 176 : 100} cy={landed === "MISS" ? 112 : 70} r="11" fill="#FFFFFF" stroke="#7FBFE3" strokeWidth="3" />
        </g>
      )}
      {flying && landed && landed !== "MISS" && <circle cx="100" cy="70" r={landed === "HIT" ? 20 : 13} fill="#E2F0F9" stroke="#7FBFE3" strokeWidth="2.5" className="snow-splat" style={{ animationDelay: "650ms" }} />}
    </svg>
  );
}

export function SnowballBattles() {
  const client = useQueryClient();
  const now = useNow(30_000);
  const battles = useQuery({ queryKey: ["battles"], queryFn: () => api<Battles>("/v1/battles"), refetchInterval: 30_000 });
  const [last, setLast] = useState<ThrowResult | null>(null);
  const toss = useMutation({
    mutationFn: (target: string) => api<ThrowResult>("/v1/battles/throw", { method: "POST", body: { target } }),
    onSuccess: (result) => setLast(result),
    onSettled: () => void client.invalidateQueries({ queryKey: ["battles"] }),
  });
  if (battles.isLoading) return <Skeleton className="h-96 rounded-[28px]" />;
  if (battles.error || !battles.data) return <ErrorState detail={battles.error?.message ?? "No answer."} onRetry={() => void battles.refetch()} />;
  const d = battles.data;
  const hitsOf = new Map(d.snowed.map((s) => [s.mint, s.hits]));
  const left = d.mine?.left ?? 0;

  return (
    <div className="grid gap-10">
      <section className="flex flex-col items-center gap-4 rounded-[28px] border-2 border-line bg-surface px-6 py-6 text-center sm:flex-row sm:text-left">
        <div className="flex gap-2" aria-label={d.mine?.resident ? `${left} of ${d.snowballsPerDay} snowballs left today` : `${d.snowballsPerDay} snowballs a day`}>
          {Array.from({ length: d.snowballsPerDay }, (_, i) => (
            <span key={i} className={cn("size-10 rounded-full border-[3px]", d.mine?.resident && i < left ? "border-ice-edge bg-white" : "border-line-soft bg-ink")} />
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <p className="display text-3xl">{d.mine?.resident ? `${left} ${left === 1 ? "snowball" : "snowballs"} left today` : `${d.snowballsPerDay} free snowballs a day`}</p>
          <p className="mt-1 text-lg text-muted">
            {d.mine ? (d.mine.reason ?? "Pick an igloo and throw.") : <>Residents get snowballs. Sign in on the <Link href="/residents" className="font-semibold text-sky hover:underline">Residents page</Link>.</>} New snowballs in {until(d.resetsAt, now)}.
          </p>
        </div>
        <p role="status" aria-live="polite" className={cn("display text-2xl", last ? "text-sky" : "text-muted")}>
          {toss.error ? toss.error.message : last ? RESULT[last.outcome] : ""}
        </p>
      </section>

      <section>
        <h2 className="text-4xl">Pick an igloo</h2>
        <p className="mt-1 mb-5 text-lg text-muted">Snow that lands shows on the igloo until midnight UTC. It is a drawing: the igloo, its token and its blocks are not touched.</p>
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {d.targets.map((t) => {
            const flying = toss.isSuccess && last?.target === t.mint && toss.variables === t.mint;
            return (
              <li key={t.mint} className="rounded-[22px] border-2 border-line bg-surface p-4 text-center">
                <Target key={flying ? `${last?.slot}` : "still"} hits={hitsOf.get(t.mint) ?? 0} flying={flying} landed={flying ? (last?.outcome ?? null) : null} />
                <p className="display mt-2 truncate text-xl">{coinName(t)}</p>
                <p className="text-base text-muted">
                  {fmtCount(hitsOf.get(t.mint) ?? 0)} landed today{t.isMain ? " · Central" : ""}
                </p>
                <Button className="mt-3 w-full" size="sm" variant="secondary" disabled={!d.mine?.canThrow || toss.isPending} loading={toss.isPending && toss.variables === t.mint} onClick={() => toss.mutate(t.mint)}>
                  Throw
                </Button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-[28px] border-2 border-line bg-surface px-6 py-6">
          <h2 className="text-3xl">Today&apos;s throwers</h2>
          {d.throwers.length === 0 ? (
            <p className="mt-3 text-lg text-muted">Nobody has thrown today. The first snowball tops the board.</p>
          ) : (
            <ol className="mt-4 grid gap-2">
              {d.throwers.map((t, i) => (
                <li key={t.resident.number} className="flex items-center gap-3">
                  <span className="display w-7 text-xl text-muted">{i + 1}</span>
                  <Penguin number={t.resident.number} cosmetics={t.resident.cosmetics} className="size-11 rounded-full" />
                  <Link href={`/residents/${t.resident.number}`} className="min-w-0 flex-1 truncate text-lg font-semibold hover:text-sky">
                    {t.resident.label}
                  </Link>
                  <span className="tabular text-base text-muted">
                    <span className="font-semibold text-text">{fmtCount(t.points)}</span> {t.points === 1 ? "point" : "points"} · {t.throws} thrown
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="rounded-[28px] bg-flow-dim px-6 py-6">
          <h2 className="text-3xl">The rules</h2>
          <ul className="mt-3 grid list-disc gap-1.5 pl-6 text-lg">
            <li>Free. Nothing is staked, nothing is won, and snowballs cannot be bought.</li>
            <li>Every Resident above the line gets {d.snowballsPerDay} snowballs a day. They do not carry over.</li>
            <li>The server rolls each throw: {d.odds.hit}% direct hit (2 points), {d.odds.splash}% splash (1 point), {d.odds.miss}% miss.</li>
            <li>Points count for the day&apos;s board only. Nothing about any igloo, token or block changes.</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
