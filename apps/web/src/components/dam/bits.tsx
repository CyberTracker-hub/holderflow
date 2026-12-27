"use client";

import type { DamSummaryDto } from "@holderflow/dam/dto";
import { cn } from "@holderflow/ui/variants";
import { Check, Copy, Star } from "lucide-react";
import { useState, type ReactNode } from "react";
import { MAX_FOLLOWED, useWatchlist } from "@/lib/watchlist";
import { INK, SIGNAL, TIMBER, TIMBER_LIGHT } from "./art";

/** A token's picture, or its first letter on a log end when it has none. */
export function TokenMark({ dam, size = 36 }: { dam: Pick<DamSummaryDto, "symbol" | "name" | "logoUri">; size?: number }) {
  const letter = (dam.symbol ?? dam.name ?? "?").slice(0, 1).toUpperCase();
  if (dam.logoUri && /^https:\/\//.test(dam.logoUri)) {
    return <img src={dam.logoUri} alt="" width={size} height={size} className="shrink-0 rounded-full border-2 border-pine bg-surface object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className="shrink-0">
      <circle cx="20" cy="20" r="18" fill={TIMBER_LIGHT} stroke={INK} strokeWidth="2.500" />
      <circle cx="20" cy="20" r="12.500" fill="none" stroke={TIMBER} strokeWidth="1.500" />
      <text x="20" y="26" textAnchor="middle" fontSize="17" fontWeight="800" fill={INK} fontFamily="var(--font-display)">
        {letter}
      </text>
    </svg>
  );
}

const SPLIT_TONE: Record<string, string> = {
  LOCKED_80_20: "border-pine bg-pine text-paper",
  LEGACY_SPLIT: "border-timber bg-fracture-dim text-timber-dark",
  INCOMPLETE: "border-warn bg-surface text-warn border-dashed",
  UNVERIFIED: "border-line bg-surface text-muted border-dashed",
};

/** The split as it really is: "80/20 locked", "Legacy split 70/30", "Setup incomplete", "Unverified". */
export function SplitBadge({ dam, className }: { dam: Pick<DamSummaryDto, "split" | "isBigDam">; className?: string }) {
  const { split } = dam;
  const text = dam.isBigDam ? "The Big DAM" : split.status === "LEGACY_SPLIT" && split.figures ? `Legacy split ${split.figures}` : split.label;
  return (
    <span title={split.reason} className={cn("tabular inline-flex h-6 items-center rounded-sm border-[1.5px] px-2 text-xs font-bold whitespace-nowrap", dam.isBigDam ? "border-river-deep bg-water text-pine" : SPLIT_TONE[split.status], className)}>
      {text}
    </span>
  );
}

export function Chip({ children, tone = "plain", title }: { children: ReactNode; tone?: "plain" | "water" | "warn" | "signal"; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex h-6 items-center gap-1.5 rounded-sm border-[1.5px] px-2 text-xs font-semibold whitespace-nowrap", tone === "water" ? "border-river-deep bg-water/60 text-pine" : tone === "warn" ? "border-warn text-warn" : tone === "signal" ? "border-pine bg-signal text-pine" : "border-line text-muted")}>
      {children}
    </span>
  );
}

/** Marks anything that comes from the local test data. Shown on every demo page. */
export function SimStamp({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex h-6 -rotate-2 items-center rounded-sm border-2 border-signal px-2 text-xs font-extrabold tracking-wide text-[#b8410f]", className)} title="Produced by the local test data. There is no transaction.">
      Simulation
    </span>
  );
}

/** Follow or unfollow a dam. The list lives in this browser only, under the same key as before the rebuild, so nobody loses theirs. */
export function FollowButton({ mint, name, variant = "icon" }: { mint: string; name: string; variant?: "icon" | "button" }) {
  const watch = useWatchlist();
  const on = watch.has(mint);
  const blocked = !on && watch.full;
  const label = on ? `Remove ${name} from My Dams` : blocked ? `My Dams holds ${MAX_FOLLOWED} at most. Remove one to add ${name}.` : `Add ${name} to My Dams`;
  if (variant === "button") {
    return (
      <button type="button" aria-pressed={on} disabled={blocked} title={label} onClick={() => watch.toggle(mint)} className={cn("inline-flex h-10 items-center gap-2 rounded-md border-2 border-pine px-3.5 text-sm font-semibold hover:bg-paper-2 disabled:opacity-45", on ? "bg-pine text-paper hover:bg-pine" : "bg-surface")}>
        <Star className={cn("size-4", on && "fill-signal text-signal")} aria-hidden />
        {on ? "Following" : "Follow"}
      </button>
    );
  }
  return (
    <button type="button" aria-pressed={on} aria-label={label} title={label} disabled={blocked} onClick={() => watch.toggle(mint)} className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-paper-2 hover:text-pine disabled:opacity-40">
      <Star className={cn("size-5", on && "fill-signal text-pine")} aria-hidden />
    </button>
  );
}

export function CopyMint({ mint, short = false }: { mint: string; short?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(mint);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_600);
    } catch {
      /* the address is selectable text as well */
    }
  };
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <span className="tabular truncate text-sm text-muted select-all" title={mint}>
        {short ? `${mint.slice(0, 6)}…${mint.slice(-6)}` : mint}
      </span>
      <button type="button" onClick={() => void copy()} aria-label={copied ? "Mint address copied" : "Copy mint address"} className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-paper-2 hover:text-pine">
        {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
      </button>
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </span>
  );
}

/** A dam at a glance: one small log per section (up to twelve), ice blocks for a coin from before DAM. */
export function MiniDam({ sections, legacyBlocks }: { sections: number; legacyBlocks: number }) {
  const logs = Math.min(sections, 12);
  const ice = Math.min(legacyBlocks, 6);
  return (
    <svg width="84" height="26" viewBox="0 0 84 26" aria-hidden className="shrink-0">
      <path d="M1 25h82" stroke={INK} strokeWidth="1.500" />
      {Array.from({ length: ice }, (_, i) => (
        <rect key={`i${i}`} x={2 + i * 13.500} y={17} width="12" height="7" rx="1.500" fill="#D7E8EE" stroke={INK} strokeWidth="1.200" />
      ))}
      {Array.from({ length: logs }, (_, i) => {
        const row = Math.floor(i / 6);
        const col = i % 6;
        const base = ice > 0 ? 9 : 17;
        return <rect key={i} x={2 + col * 13.500} y={base - row * 8} width="12" height="7" rx="3.500" fill={TIMBER} stroke={INK} strokeWidth="1.200" />;
      })}
      {sections === 0 && legacyBlocks === 0 && <path d="M3 21h78" stroke={SIGNAL} strokeWidth="1.500" strokeDasharray="4 4" />}
    </svg>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: ReadonlyArray<readonly [T, string]>; value: T; onChange: (tab: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto border-b-2 border-pine">
      {tabs.map(([id, name]) => (
        <button key={id} role="tab" id={`tab-${id}`} aria-selected={value === id} aria-controls={`panel-${id}`} tabIndex={value === id ? 0 : -1} onClick={() => onChange(id)}
          onKeyDown={(event) => {
            const i = tabs.findIndex(([t]) => t === value);
            const next = event.key === "ArrowRight" ? tabs[(i + 1) % tabs.length] : event.key === "ArrowLeft" ? tabs[(i - 1 + tabs.length) % tabs.length] : null;
            if (next) {
              event.preventDefault();
              onChange(next[0]);
              document.getElementById(`tab-${next[0]}`)?.focus();
            }
          }}
          className={cn("-mb-0.5 h-11 shrink-0 rounded-t-md border-2 border-b-0 px-2.5 text-[0.95rem] font-semibold whitespace-nowrap sm:px-4 sm:text-base", value === id ? "border-pine bg-surface text-pine" : "border-transparent text-muted hover:text-pine")}>
          {name}
        </button>
      ))}
    </div>
  );
}
