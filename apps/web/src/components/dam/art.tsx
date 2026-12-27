import type { ReactNode, SVGProps } from "react";

/**
 * DAM.FUN's own drawings: the wordmark, the beaver and the pieces a dam is drawn from.
 *
 * One hand throughout: a 3-unit ink line with round joins, flat fills from the five brand
 * colours, light from the upper left (a paper-coloured highlight on the upper-left of round
 * things, a darker edge on the lower right). No gradients, no filters, no outside files.
 * The same components are rendered to the static SVG files in /public/brand (scripts/export-brand.tsx).
 */

export const INK = "#192E27";
export const PAPER = "#F5F1E5";
export const PAPER_2 = "#ECE6D4";
export const RIVER = "#397E91";
export const WATER = "#BFD9DC";
export const TIMBER = "#90532F";
export const TIMBER_LIGHT = "#C99A6B";
export const TIMBER_DARK = "#6C3D21";
export const SIGNAL = "#F36B2B";

const line = { stroke: INK, strokeWidth: 3, strokeLinejoin: "round", strokeLinecap: "round" } as const;

/* ─────────────── Wordmark ─────────────── */

/**
 * DAM.FUN, drawn letter by letter: heavy slab-cut capitals, an A with a flat crest like a dam's
 * profile, and a log end for the dot.
 */
export function Wordmark({ className, title = "DAM.FUN", color = INK, ...props }: { title?: string; color?: string } & SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 412 64" role="img" aria-label={title} className={className} {...props}>
      <g fill={color} fillRule="evenodd">
        {/* D */}
        <path d="M0 0h29c15 0 23 8 23 22v20c0 14-8 22-23 22H0Zm19 16v32h8c4 0 6-2 6-7V23c0-5-2-7-6-7Z" />
        {/* A: flat crest, sloped faces */}
        <path d="M76 0h28l16 64h-20l-2-11H82l-2 11H60Zm9 38h10l-5-25Z" />
        {/* M */}
        <path d="M128 0h21l11 30 11-30h21v64h-18V31l-9 23h-10l-9-23v33h-18Z" />
        {/* F */}
        <path d="M236 0h46v16h-27v11h22v15h-22v22h-19Z" />
        {/* U */}
        <path d="M292 0h19v41c0 5 2 7 7 7s7-2 7-7V0h19v43c0 14-9 21-26 21s-26-7-26-21Z" />
        {/* N */}
        <path d="M356 0h18l19 33V0h19v64h-18l-19-33v33h-19Z" />
      </g>
      {/* The dot is the end of a log. */}
      <circle cx="214" cy="53" r="10" fill={SIGNAL} stroke={color} strokeWidth="3" />
      <circle cx="214" cy="53" r="5" fill="none" stroke={color} strokeWidth="1.6" />
      <circle cx="214" cy="53" r="1.4" fill={color} />
    </svg>
  );
}

/* ─────────────── The beaver ─────────────── */

/**
 * The beaver's head, for the navigation and the favicon. Readable at 24 pixels: one round
 * head, the tilted orange helmet, two big front teeth and the pencil behind the ear.
 */
export function BeaverMark({ size = 32, className, title = "DAM.FUN beaver" }: { size?: number; className?: string; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-label={title} className={className}>
      {/* pencil behind the left ear */}
      <g transform="rotate(-38 9 17)">
        <rect x="1" y="14.5" width="16" height="5" rx="1" fill={PAPER} stroke={INK} strokeWidth="2" />
        <path d="M1 14.5 -3.5 17 1 19.5Z" fill={INK} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
      </g>
      {/* ears */}
      <circle cx="9" cy="21" r="5.5" fill={TIMBER} stroke={INK} strokeWidth="2.5" />
      <circle cx="39" cy="21" r="5.5" fill={TIMBER} stroke={INK} strokeWidth="2.5" />
      {/* head */}
      <path d="M6.5 28c0-11 7-17 17.5-17s17.500 6 17.500 17c0 10-7 17-17.500 17S6.500 38 6.500 28Z" fill={TIMBER} stroke={INK} strokeWidth="2.500" />
      {/* muzzle */}
      <ellipse cx="24" cy="34" rx="10.5" ry="8.500" fill={TIMBER_LIGHT} />
      {/* helmet, tilted */}
      <g transform="rotate(-11 24 14)">
        <path d="M9.500 17C9.500 7 16 2.500 24 2.500S38.500 7 38.500 17Z" fill={SIGNAL} stroke={INK} strokeWidth="2.500" strokeLinejoin="round" />
        <rect x="5.500" y="15.500" width="37" height="5" rx="2.500" fill={SIGNAL} stroke={INK} strokeWidth="2.500" />
        <path d="M15 9.500c2-2.500 5-3.500 8-3.500" fill="none" stroke={PAPER} strokeWidth="2" strokeLinecap="round" opacity=".85" />
      </g>
      {/* eyes, nose, teeth */}
      <circle cx="16.500" cy="27" r="2.300" fill={INK} />
      <circle cx="31.500" cy="27" r="2.300" fill={INK} />
      <path d="M20 30.500h8l-4 4Z" fill={INK} stroke={INK} strokeWidth="1.500" strokeLinejoin="round" />
      <path d="M19.500 36.500h9v6.500a1.500 1.500 0 0 1-1.500 1.500h-6a1.500 1.500 0 0 1-1.500-1.500Z" fill={PAPER} stroke={INK} strokeWidth="2" strokeLinejoin="round" />
      <path d="M24 36.500v8" stroke={INK} strokeWidth="1.600" />
    </svg>
  );
}

export type BeaverPose = "carry" | "place" | "survey" | "wave" | "swim";

/** One log seen from the side, with a ringed end. `x`,`y` is the left end's centre. */
export function LogShape({ x, y, length, r = 11, rotate = 0, fill = TIMBER }: { x: number; y: number; length: number; r?: number; rotate?: number; fill?: string }) {
  return (
    <g transform={`rotate(${rotate} ${x} ${y})`}>
      <rect x={x} y={y - r} width={length} height={r * 2} rx={r} fill={fill} {...line} />
      {/* bark lines */}
      <path d={`M${x + r * 2} ${y - r * 0.35}h${length * 0.28}M${x + length * 0.5} ${y + r * 0.4}h${length * 0.24}`} stroke={TIMBER_DARK} strokeWidth="2" strokeLinecap="round" fill="none" />
      {/* light along the top */}
      <path d={`M${x + r * 1.6} ${y - r * 0.68}h${length - r * 3.6}`} stroke={TIMBER_LIGHT} strokeWidth="2" strokeLinecap="round" fill="none" />
      {/* the cut end */}
      <circle cx={x + length - r} cy={y} r={r} fill={TIMBER_LIGHT} {...line} />
      <circle cx={x + length - r} cy={y} r={r * 0.5} fill="none" stroke={TIMBER} strokeWidth="1.6" />
      <circle cx={x + length - r} cy={y} r="1.4" fill={TIMBER_DARK} />
    </g>
  );
}

function Tail() {
  return (
    <g>
      <path d="M74 172C52 150 20 152 9 170c-8 14 10 28 40 26 18-1 30-8 33-16Z" fill={TIMBER_DARK} {...line} />
      {/* the scale pattern of a beaver's tail */}
      <path d="M22 164l14 26M34 158l16 34M48 158l14 30M16 178l40-18M22 190l44-20" stroke={INK} strokeWidth="1.5" strokeLinecap="round" opacity=".55" fill="none" />
    </g>
  );
}

function Head({ teeth = true }: { teeth?: boolean }) {
  return (
    <g>
      {/* pencil tucked behind the ear */}
      <g transform="rotate(-32 96 52)">
        <rect x="62" y="48" width="40" height="8" rx="1.5" fill={PAPER} {...line} strokeWidth={2.5} />
        <path d="M62 48 52 52 62 56Z" fill={INK} {...line} strokeWidth={2.5} />
        <rect x="96" y="48" width="8" height="8" rx="1.5" fill={SIGNAL} {...line} strokeWidth={2.5} />
      </g>
      <circle cx="101" cy="60" r="10" fill={TIMBER} {...line} />
      <circle cx="101" cy="60" r="4" fill={TIMBER_DARK} />
      {/* head and muzzle */}
      <ellipse cx="130" cy="74" rx="38" ry="34" fill={TIMBER} {...line} />
      <path d="M134 98c-6-14 2-28 18-30 14-1 24 8 22 20-2 10-12 16-24 16-8 0-13-2-16-6Z" fill={TIMBER_LIGHT} />
      <ellipse cx="169" cy="77" rx="8" ry="6" fill={INK} />
      <path d="M150 95c6 5 13 4 18-2" fill="none" {...line} strokeWidth={2.5} />
      {teeth && (
        <g>
          <path d="M153 96h13v11a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2Z" fill={PAPER} {...line} strokeWidth={2.5} />
          <path d="M159.500 96v13" stroke={INK} strokeWidth="2" />
        </g>
      )}
      <circle cx="141" cy="65" r="4.500" fill={INK} />
      <circle cx="142.500" cy="63.500" r="1.400" fill={PAPER} />
      {/* helmet, pushed askew */}
      <g transform="rotate(-14 128 46)">
        <path d="M95 50c0-30 66-30 66 0Z" fill={SIGNAL} {...line} />
        <path d="M122 27v-7h12v7" fill={SIGNAL} {...line} />
        <rect x="86" y="47" width="86" height="10" rx="5" fill={SIGNAL} {...line} />
        <path d="M106 38c4-7 11-11 20-12" fill="none" stroke={PAPER} strokeWidth="3" strokeLinecap="round" opacity=".85" />
      </g>
    </g>
  );
}

function Body() {
  return (
    <g>
      <ellipse cx="88" cy="198" rx="15" ry="6" fill={TIMBER_DARK} {...line} />
      <path d="M80 198C58 190 54 152 64 124c8-22 30-34 54-28 26 8 34 40 30 68-2 20-14 32-34 34Z" fill={TIMBER} {...line} />
      <path d="M106 191c-14-6-18-32-10-54 6-16 22-20 32-10 10 12 10 40 2 56-6 8-16 10-24 8Z" fill={TIMBER_LIGHT} />
      <ellipse cx="122" cy="198" rx="21" ry="6.500" fill={TIMBER_DARK} {...line} />
    </g>
  );
}

/** An arm: a thick fur-coloured stroke with the ink outline behind it. */
function Arm({ d }: { d: string }) {
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} stroke={INK} strokeWidth="19" />
      <path d={d} stroke={TIMBER} strokeWidth="13" />
    </g>
  );
}

/**
 * The beaver at work. Poses: carrying a log on the shoulder, setting a log down in front,
 * checking the drawing, waving, and swimming with a branch.
 */
export function Beaver({ pose = "carry", className, title, flip = false, ...box }: { pose?: BeaverPose; className?: string; title?: string; flip?: boolean; x?: number; y?: number; width?: number; height?: number }) {
  const label = title ?? { carry: "The beaver carrying a log", place: "The beaver setting a log in place", survey: "The beaver checking the drawing", wave: "The beaver waving", swim: "The beaver swimming with a branch" }[pose];
  if (pose === "swim") {
    return (
      <svg viewBox="0 0 240 120" role="img" aria-label={label} className={className} {...box}>
        <g transform={flip ? "translate(240 0) scale(-1 1)" : undefined}>
          {/* the branch in its mouth */}
          <path d="M150 74 226 58M196 64l14-16M178 68l8-14" fill="none" stroke={INK} strokeWidth="9" strokeLinecap="round" />
          <path d="M150 74 226 58M196 64l14-16M178 68l8-14" fill="none" stroke={TIMBER} strokeWidth="4.500" strokeLinecap="round" />
          <g transform="translate(-6 -18) scale(.92)">
            <Head teeth={false} />
          </g>
          {/* back and tail above the water */}
          <path d="M22 96c14-18 44-24 76-16" fill={TIMBER} {...line} />
          <path d="M0 100c16-9 32-9 48 0s32 9 48 0 32-9 48 0 32 9 48 0 32-9 48 0v20H0Z" fill={WATER} />
          <path d="M0 100c16-9 32-9 48 0s32 9 48 0 32-9 48 0 32 9 48 0 32-9 48 0" fill="none" stroke={RIVER} strokeWidth="3" strokeLinecap="round" />
          <path d="M30 112c10-5 20-5 30 0M150 112c10-5 20-5 30 0" fill="none" stroke={RIVER} strokeWidth="2.500" strokeLinecap="round" opacity=".7" />
        </g>
      </svg>
    );
  }
  let behind: ReactNode = null;
  let front: ReactNode = null;
  if (pose === "carry") {
    behind = <LogShape x={18} y={104} length={176} r={13} rotate={-12} />;
    front = <Arm d="M112 128c-4-14 2-30 14-40" />;
  } else if (pose === "place") {
    front = (
      <g>
        <Arm d="M118 124c18 6 34 12 52 22" />
        <LogShape x={118} y={156} length={118} r={13} rotate={4} />
        <Arm d="M100 132c16 12 30 20 50 24" />
      </g>
    );
  } else if (pose === "survey") {
    front = (
      <g>
        <Arm d="M116 126c16 0 28-2 42-8" />
        {/* the drawing: a dam's elevation on a sheet */}
        <g transform="rotate(-8 190 120)">
          <rect x="152" y="92" width="70" height="52" rx="2" fill={PAPER} {...line} />
          <path d="M160 132l8-22h38l8 22Z" fill="none" stroke={RIVER} strokeWidth="2.500" strokeLinejoin="round" />
          <path d="M165 122h44M169 114h36" stroke={RIVER} strokeWidth="2" />
          <path d="M160 100h24" stroke={INK} strokeWidth="2.500" strokeLinecap="round" />
        </g>
        <Arm d="M100 134c20 10 36 12 56 6" />
      </g>
    );
  } else {
    front = (
      <g>
        <Arm d="M118 122c22-6 38-22 46-44" />
        <path d="M176 60l6-12M186 66l12-8M190 78l14-2" stroke={INK} strokeWidth="3" strokeLinecap="round" fill="none" />
        <Arm d="M100 134c8 14 14 24 16 40" />
      </g>
    );
  }
  return (
    <svg viewBox="0 0 240 210" role="img" aria-label={label} className={className} {...box}>
      <g transform={flip ? "translate(240 0) scale(-1 1)" : undefined}>
        <Tail />
        {behind}
        <Body />
        <Head />
        {front}
      </g>
    </svg>
  );
}

/* ─────────────── Map furniture ─────────────── */

/** A conifer as a trail map draws it. */
export function Pine({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M0-22 9-6H4l8 13H-12l8-13h-5Z" fill="#5F8A6E" stroke={INK} strokeWidth="1.600" strokeLinejoin="round" />
      <path d="M0 7v7" stroke={INK} strokeWidth="2" strokeLinecap="round" />
    </g>
  );
}

/** A survey flag: where a receipt can be opened. */
export function Flag({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M0 0v-22" stroke={INK} strokeWidth="2.200" strokeLinecap="round" />
      <path d="M0-22h13l-4 5 4 5H0Z" fill={SIGNAL} stroke={INK} strokeWidth="1.800" strokeLinejoin="round" />
    </g>
  );
}

/** North arrow, as on any map sheet. */
export function NorthArrow({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`} aria-hidden>
      <path d="M0-20 7 8 0 3-7 8Z" fill={INK} />
      <text y="24" textAnchor="middle" fontSize="13" fontWeight="700" fill={INK} fontFamily="var(--font-display)">
        N
      </text>
    </g>
  );
}
