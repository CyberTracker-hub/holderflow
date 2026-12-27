"use client";

import type { DamSummaryDto } from "@holderflow/dam/dto";
import Link from "next/link";
import { ticker } from "@/lib/dam";
import { Beaver, INK, NorthArrow, PAPER, PAPER_2, Pine, RIVER, SIGNAL, TIMBER, TIMBER_LIGHT, WATER } from "./art";

/**
 * The River as a map sheet, seen from above: one dam per token, in the order of the list
 * (newest activity upstream). A dam is drawn as wide as it has sections. Each is a link.
 * `tall` lays the river down the page for a phone; otherwise it runs across.
 */
export function RiverMap({ dams, tall = false }: { dams: DamSummaryDto[]; tall?: boolean }) {
  const shown = dams.slice(0, tall ? 10 : 14);
  const n = Math.max(shown.length, 1);
  const W = tall ? 390 : 1240;
  const H = tall ? 150 + n * 124 : 470;
  // Centre line of the river: a gentle meander.
  const along = (t: number): [number, number] => (tall ? [W / 2 + Math.sin(t * Math.PI * 2.4) * 54, 20 + t * (H - 40)] : [30 + t * (W - 60), H / 2 + 8 + Math.sin(t * Math.PI * 2.6) * 70]);
  const points = Array.from({ length: 60 }, (_, i) => along(i / 59));
  const path = points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
  const width = tall ? 74 : 88;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="group" aria-label={`Map of the River with ${shown.length} dams. Each dam is a link to its token.`}>
      <rect width={W} height={H} fill={PAPER_2} />
      {/* contour lines on both banks */}
      <g fill="none" stroke={INK} strokeWidth="1.200" opacity=".22">
        {[1, 2, 3].map((k) => (
          <path key={k} d={points.map(([x, y], i) => (tall ? `${i ? "L" : "M"}${(x - width / 2 - 26 * k - Math.sin(i / 5 + k) * 8).toFixed(1)} ${y.toFixed(1)}` : `${i ? "L" : "M"}${x.toFixed(1)} ${(y - width / 2 - 26 * k - Math.sin(i / 5 + k) * 8).toFixed(1)}`)).join("")} />
        ))}
        {[1, 2, 3].map((k) => (
          <path key={`b${k}`} d={points.map(([x, y], i) => (tall ? `${i ? "L" : "M"}${(x + width / 2 + 26 * k + Math.cos(i / 6 + k) * 8).toFixed(1)} ${y.toFixed(1)}` : `${i ? "L" : "M"}${x.toFixed(1)} ${(y + width / 2 + 26 * k + Math.cos(i / 6 + k) * 8).toFixed(1)}`)).join("")} />
        ))}
      </g>
      {/* the river */}
      <path d={path} fill="none" stroke={INK} strokeWidth={width + 6} strokeLinecap="round" strokeLinejoin="round" />
      <path d={path} fill="none" stroke={WATER} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
      <path d={path} fill="none" stroke={RIVER} strokeWidth="2" strokeDasharray="14 22" strokeLinecap="round" opacity=".7" />
      {!tall && (
        <g>
          <Pine x={90} y={70} s={1.4} />
          <Pine x={122} y={84} s={1} />
          <Pine x={W - 180} y={H - 40} s={1.3} />
          <Pine x={W - 150} y={H - 30} s={0.9} />
          <Pine x={W / 2 + 40} y={48} s={1.1} />
          <Pine x={W / 2 - 220} y={H - 34} s={1.2} />
          <NorthArrow x={W - 44} y={52} />
          <Beaver pose="swim" x={W - 170} y={along(0.965)[1] - 52} width={120} height={60} />
        </g>
      )}
      {shown.map((dam, i) => {
        const t = (i + 0.7) / (n + 0.6);
        const [x, y] = along(t);
        const [x2, y2] = along(t + 0.01);
        const angle = (Math.atan2(y2 - y, x2 - x) * 180) / Math.PI + 90;
        const thick = 8 + Math.min(dam.sections, 6) * 3 + (dam.legacyBlocks > 0 ? 4 : 0);
        const built = dam.sections > 0;
        const above = tall ? i % 2 === 0 : i % 2 === 0;
        const lx = tall ? (above ? x - width / 2 - 14 : x + width / 2 + 14) : x;
        const ly = tall ? y + 5 : above ? y - width / 2 - 34 : y + width / 2 + 44;
        const name = ticker(dam);
        return (
          <Link key={dam.mint} href={`/dam/${dam.mint}`} aria-label={`${dam.name ?? name} ${name}: ${dam.sections} ${dam.sections === 1 ? "section" : "sections"}, ${dam.split.label}. Open the dam.`} className="map-dam outline-none">
            <g transform={`rotate(${angle} ${x} ${y})`}>
              <rect x={x - width / 2 - 6} y={y - thick / 2} width={width + 12} height={thick} rx="3" fill={built ? TIMBER : dam.legacyBlocks > 0 ? "#D7E8EE" : PAPER} stroke={INK} strokeWidth="2.500" strokeDasharray={built || dam.legacyBlocks > 0 ? undefined : "5 4"} />
              {built && <path d={`M${x - width / 2} ${y - thick / 2 + 3}h${width}`} stroke={TIMBER_LIGHT} strokeWidth="2" strokeLinecap="round" />}
            </g>
            {/* leader line and label, as on a map */}
            <path d={tall ? `M${above ? x - width / 2 - 8 : x + width / 2 + 8} ${y}h${above ? -4 : 4}` : `M${x} ${above ? y - width / 2 - 8 : y + width / 2 + 8}V${above ? ly + 24 : ly - 20}`} stroke={INK} strokeWidth="1.500" />
            <g transform={`translate(${lx} ${ly})`}>
              <text textAnchor={tall ? (above ? "end" : "start") : "middle"} fontSize={tall ? 15 : 17} fontWeight="800" fill={INK} fontFamily="var(--font-display)" className="map-dam-name">
                {name}
              </text>
              <text y="16" textAnchor={tall ? (above ? "end" : "start") : "middle"} fontSize="12" fontWeight="600" fill={INK} opacity=".72">
                {dam.stage !== "ACTIVE" ? "staked out" : dam.sections > 0 ? `${dam.sections} ${dam.sections === 1 ? "section" : "sections"}` : dam.legacyBlocks > 0 ? `${dam.legacyBlocks} Igloo blocks` : "no sections yet"}
              </text>
              {dam.isBigDam && <circle cx={tall ? (above ? -name.length * 9 - 12 : name.length * 9 + 12) : -name.length * 5.200 - 12} cy="-5" r="5" fill={SIGNAL} stroke={INK} strokeWidth="1.500" />}
            </g>
          </Link>
        );
      })}
    </svg>
  );
}
