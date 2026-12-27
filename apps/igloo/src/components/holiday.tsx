"use client";

import { CX, GROUND, RX, RY } from "@/lib/igloo-geometry";
import { useHoliday } from "@/lib/holiday";

/** A fixed fraction in [0, 1) for flake `i`, so the snow looks scattered and is the same on every render. */
const scatter = (i: number, salt: number): number => {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

const FLAKES = Array.from({ length: 42 }, (_, i) => ({
  left: `${(scatter(i, 1) * 100).toFixed(2)}%`,
  size: 4 + Math.round(scatter(i, 2) * 6),
  duration: `${(11 + scatter(i, 3) * 13).toFixed(1)}s`,
  delay: `${(-scatter(i, 4) * 24).toFixed(1)}s`,
  drift: `${Math.round((scatter(i, 5) - 0.5) * 120)}px`,
  opacity: (0.3 + scatter(i, 6) * 0.4).toFixed(2),
}));

/** Snow over the whole page. It cannot be clicked, is hidden from screen readers, and does not run for visitors who asked for reduced motion. */
export function Snow() {
  const { on } = useHoliday();
  if (!on) return null;
  return (
    <div aria-hidden className="holiday-snow pointer-events-none fixed inset-0 z-30 overflow-hidden">
      {FLAKES.map((f, i) => (
        <span key={i} className="holiday-flake" style={{ left: f.left, width: f.size, height: f.size, animationDuration: f.duration, animationDelay: f.delay, opacity: f.opacity, ["--drift" as string]: f.drift }} />
      ))}
    </div>
  );
}

const LIGHT_COLORS = ["#E5484D", "#F2B33D", "#3FA46A", "#3D93C6"];
/** Bulbs along the dome, from left to right, a little outside its edge. */
const BULBS = Array.from({ length: 11 }, (_, i) => {
  const angle = ((160 - i * 14) * Math.PI) / 180;
  return { x: CX + (RX + 1) * Math.cos(angle), y: GROUND - (RY + 1) * Math.sin(angle), color: LIGHT_COLORS[i % LIGHT_COLORS.length]! };
});

/** A string of lights on an igloo drawing. Drawn inside the igloo's own SVG (viewBox 0 0 400 240). */
export function HolidayLights() {
  const { on } = useHoliday();
  if (!on) return null;
  return (
    <g aria-hidden>
      <path d={`M${BULBS[0]!.x} ${BULBS[0]!.y}A${RX + 1} ${RY + 1} 0 0 1 ${BULBS[BULBS.length - 1]!.x} ${BULBS[BULBS.length - 1]!.y}`} fill="none" stroke="#2F6B4F" strokeWidth="2" strokeLinecap="round" />
      {BULBS.map((b, i) => (
        <circle key={i} cx={b.x} cy={b.y + 5} r="6" fill={b.color} stroke="#fff" strokeWidth="1.5" className="holiday-bulb" style={{ animationDelay: `${(i % 4) * 0.45}s` }} />
      ))}
    </g>
  );
}

/** Shown in the footer during the season only. */
export function HolidayToggle() {
  const { season, on, toggle } = useHoliday();
  if (!season) return null;
  return (
    <button type="button" onClick={toggle} aria-pressed={on} className="mt-3 rounded-full border-2 border-line px-4 py-1.5 font-semibold text-text hover:border-flow">
      Snow and lights: {on ? "on" : "off"}
    </button>
  );
}
