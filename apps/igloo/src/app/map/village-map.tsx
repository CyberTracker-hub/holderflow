"use client";

import type { RealtimeEvent, ResidentView } from "@holderflow/types";
import { ErrorState, Skeleton } from "@holderflow/ui-igloo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Penguin } from "@/components/penguin";
import { api } from "@/lib/api";
import { fmtCount } from "@/lib/format";
import { useLiveEvents } from "@/lib/hooks";
import type { CampaignSummary } from "@/lib/types";
import { IGLOO_LEVELS, coinName, iglooLevel, type Battles, type CommunityPick, type HallOfFame, type Weather } from "@/lib/village-types";

const C = { paper: "#FDFAF4", white: "#FFFFFF", line: "#B5D9EE", flow: "#3D93C6", flowDim: "#D3E9F6", skyDim: "#E2F0F9", sky: "#1D6C9C", door: "#2F7396", edge: "#7FBFE3", night: "#0F2E40", warm: "#DD8433", text: "#131517", muted: "#5A6672" };
const W = 1200;
const H = 680;
/** The top of the drawing that is shown: the sky above this line is left out. */
const TOP = 130;

/** Where igloos stand, nearest the Central Igloo first. A new igloo takes the next free place. */
const PLOTS: Array<[number, number]> = [
  [600, 560], [430, 452], [770, 452], [330, 330], [870, 330], [390, 568], [810, 568], [250, 446], [950, 446], [500, 652], [700, 652],
  [150, 334], [1050, 334], [190, 566], [1010, 566], [90, 452], [1110, 452], [300, 654], [900, 654], [100, 648], [1100, 648],
];
const WIDTHS = [56, 72, 90, 108, 126];
/** Where Residents' penguins walk: x, y and how far each one strolls. */
const WALKS: Array<[number, number, number]> = [[478, 512, 36], [722, 512, -36], [118, 532, 44], [1082, 536, -44], [286, 614, 36], [914, 614, -36]];

const WEATHER_TEXT: Record<Weather["kind"], string> = { STILL: "A still sky", SNOW: "Snow", NORTHERN_LIGHTS: "Northern lights", ICE_STORM: "Ice storm" };

function Igloo({ x, y, w, level, central = false }: { x: number; y: number; w: number; level: number; central?: boolean }) {
  const h = w * 0.62;
  const dome = `M${x - w / 2} ${y}A${w / 2} ${h} 0 0 1 ${x + w / 2} ${y}Z`;
  if (level === 0) {
    // A foundation: the outline of a dome and its first three blocks.
    return (
      <g>
        <ellipse cx={x} cy={y + 2} rx={w * 0.62} ry={w * 0.1} fill={C.flowDim} />
        <path d={dome} fill="none" stroke={C.edge} strokeWidth="2" strokeDasharray="5 5" />
        {[-1, 0, 1].map((i) => (
          <rect key={i} x={x + i * (w / 3) - w / 7} y={y - w / 6} width={w / 3.5} height={w / 6} rx="3" fill={C.white} stroke={C.edge} strokeWidth="2" />
        ))}
      </g>
    );
  }
  const door = w * 0.2;
  return (
    <g>
      <ellipse cx={x} cy={y + 2} rx={w * 0.62} ry={w * 0.1} fill={C.flowDim} />
      <path d={dome} fill={C.white} stroke={C.edge} strokeWidth={central ? 4 : 2.5} />
      <path d={`M${x - w * 0.43} ${y - h * 0.38}Q${x} ${y - h * 0.5} ${x + w * 0.43} ${y - h * 0.38}M${x - w * 0.3} ${y - h * 0.72}Q${x} ${y - h * 0.82} ${x + w * 0.3} ${y - h * 0.72}`} fill="none" stroke={C.line} strokeWidth={central ? 3 : 1.8} />
      {level >= 2 && <path d={`M${x - w * 0.2} ${y - h * 0.4}V${y - h * 0.74}M${x + w * 0.2} ${y - h * 0.4}V${y - h * 0.74}M${x - w * 0.33} ${y}V${y - h * 0.4}M${x + w * 0.33} ${y}V${y - h * 0.4}`} stroke={C.line} strokeWidth={central ? 3 : 1.8} />}
      <path d={`M${x - door / 2} ${y}V${y - door * 0.7}A${door / 2} ${door / 2} 0 0 1 ${x + door / 2} ${y - door * 0.7}V${y}Z`} fill={C.door} />
      {(level >= 4 || central) && (
        <g>
          <path d={`M${x} ${y - h}V${y - h - w * 0.26}`} stroke={C.door} strokeWidth="3" strokeLinecap="round" />
          <path d={`M${x + 1.5} ${y - h - w * 0.26}l${w * 0.17} ${w * 0.055}l${-w * 0.17} ${w * 0.065}Z`} fill={C.flow} />
        </g>
      )}
    </g>
  );
}

function Tree({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g>
      <rect x={x - 2.5 * s} y={y - 8 * s} width={5 * s} height={8 * s} fill={C.door} />
      <path d={`M${x} ${y - 46 * s}l${15 * s} ${24 * s}h${-30 * s}Z`} fill={C.door} />
      <path d={`M${x} ${y - 34 * s}l${19 * s} ${28 * s}h${-38 * s}Z`} fill={C.door} />
      <path d={`M${x} ${y - 46 * s}l${7 * s} ${11 * s}q${-7 * s} ${4 * s} ${-14 * s} 0Z`} fill={C.white} />
    </g>
  );
}

function Sky({ kind }: { kind: Weather["kind"] }) {
  const stars = [[90, 170], [260, 150], [470, 186], [730, 156], [940, 180], [1110, 152], [180, 214], [1020, 222], [610, 146]];
  if (kind === "NORTHERN_LIGHTS") {
    return (
      <g>
        <rect width={W} height={H} fill={C.night} />
        {stars.map(([x, y]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="2.4" fill={C.white} />
        ))}
        <g transform="translate(0 96)">
        <g className="map-aurora">
          <path d="M-20 150C160 60 320 190 520 110S900 40 1220 130" fill="none" stroke={C.edge} strokeWidth="26" strokeLinecap="round" opacity="0.9" />
          <path d="M-20 200C180 120 340 230 560 160S920 100 1220 180" fill="none" stroke={C.flow} strokeWidth="18" strokeLinecap="round" opacity="0.85" />
          <path d="M-20 104C150 30 330 130 500 66S880 0 1220 84" fill="none" stroke={C.flowDim} strokeWidth="12" strokeLinecap="round" opacity="0.7" />
        </g>
        </g>
      </g>
    );
  }
  return <rect width={W} height={H} fill={kind === "ICE_STORM" ? C.line : C.flowDim} />;
}

function Falling({ kind }: { kind: Weather["kind"] }) {
  if (kind === "SNOW") {
    return (
      <g aria-hidden pointerEvents="none">
        {Array.from({ length: 26 }, (_, i) => (
          <circle key={i} cx={(i * 197 + 40) % W} cy={TOP} r={3 + (i % 3)} fill={C.white} stroke={C.line} strokeWidth="1" className="map-fall" style={{ ["--fall" as string]: `${8 + (i % 5) * 1.7}s`, animationDelay: `${-((i * 1.3) % 9)}s` }} />
        ))}
      </g>
    );
  }
  if (kind === "ICE_STORM") {
    return (
      <g aria-hidden pointerEvents="none" className="map-storm" opacity="0.75">
        {Array.from({ length: 60 }, (_, i) => {
          const x = ((i * 137) % (W + 200)) - 40;
          const y = ((i * 89) % (H + 120)) - 60;
          return <path key={i} d={`M${x} ${y}l-16 16`} stroke={C.white} strokeWidth="3" strokeLinecap="round" />;
        })}
      </g>
    );
  }
  return null;
}

export function VillageMap() {
  const client = useQueryClient();
  const tokens = useQuery({ queryKey: ["tokens", "map"], queryFn: () => api<{ items: CampaignSummary[] }>("/v1/tokens?limit=100"), refetchInterval: 60_000 });
  const weather = useQuery({ queryKey: ["village", "weather"], queryFn: () => api<Weather>("/v1/village/weather"), refetchInterval: 60_000, retry: false });
  const hall = useQuery({ queryKey: ["race", "hall"], queryFn: () => api<HallOfFame>("/v1/race/hall-of-fame"), staleTime: 300_000, retry: false });
  const pick = useQuery({ queryKey: ["community-pick"], queryFn: () => api<CommunityPick>("/v1/community-pick"), staleTime: 60_000, retry: false });
  const battles = useQuery({ queryKey: ["battles"], queryFn: () => api<Battles>("/v1/battles"), staleTime: 30_000, retry: false });
  const residents = useQuery({ queryKey: ["residents", "list", "newest", 8], queryFn: () => api<{ total: number; items: ResidentView[] }>("/v1/residents?sort=newest&limit=8"), staleTime: 60_000, retry: false });
  const [fresh, setFresh] = useState<Record<string, number>>({});
  const scroller = useRef<HTMLDivElement>(null);

  // A burn confirmed while the map is open: that igloo rings once and the counts are read again.
  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      if (event.type !== "burn.confirmed" || !event.mint) return;
      const mint = event.mint;
      setFresh((old) => ({ ...old, [mint]: Date.now() }));
      void client.invalidateQueries({ queryKey: ["tokens", "map"] });
      void client.invalidateQueries({ queryKey: ["village", "weather"] });
      setTimeout(() => setFresh((old) => Object.fromEntries(Object.entries(old).filter(([, at]) => Date.now() - at < 5_500))), 6_000);
    },
    [client],
  );
  useLiveEvents(onEvent);

  // On a narrow screen the map is wider than the window: start in the middle, on the Central Igloo.
  useEffect(() => {
    const el = scroller.current;
    if (el && tokens.data) el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
  }, [tokens.data]);

  if (tokens.isLoading) return <Skeleton className="aspect-[1200/550] w-full rounded-[28px]" />;
  if (tokens.error || !tokens.data) return <ErrorState detail={tokens.error?.message ?? "No answer."} onRetry={() => void tokens.refetch()} />;

  const all = [...tokens.data.items].sort((a, b) => a.registeredAt.localeCompare(b.registeredAt));
  const central = all.find((c) => c.isMain) ?? null;
  const others = all.filter((c) => !c.isMain);
  const placed = others.slice(0, PLOTS.length);
  const kind = weather.data?.kind ?? "STILL";
  const king = hall.data?.king?.mint ?? null;
  const picked = pick.data?.yesterday.pick?.mint ?? null;
  const snowOf = new Map((battles.data?.snowed ?? []).map((s) => [s.mint, s.hits]));
  const dark = kind === "NORTHERN_LIGHTS";

  return (
    <div className="grid gap-6">
      <div ref={scroller} className="overflow-x-auto rounded-[28px] border-2 border-line">
        <svg viewBox={`0 ${TOP} ${W} ${H - TOP}`} className="block w-full min-w-[860px]" role="img" aria-label={`A map of the Village: the Central Igloo and ${others.length} other igloos. ${WEATHER_TEXT[kind]}.`}>
          <Sky kind={kind} />
          <path d={`M0 250Q150 170 330 236T640 222T960 240T${W} 214V${H}H0Z`} fill={dark ? "#1B4A66" : C.line} />
          <path d={`M0 290Q200 236 420 282T820 270T${W} 288V${H}H0Z`} fill={C.skyDim} />
          <path d={`M0 330Q300 290 600 322T${W} 318V${H}H0Z`} fill={C.white} />
          {[[40, 300, 1], [78, 312, 0.7], [1150, 306, 1], [1104, 316, 0.75], [470, 300, 0.8], [745, 296, 0.9], [210, 290, 0.7], [990, 292, 0.7]].map(([x, y, s]) => (
            <Tree key={`${x}`} x={x!} y={y!} s={s} />
          ))}

          {central && (
            <a href={`/coin/${central.mint}`} aria-label={`The Central Igloo, ${coinName(central)}: ${fmtCount(central.blocksBuilt ?? 0)} blocks built.`}>
              <Igloo x={600} y={410} w={230} level={4} central />
              {fresh[central.mint] && <circle cx="600" cy="340" r="120" fill="none" stroke={C.flow} strokeWidth="6" className="map-pulse" />}
              <text x="600" y="438" textAnchor="middle" fontSize="19" fontWeight="700" fill={C.text}>
                The Central Igloo
              </text>
              <text x="600" y="458" textAnchor="middle" fontSize="14" fill={C.muted}>
                {coinName(central)} · {fmtCount(central.blocksBuilt ?? 0)} blocks
              </text>
            </a>
          )}

          {placed.map((c, i) => {
            const [x, y] = PLOTS[i]!;
            const blocks = c.blocksBuilt ?? 0;
            const level = iglooLevel(blocks);
            const w = WIDTHS[level.index]!;
            const top = y - w * 0.62;
            const hits = Math.min(3, snowOf.get(c.mint) ?? 0);
            return (
              <a key={c.mint} href={`/coin/${c.mint}`} aria-label={`${coinName(c)}: ${level.name}, ${fmtCount(blocks)} blocks built.`}>
                <title>{`${coinName(c)} · ${level.name} · ${fmtCount(blocks)} ${blocks === 1 ? "block" : "blocks"}`}</title>
                <Igloo x={x} y={y} w={w} level={level.index} />
                {Array.from({ length: hits }, (_, k) => (
                  <circle key={k} cx={x - w * 0.2 + k * w * 0.2} cy={top + w * 0.2 + (k % 2) * 6} r={w * 0.09} fill={C.skyDim} stroke={C.edge} strokeWidth="1.5" />
                ))}
                {king === c.mint && <path d={`M${x - 15} ${top - 6}l3 -20 9 11 8 -15 8 15 9 -11 3 20Z`} fill={C.white} stroke={C.edge} strokeWidth="2.5" strokeLinejoin="round" />}
                {picked === c.mint && king !== c.mint && <path d={`M${x} ${top - 26}l4.5 9 10 1.5-7.2 7 1.7 10-9-4.7-9 4.7 1.7-10-7.2-7 10-1.5Z`} fill={C.flow} stroke={C.white} strokeWidth="2" strokeLinejoin="round" />}
                {fresh[c.mint] && <circle cx={x} cy={y - w * 0.3} r={w * 0.7} fill="none" stroke={C.flow} strokeWidth="4" className="map-pulse" />}
                <text x={x} y={y + 20} textAnchor="middle" fontSize="14" fontWeight="700" fill={C.text}>
                  {coinName(c).slice(0, 14)}
                </text>
                <text x={x} y={y + 35} textAnchor="middle" fontSize="11.5" fill={C.muted}>
                  {fmtCount(blocks)} {blocks === 1 ? "block" : "blocks"}
                </text>
              </a>
            );
          })}

          {(residents.data?.items ?? []).slice(0, WALKS.length).map((r, i) => {
            const [x, y, stride] = WALKS[i]!;
            return (
              <a key={r.number} href={`/residents/${r.number}`} aria-label={`${r.label}, a Resident of the Village.`}>
                <g className="map-walk" style={{ ["--stride" as string]: `${stride}px`, ["--walk" as string]: `${13 + (i % 4) * 3}s` }}>
                  <g transform={`translate(${x - 21} ${y - 40})`}>
                    <Penguin number={r.number} cosmetics={r.cosmetics} size={42} bare label={r.label} />
                  </g>
                </g>
              </a>
            );
          })}
          <Falling kind={kind} />
        </svg>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <div className="rounded-[22px] border-2 border-line bg-surface px-6 py-5">
          <p className="text-base font-semibold text-muted">Weather over the Village</p>
          <p className="display mt-1 text-3xl">{weather.data ? WEATHER_TEXT[kind] : weather.error ? "Unavailable" : "Reading…"}</p>
          <p className="mt-1 text-base text-muted">
            {weather.data ? `${fmtCount(weather.data.seals)} ${weather.data.seals === 1 ? "seal" : "seals"} and ${fmtCount(weather.data.fractures)} ${weather.data.fractures === 1 ? "fracture" : "fractures"} in the last 24 hours. The sky follows the blocks: many seals bring northern lights, many fractures an ice storm.` : weather.error ? "The last 24 hours could not be read just now." : ""}
          </p>
        </div>
        <div className="rounded-[22px] border-2 border-line bg-surface px-6 py-5">
          <p className="text-base font-semibold text-muted">How an igloo grows</p>
          <ul className="mt-2 grid gap-1 text-base">
            {IGLOO_LEVELS.map((level) => (
              <li key={level.name} className="flex justify-between gap-4">
                <span className="font-semibold">{level.name}</span>
                <span className="text-muted">{level.min === 0 ? "no block yet" : `${level.min}+ ${level.min === 1 ? "block" : "blocks"}`}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-[22px] border-2 border-line bg-surface px-6 py-5">
          <p className="text-base font-semibold text-muted">On the map</p>
          <ul className="mt-2 grid gap-1 text-base text-muted">
            <li>
              <span className="font-semibold text-text">Crown:</span> {hall.data?.king ? `${coinName(hall.data.king)}, King of the Igloo this week` : "last week's race winner, when there is one"}
            </li>
            <li>
              <span className="font-semibold text-text">Star:</span> {pick.data?.yesterday.pick ? `${coinName(pick.data.yesterday.pick)}, yesterday's Community Pick` : "yesterday's Community Pick, when there is one"}
            </li>
            <li>
              <span className="font-semibold text-text">Snow patches:</span> snowballs that landed today
            </li>
            <li>
              <span className="font-semibold text-text">Penguins:</span> {residents.data && residents.data.total > 0 ? `the newest of ${fmtCount(residents.data.total)} Residents` : "Residents, once someone moves in"}
            </li>
          </ul>
        </div>
      </div>
      {others.length > placed.length && (
        <p className="text-center text-lg text-muted">
          {fmtCount(others.length - placed.length)} more igloos are not on the map yet. <Link href="/explore" className="font-semibold text-sky hover:underline">See every igloo</Link>
        </p>
      )}
      <p className="text-center text-base text-muted">The size of an igloo follows the blocks its own vault has built. Crowns, stars, snow and weather are drawings: they change nothing about a coin.</p>
    </div>
  );
}
