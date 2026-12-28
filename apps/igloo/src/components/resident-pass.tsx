import { RESIDENT_ACHIEVEMENTS, RESIDENT_RANKS, rankIndex, type ResidentRankKey, type ResidentView } from "@holderflow/types";
import { cn } from "@holderflow/ui-igloo/variants";
import { Award, Check, Pause } from "lucide-react";
import { Penguin, RANK_LOOK, rankName } from "./penguin";

const utcDate = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The Resident Pass: the penguin, the number, the rank and the days the server has counted. No wallet, no balance. */
export function ResidentPass({ r, animate = false, className }: { r: ResidentView; animate?: boolean; className?: string }) {
  return (
    <article className={cn("grid gap-6 rounded-[28px] border-2 border-line bg-surface p-5 sm:grid-cols-[13rem_1fr] sm:items-center sm:p-7", className)}>
      <Penguin number={r.number} cosmetics={r.cosmetics} animate={animate} className="mx-auto w-52 max-w-full rounded-[22px]" />
      <div className="min-w-0 text-center sm:text-left">
        <p className="text-base font-semibold text-muted">Resident Pass</p>
        <h2 className="mt-1 text-4xl sm:text-5xl">{r.label}</h2>
        <p className="mt-3 flex flex-wrap items-center justify-center gap-2 sm:justify-start">
          <span className="rounded-full bg-flow px-4 py-1.5 text-base font-semibold text-white">{rankName(r.rank)}</span>
          <span className="rounded-full bg-flow-dim px-4 py-1.5 text-base font-semibold text-sky">
            {r.days} {r.days === 1 ? "day" : "days"} counted
          </span>
          {!r.qualifies && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-fracture-dim px-4 py-1.5 text-base font-semibold text-fracture">
              <Pause className="size-4" aria-hidden /> Paused
            </span>
          )}
        </p>
        <p className="mt-3 text-base text-muted">Moved in {utcDate(r.joinedAt)}</p>
      </div>
    </article>
  );
}

export function Achievements({ r }: { r: ResidentView }) {
  if (!r.achievements.length) return null;
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {r.achievements.map((a) => {
        const meta = RESIDENT_ACHIEVEMENTS[a.key];
        if (!meta) return null;
        return (
          <li key={a.key} className="flex items-start gap-3 rounded-[22px] border-2 border-line bg-surface px-5 py-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-flow-dim text-sky">
              <Award className="size-5" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block text-lg font-semibold">{meta.name}</span>
              <span className="block text-base text-muted">{meta.line}</span>
              <span className="block text-sm text-muted">{utcDate(a.earnedAt)}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** How a penguin grows: the six ranks, with the one reached marked when a rank is given. */
export function RankLadder({ reached, number = 1 }: { reached?: ResidentRankKey; number?: number }) {
  const at = reached ? rankIndex(reached) : -1;
  return (
    <ol className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-6">
      {RESIDENT_RANKS.map((rank, i) => (
        <li key={rank.key} className={cn("relative rounded-[22px] border-2 bg-surface p-3 text-center", i === at ? "border-flow" : "border-line")}>
          {reached && i <= at && (
            <span className="absolute top-1.5 right-1.5 grid size-7 place-items-center rounded-full bg-flow text-white" aria-label="Reached">
              <Check className="size-4" aria-hidden />
            </span>
          )}
          <Penguin number={number} cosmetics={RANK_LOOK[rank.key]} className={cn("w-full rounded-[16px]", reached && i > at && "opacity-45")} label={`A ${rank.name} penguin.`} />
          <p className="display mt-3 text-xl">{rank.name}</p>
          <p className="text-base text-muted">{rank.minDays === 0 ? "Day 1" : `${rank.minDays} days`}</p>
        </li>
      ))}
    </ol>
  );
}
