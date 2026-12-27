"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { PHONE_VALLEY, VALLEY, WIDE_VALLEY, bankX, layDam, type Valley } from "@/lib/dam-layout";
import { Beaver, INK, PAPER, PAPER_2, Pine, RIVER, SIGNAL, TIMBER, TIMBER_DARK, TIMBER_LIGHT, WATER, type BeaverPose } from "./art";

export interface SceneSection {
  id: string;
  /** What a screen reader hears for this log, and the tooltip. */
  label: string;
  /** Where its receipt opens. */
  href: string;
}

export interface DamSceneProps {
  sections: SceneSection[];
  /** Igloo blocks from before DAM, drawn as an ice course under the timber. Never counted as sections. */
  legacyBlocks?: number;
  stage?: "TOKEN_CREATED" | "FEE_SETUP_INCOMPLETE" | "ACTIVE";
  /** 0 to 1: how high the Reservoir stands. */
  water?: number;
  /** The section that was just built: its log is pulled into place once. */
  fresh?: string | null;
  beaver?: BeaverPose | null;
  valley?: Valley;
  className?: string;
  /** Names the drawing for assistive technology. */
  title: string;
  /** Shown under the crest: "3 sections". Omit to draw none. */
  caption?: string | null;
  showGauge?: boolean;
  /** Draw the dashed outlines of the next logs. Off for a vault that builds no sections. */
  ghosts?: boolean;
  /** What pressing a log does, said after its label. A log opens a receipt unless the drawing says otherwise. */
  action?: string;
  /** What one log stands for when several share a log: "sections" unless the drawing says otherwise. */
  unit?: string;
}

const ink = { stroke: INK, strokeWidth: 2.5, strokeLinejoin: "round", strokeLinecap: "round" } as const;

/**
 * A dam as a working drawing, seen from downstream. Every log is a permanent section and a link
 * to the receipt that proves it; the small orange tag on its cut end is the marker. Water behind
 * the dam stands as high as the Reservoir. Nothing here moves because a price moved.
 */
export function DamScene({ sections, legacyBlocks = 0, stage = "ACTIVE", water = 0, fresh = null, beaver = "place", valley: v = VALLEY, className, title, caption, showGauge = true, ghosts = true, action = "Open the receipt.", unit = "sections" }: DamSceneProps) {
  const uid = useId().replace(/:/g, "");
  const iceCourses = legacyBlocks > 0 ? 1 : 0;
  const { logs, next } = layDam(sections, v, iceCourses);
  const [played, setPlayed] = useState<string | null>(null);
  const animating = fresh !== null && played !== fresh;
  useEffect(() => {
    if (!fresh) return;
    // The pull lasts 1.6 s; after that the log is simply part of the dam.
    const timer = setTimeout(() => setPlayed(fresh), 1_700);
    return () => clearTimeout(timer);
  }, [fresh]);

  const waterY = v.bedY - 14 - water * (v.bedY - v.crestY - 40);
  const wl = bankX(v, waterY, "left");
  const wr = bankX(v, waterY, "right");
  const wave = (() => {
    const step = (wr - wl) / 8;
    let d = `M${wl} ${waterY}`;
    for (let i = 0; i < 8; i++) d += `q${step / 2} ${i % 2 === 0 ? -5 : 5} ${step} 0`;
    return d;
  })();
  const r = v.courseHeight / 2 - 1.5;
  const iceY = v.bedY - v.courseHeight / 2;
  const iceLeft = bankX(v, iceY, "left") - 6;
  const iceRight = bankX(v, iceY, "right") + 6;
  const iceCount = Math.min(Math.max(legacyBlocks, 0), 7);
  // The count sits above everything drawn in the dam, the outlines of the next logs included.
  const outlined = stage === "ACTIVE" && ghosts ? next : [];
  const drawn = [...logs.map((l) => l.slot.y), ...(logs.length > 0 ? outlined.map((slot) => slot.y) : [])];
  const top = drawn.length > 0 ? Math.min(...drawn) - r : v.bedY - (iceCourses ? v.courseHeight : 0);
  const beaverW = Math.min(150, Math.max(84, v.width - v.rightTopX + 54));

  return (
    <svg viewBox={`0 0 ${v.width} ${v.height}`} role="group" aria-label={title} className={className} preserveAspectRatio={v.width > 1200 ? "xMaxYMin slice" : "xMidYMid meet"}>
      <defs>
        <clipPath id={`valley-${uid}`}>
          <path d={`M${v.leftTopX} ${v.crestY}L${v.leftBedX} ${v.bedY}H${v.rightBedX}L${v.rightTopX} ${v.crestY}Z`} />
        </clipPath>
      </defs>

      {/* water held behind the dam */}
      <g clipPath={`url(#valley-${uid})`}>
        <path d={`${wave}V${v.bedY}H${wl - 40}Z`} fill={WATER} className="dam-water" />
        <path d={wave} fill="none" stroke={RIVER} strokeWidth="2.500" strokeLinecap="round" />
        <path d={`M${wl + 30} ${waterY + 16}h34M${(wl + wr) / 2 - 10} ${waterY + 26}h44M${wr - 80} ${waterY + 14}h30`} stroke={RIVER} strokeWidth="2" strokeLinecap="round" opacity=".55" />
      </g>

      {/* the two banks, cut through */}
      <path d={`M0 ${v.crestY}H${v.leftTopX}L${v.leftBedX} ${v.bedY}H${v.rightBedX}L${v.rightTopX} ${v.crestY}H${v.width}V${v.height}H0Z`} fill={PAPER_2} />
      <path d={`M0 ${v.crestY}H${v.leftTopX}L${v.leftBedX} ${v.bedY}H${v.rightBedX}L${v.rightTopX} ${v.crestY}H${v.width}`} fill="none" {...ink} strokeWidth={3} />
      {/* ground hatching along the cut, as on a section drawing */}
      <g stroke={INK} strokeWidth="1.300" opacity=".32" strokeLinecap="round">
        {Array.from({ length: 9 }, (_, i) => {
          const y = v.crestY + 26 + i * ((v.bedY - v.crestY - 30) / 8);
          const xl = bankX(v, y, "left");
          const xr = bankX(v, y, "right");
          return <path key={i} d={`M${xl - 8} ${y}l-16 14M${xl - 30} ${y + 4}l-12 10M${xr + 8} ${y}l16 14M${xr + 30} ${y + 4}l12 10`} />;
        })}
        <path d={`M${v.leftBedX + 20} ${v.bedY + 12}l-12 12M${(v.leftBedX + v.rightBedX) / 2} ${v.bedY + 12}l-12 12M${v.rightBedX - 20} ${v.bedY + 12}l-12 12M${v.leftBedX + 80} ${v.bedY + 26}l-10 10M${v.rightBedX - 70} ${v.bedY + 28}l-10 10`} />
      </g>
      {v.leftTopX >= 80 && <Pine x={v.leftTopX - 58} y={v.crestY - 12} s={1.15} />}
      <Pine x={Math.max(14, v.leftTopX - 30)} y={v.crestY - 9} s={0.8} />
      {v.width > 1000 && v.width <= 1200 && (
        <g>
          <Pine x={v.leftTopX - 230} y={v.crestY - 13} s={1.2} />
          <Pine x={v.rightTopX + 250} y={v.crestY - 12} s={1.1} />
          <Pine x={v.rightTopX + 276} y={v.crestY - 9} s={0.8} />
        </g>
      )}
      {v.width > 1200 && (
        <g>
          <Pine x={v.leftTopX - 520} y={v.crestY - 14} s={1.3} />
          <Pine x={v.leftTopX - 488} y={v.crestY - 10} s={0.9} />
          <Pine x={v.leftTopX - 610} y={v.crestY - 9} s={0.75} />
          <Pine x={v.leftTopX - 700} y={v.crestY - 12} s={1.1} />
        </g>
      )}

      {/* staked out: before anything is built */}
      {stage !== "ACTIVE" && (
        <g>
          <path d={`M${v.leftTopX + 6} ${v.crestY - 4}v-26M${v.rightTopX - 6} ${v.crestY - 4}v-26`} {...ink} />
          <path d={`M${v.leftTopX + 6} ${v.crestY - 26}H${v.rightTopX - 6}`} stroke={SIGNAL} strokeWidth="2.500" strokeDasharray="9 7" strokeLinecap="round" />
          <path d={`M${v.leftTopX + 6} ${v.crestY - 30}h12l-4 4 4 4h-12ZM${v.rightTopX - 6} ${v.crestY - 30}h-12l4 4-4 4h12Z`} fill={SIGNAL} {...ink} strokeWidth={1.8} />
        </g>
      )}

      {/* ice blocks from before DAM */}
      {iceCourses > 0 && (
        <g aria-hidden>
          {Array.from({ length: iceCount }, (_, i) => {
            const w = (iceRight - iceLeft) / iceCount;
            return <rect key={i} x={iceLeft + w * i + 1.5} y={iceY - r} width={w - 3} height={r * 2} rx="3" fill="#D7E8EE" {...ink} strokeWidth={2} />;
          })}
        </g>
      )}

      {/* a foundation, when the dam is active and nothing is built yet */}
      {stage === "ACTIVE" && logs.length === 0 && iceCourses === 0 && (
        <g aria-hidden>
          {[0, 1, 2, 3, 4].map((i) => {
            const w = (v.rightBedX - v.leftBedX + 8) / 5;
            return <ellipse key={i} cx={v.leftBedX - 4 + w * (i + 0.5)} cy={v.bedY - 7} rx={w / 2 - 3} ry={8} fill="#E0D9C3" {...ink} strokeWidth={2} />;
          })}
        </g>
      )}

      {/* where the next logs will go */}
      {stage === "ACTIVE" &&
        ghosts &&
        next.map((slot) => <rect key={slot.index} x={slot.x + 2} y={slot.y - r} width={slot.length - 4} height={r * 2} rx={r} fill="none" stroke={INK} strokeWidth="1.500" strokeDasharray="5 6" opacity=".4" />)}

      {/* the logs: one permanent section each */}
      {logs.map((log) => {
        const { slot, items } = log;
        const first = items[0]!;
        const isFresh = animating && items.some((s) => s.id === fresh);
        const label = items.length === 1 ? first.label : `${items.length} ${unit}, from ${first.label}`;
        return (
          <Link key={slot.index} href={first.href} aria-label={`${label}. ${action}`} className={`dam-log ${isFresh ? "dam-log-in" : ""}`} style={isFresh ? ({ "--from-x": `${v.rightTopX - slot.x + 40}px`, "--from-y": `${v.crestY - slot.y - 30}px` } as React.CSSProperties) : undefined}>
            <title>{label}</title>
            <rect x={slot.x + 1.5} y={slot.y - r} width={slot.length - 3} height={r * 2} rx={r} fill={TIMBER} {...ink} />
            <path d={`M${slot.x + r + 4} ${slot.y - r * 0.55}h${slot.length - r * 4}`} stroke={TIMBER_LIGHT} strokeWidth="2" strokeLinecap="round" />
            <path d={`M${slot.x + r * 2} ${slot.y + r * 0.35}h${slot.length * 0.3}`} stroke={TIMBER_DARK} strokeWidth="1.800" strokeLinecap="round" />
            <circle cx={slot.x + slot.length - r - 1.5} cy={slot.y} r={r} fill={TIMBER_LIGHT} {...ink} />
            <circle cx={slot.x + slot.length - r - 1.5} cy={slot.y} r={r * 0.48} fill="none" stroke={TIMBER} strokeWidth="1.500" />
            {/* the marker */}
            <rect x={slot.x + 9} y={slot.y - 4.500} width="11" height="9" rx="1.500" fill={SIGNAL} stroke={INK} strokeWidth="1.600" className="dam-log-tag" />
          </Link>
        );
      })}

      {/* staff gauge on the left bank */}
      {showGauge && (
        <g aria-hidden>
          <path d={`M${v.leftTopX - 14} ${v.crestY + 6}V${waterY}`} stroke={INK} strokeWidth="1.500" opacity=".5" />
          <path d={`M${wl - 26} ${waterY}h18`} stroke={RIVER} strokeWidth="3" strokeLinecap="round" />
          <path d={`M${wl - 8} ${waterY}l-7-4v8Z`} fill={RIVER} />
        </g>
      )}

      {/* dimension line over the crest */}
      {caption && (
        <g aria-hidden>
          <path d={`M${bankX(v, top, "left")} ${top - 14}H${bankX(v, top, "right")}`} stroke={INK} strokeWidth="1.300" opacity=".6" />
          <path d={`M${bankX(v, top, "left")} ${top - 19}v10M${bankX(v, top, "right")} ${top - 19}v10`} stroke={INK} strokeWidth="1.300" opacity=".6" />
          <rect x={(v.leftBedX + v.rightBedX) / 2 - caption.length * 4.200 - 8} y={top - 25} width={caption.length * 8.400 + 16} height="22" fill={animating ? PAPER : PAPER} opacity=".92" />
          <text x={(v.leftBedX + v.rightBedX) / 2} y={top - 9} textAnchor="middle" fontSize="14" fontWeight="650" fill={INK} className="tabular">
            {caption}
          </text>
        </g>
      )}

      {/* the builder */}
      {beaver && <Beaver pose={beaver} flip x={Math.min(v.rightTopX - 34, v.width - beaverW + 6)} y={v.crestY - beaverW * 0.875 + 4} width={beaverW} height={beaverW * 0.875} className={animating ? "dam-beaver-pull" : undefined} />}
    </svg>
  );
}

/**
 * The same dam drawn for the screen it is on: a steep valley with large logs on a phone, the
 * standard sheet on a tablet, and (with `wide`) a long sheet on a desktop. Only one is displayed
 * at a time; the hidden ones take no focus.
 */
export function ResponsiveDam({ wide = false, ...props }: Omit<DamSceneProps, "valley" | "className"> & { wide?: boolean }) {
  return (
    <>
      <DamScene {...props} valley={PHONE_VALLEY} className="block h-auto w-full sm:hidden" />
      <DamScene {...props} valley={VALLEY} className={`hidden h-auto w-full sm:block ${wide ? "lg:hidden" : ""}`} />
      {wide && <DamScene {...props} valley={WIDE_VALLEY} className="hidden h-auto w-full lg:block" />}
    </>
  );
}
