"use client";

import { Button } from "@holderflow/ui-igloo";
import { cn } from "@holderflow/ui-igloo/variants";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Crown, Flag } from "lucide-react";
import Link from "next/link";
import { Penguin } from "@/components/penguin";
import { api } from "@/lib/api";
import { fmtCount } from "@/lib/format";
import type { WeekRace } from "@/lib/types";
import { coinName, type CommunityPick, type HallOfFame } from "@/lib/village-types";

const SCARVES = ["blue", "ice", "navy", "snow"];
const utcDay = (iso: string, shift = 0): string => new Date(new Date(iso).getTime() + shift).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** The week's race as a snow track: each igloo's penguin stands as far along as its blocks, measured against the leader. */
export function RaceTrack() {
  const race = useQuery({ queryKey: ["race", "week"], queryFn: () => api<WeekRace>("/v1/race/week"), refetchInterval: 30_000 });
  const hall = useQuery({ queryKey: ["race", "hall"], queryFn: () => api<HallOfFame>("/v1/race/hall-of-fame"), staleTime: 300_000, retry: false });
  const lanes = race.data?.items.slice(0, 6) ?? [];
  if (!race.data || lanes.length === 0) return null;
  const top = lanes[0]!.blocks;
  const king = hall.data?.king?.mint ?? null;
  return (
    <section aria-label="The race on the snow track" className="rounded-[28px] border-2 border-line bg-flow-dim p-4 sm:p-6">
      <ol className="grid gap-2.5">
        {lanes.map((e, i) => {
          const along = 6 + Math.round((e.blocks / top) * 80);
          return (
            <li key={e.mint} className="grid grid-cols-[1fr] items-center gap-x-4 gap-y-1 sm:grid-cols-[12.5rem_1fr_6rem]">
              <Link href={`/coin/${e.mint}`} className="display flex items-center gap-2 truncate text-xl hover:text-sky">
                <span className="text-muted">{e.rank}</span> {coinName(e)}
                {king === e.mint && <Crown className="size-5 shrink-0 text-flow" aria-label="King of the Igloo" />}
              </Link>
              <div className="relative h-14 rounded-full border-2 border-line bg-white">
                <div className="absolute inset-y-0 right-3 flex items-center text-line" aria-hidden>
                  <Flag className="size-6" />
                </div>
                <div className="sled-glide absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: `${along}%` }}>
                  <Penguin number={i + 1} cosmetics={{ scarf: SCARVES[i % SCARVES.length]!, hat: king === e.mint ? "crown" : i === 0 ? "beanie" : "none", item: "none", scene: "snow" }} bare size={54} label={`${coinName(e)}'s penguin, ${fmtCount(e.blocks)} blocks along.`} />
                </div>
              </div>
              <span className="text-base text-muted sm:text-right">
                <span className="tabular font-semibold text-text">{fmtCount(e.blocks)}</span> {e.blocks === 1 ? "block" : "blocks"}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** King of the Igloo: last week's winner. A crown on a drawing, nothing more. */
export function KingOfTheIgloo() {
  const hall = useQuery({ queryKey: ["race", "hall"], queryFn: () => api<HallOfFame>("/v1/race/hall-of-fame"), staleTime: 300_000, retry: false });
  if (!hall.data) return null;
  const { king, crowns, weeks } = hall.data;
  return (
    <section className="grid gap-6 lg:grid-cols-[1fr_1.3fr]">
      <div className="rounded-[28px] border-2 border-flow bg-surface px-6 py-6 text-center">
        <Crown className="mx-auto size-10 text-flow" aria-hidden />
        <p className="mt-2 text-base font-semibold text-muted">King of the Igloo</p>
        {king ? (
          <>
            <p className="display mt-1 text-4xl">
              <Link href={`/coin/${king.mint}`} className="hover:text-sky">
                {coinName(king)}
              </Link>
            </p>
            <p className="mt-2 text-lg text-muted">
              Won the week of {utcDay(king.week)} with {fmtCount(king.blocks)} {king.blocks === 1 ? "block" : "blocks"}. Wears the crown until Monday.
            </p>
          </>
        ) : (
          <p className="mt-2 text-lg text-muted">No week has finished with a block in it yet. The first winner takes the crown on Monday.</p>
        )}
        <p className="mt-4 text-sm text-muted">The crown is a drawing on the map and the track. There is no prize.</p>
      </div>
      <div className="rounded-[28px] border-2 border-line bg-surface px-6 py-6">
        <h2 className="text-3xl">Hall of Fame</h2>
        {weeks.length === 0 ? (
          <p className="mt-3 text-lg text-muted">Empty for now. Every finished week adds its winner here.</p>
        ) : (
          <>
            <ol className="mt-4 grid gap-2">
              {weeks.slice(0, 8).map((w) => (
                <li key={w.start} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-line-soft pb-2 last:border-0">
                  <span className="text-base text-muted">
                    {utcDay(w.start)} to {utcDay(w.end, -86_400_000)}
                  </span>
                  <span className="text-lg">
                    {w.podium.map((p, i) => (
                      <span key={p.mint} className={cn(i === 0 ? "font-semibold" : "text-muted")}>
                        {i > 0 && " · "}
                        {p.place}. {coinName(p)} ({fmtCount(p.blocks)})
                      </span>
                    ))}
                  </span>
                </li>
              ))}
            </ol>
            {crowns.length > 0 && <p className="mt-4 text-base text-muted">Most crowns: {crowns.slice(0, 3).map((c) => `${coinName(c)} (${c.crowns})`).join(", ")}</p>}
          </>
        )}
      </div>
    </section>
  );
}

/** The Community Pick: one vote per Resident per day. Shown beside the race; not part of it. */
export function CommunityPickPanel() {
  const client = useQueryClient();
  const pick = useQuery({ queryKey: ["community-pick"], queryFn: () => api<CommunityPick>("/v1/community-pick"), refetchInterval: 60_000, retry: false });
  const vote = useMutation({ mutationFn: (mint: string) => api("/v1/community-pick", { method: "POST", body: { mint } }), onSettled: () => void client.invalidateQueries({ queryKey: ["community-pick"] }) });
  if (!pick.data) return null;
  const d = pick.data;
  const votesOf = new Map(d.tally.map((t) => [t.mint, t.votes]));
  const most = Math.max(1, ...d.tally.map((t) => t.votes));
  const rows = [...d.candidates].sort((a, b) => (votesOf.get(b.mint) ?? 0) - (votesOf.get(a.mint) ?? 0));
  return (
    <section className="rounded-[28px] border-2 border-line bg-surface px-6 py-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-3xl">Community Pick</h2>
          <p className="mt-1 text-lg text-muted">Residents pick an igloo of the day. One vote each, all votes equal. {fmtCount(d.votes)} {d.votes === 1 ? "vote" : "votes"} today.</p>
        </div>
        {d.yesterday.pick && (
          <p className="rounded-full bg-flow-dim px-4 py-1.5 text-base font-semibold text-sky">
            Yesterday: {coinName(d.yesterday.pick)}
          </p>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="mt-4 text-lg text-muted">No igloo to vote for yet.</p>
      ) : (
        <ul className="mt-5 grid gap-2">
          {rows.map((c) => {
            const votes = votesOf.get(c.mint) ?? 0;
            const mine = d.mine?.vote === c.mint;
            return (
              <li key={c.mint} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr_auto]">
                <Link href={`/coin/${c.mint}`} className="display truncate text-xl hover:text-sky">
                  {coinName(c)}
                </Link>
                <div className="order-3 col-span-2 h-4 rounded-full border-2 border-line bg-white sm:order-none sm:col-span-1" aria-hidden>
                  <div className="h-full rounded-full bg-ice-edge" style={{ width: `${votes === 0 ? 0 : Math.max(4, Math.round((votes / most) * 100))}%` }} />
                </div>
                <span className="flex items-center justify-end gap-3">
                  <span className="tabular text-base text-muted">
                    {fmtCount(votes)} {votes === 1 ? "vote" : "votes"}
                  </span>
                  {d.mine?.canVote ? (
                    <Button size="sm" variant="secondary" loading={vote.isPending && vote.variables === c.mint} disabled={vote.isPending} onClick={() => vote.mutate(c.mint)}>
                      Vote
                    </Button>
                  ) : mine ? (
                    <span className="rounded-full bg-flow px-3 py-1 text-sm font-semibold text-white">Your vote</span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <p role="status" className="mt-4 text-base text-muted">
        {vote.error ? vote.error.message : d.mine ? (d.mine.reason ?? "Pick one. A vote cannot be changed.") : <>Residents vote after signing in on the <Link href="/residents" className="font-semibold text-sky hover:underline">Residents page</Link>.</>}{" "}
        The pick is a star on the map for a day. It is not part of the race and there is no prize.
      </p>
    </section>
  );
}
