"use client";

import type { VariantProps } from "class-variance-authority";
import { AlertTriangle, Check, Copy, ExternalLink, Inbox, Loader2 } from "lucide-react";
import { useState, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { buttonStyles, cn } from "./variants";

export { buttonStyles, cn };

/* ─────────────── Logo: connected nodes forming a continuous circular flow ─────────────── */

export function Logo({ size = 28, className }: { size?: number; className?: string }) {
  // Five nodes on a ring; the arc between them is drawn as one open stroke so it reads as flow, not a closed loop.
  const nodes = [0, 72, 144, 216, 288].map((deg) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return { x: 16 + 10.5 * Math.cos(rad), y: 16 + 10.5 * Math.sin(rad) };
  });
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" role="img" aria-label="HOLDERFLOW logo" className={className}>
      <circle cx="16" cy="16" r="10.5" stroke="var(--color-line)" strokeWidth="1.5" />
      <path d="M16 5.5 A10.5 10.5 0 1 1 6.01 12.76" stroke="var(--color-flow)" strokeWidth="2" strokeLinecap="round" />
      {nodes.map((n, i) => (
        <circle key={i} cx={n.x} cy={n.y} r={i === 0 ? 3.1 : 2.3} fill={i === 4 ? "var(--color-sky)" : "var(--color-flow)"} stroke="var(--color-ink)" strokeWidth="1.2" />
      ))}
      <circle cx="16" cy="16" r="2.4" fill="var(--color-text)" />
    </svg>
  );
}

/* ─────────────── Button ─────────────── */

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonStyles> {
  loading?: boolean;
}

export function Button({ className, variant, size, loading, disabled, children, ...props }: ButtonProps) {
  return (
    <button className={cn(buttonStyles({ variant, size }), className)} disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}


/* ─────────────── Surfaces ─────────────── */

export function Panel({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-lg border border-line bg-surface", className)} {...props} />;
}

export function SectionHeading({ title, description, action }: { title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="text-2xl">{title}</h2>
        {description && <p className="mt-1.5 max-w-[68ch] text-sm text-muted">{description}</p>}
      </div>
      {action}
    </div>
  );
}

/* ─────────────── Status ─────────────── */

const STATE_TONE: Record<string, string> = {
  READY: "text-flow border-flow/30 bg-flow/8",
  COMPLETED: "text-flow border-flow/30 bg-flow/8",
  CONFIRMED: "text-flow border-flow/30 bg-flow/8",
  FINALIZED: "text-flow border-flow/30 bg-flow/8",
  RETAINED: "text-flow border-flow/30 bg-flow/8",
  ACTIVE: "text-flow border-flow/30 bg-flow/8",
  AWAITING_FUNDS: "text-sky border-sky/30 bg-sky/8",
  QUOTING: "text-sky border-sky/30 bg-sky/8",
  PURCHASING: "text-sky border-sky/30 bg-sky/8",
  PURCHASE_CONFIRMED: "text-sky border-sky/30 bg-sky/8",
  SELECTING_RECIPIENTS: "text-sky border-sky/30 bg-sky/8",
  DISTRIBUTING: "text-sky border-sky/30 bg-sky/8",
  RECONCILING: "text-sky border-sky/30 bg-sky/8",
  PAUSED: "text-warn border-warn/30 bg-warn/8",
  DEFERRED: "text-warn border-warn/30 bg-warn/8",
  NOT_YET_OBSERVED: "text-muted border-line",
  FAILED: "text-bad border-bad/30 bg-bad/8",
  NOT_RETAINED: "text-muted border-line",
  CLOSED: "text-muted border-line",
};

const sentence = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, " ");

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 text-xs font-medium", STATE_TONE[status] ?? "text-muted border-line", className)}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {sentence(status)}
    </span>
  );
}

/* ─────────────── Addresses and links ─────────────── */

export const shortAddress = (address: string, chars = 4): string => (address.length <= chars * 2 + 1 ? address : `${address.slice(0, chars)}…${address.slice(-chars)}`);

export function Address({ value, href, chars = 4, full = false, className }: { value: string; href?: string; chars?: number; full?: boolean; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable: the full value stays selectable via title */
    }
  };
  return (
    <span className={cn("tabular inline-flex items-center gap-1.5 text-sm", className)}>
      <span title={value} className={full ? "break-all" : undefined}>
        {full ? value : shortAddress(value, chars)}
      </span>
      <button type="button" onClick={copy} className="text-muted hover:text-text" aria-label={copied ? "Copied" : `Copy ${value}`}>
        {copied ? <Check className="size-3.5 text-flow" /> : <Copy className="size-3.5" />}
      </button>
      {href && (
        <a href={href} target="_blank" rel="noreferrer noopener" className="text-muted hover:text-sky" aria-label="Open in Solscan">
          <ExternalLink className="size-3.5" />
        </a>
      )}
    </span>
  );
}

/* ─────────────── Data states: every async surface renders exactly one of these ─────────────── */

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-sm bg-line/70", className)} aria-hidden />;
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-line px-5 py-8">
      <Inbox className="size-5 text-muted" aria-hidden />
      <p className="font-medium">{title}</p>
      {children && <p className="max-w-[60ch] text-sm text-muted">{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ title = "This could not be loaded", detail, onRetry }: { title?: string; detail?: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-lg border border-bad/30 bg-bad/5 px-5 py-6">
      <AlertTriangle className="size-5 text-bad" aria-hidden />
      <p className="font-medium">{title}</p>
      {detail && <p className="max-w-[60ch] text-sm text-muted">{detail}</p>}
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Notice({ tone = "info", title, children }: { tone?: "info" | "warn" | "bad" | "good"; title?: string; children: ReactNode }) {
  const tones = { info: "border-sky/30 bg-sky/5", warn: "border-warn/40 bg-warn/5", bad: "border-bad/40 bg-bad/5", good: "border-flow/30 bg-flow/5" };
  return (
    <div className={cn("rounded-md border px-4 py-3 text-sm", tones[tone])} role={tone === "bad" ? "alert" : "note"}>
      {title && <p className="mb-1 font-medium">{title}</p>}
      <div className="text-muted [&_strong]:text-text">{children}</div>
    </div>
  );
}

/* ─────────────── Forms ─────────────── */

export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {error ? <p className="text-xs text-bad">{error}</p> : hint ? <p className="text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn("h-10 w-full rounded-md border border-line bg-ink-2 px-3 text-base placeholder:text-muted/60 focus:border-sky disabled:opacity-50", className)} {...props} />;
}

/* ─────────────── Figures ─────────────── */

export function Figure({ label, value, sub, loading, title }: { label: string; value: ReactNode; sub?: ReactNode; loading?: boolean; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="tabular mt-1 truncate text-xl font-medium md:text-2xl">{loading ? <Skeleton className="h-7 w-24" /> : value}</dd>
      {sub && <dd className="mt-0.5 text-xs text-muted">{sub}</dd>}
    </div>
  );
}

/* ─────────────── Tables ─────────────── */

export function Table({ className, ...props }: HTMLAttributes<HTMLTableElement>) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className={cn("w-full min-w-[640px] border-collapse text-sm", className)} {...props} />
    </div>
  );
}
export const Th = ({ className, ...props }: HTMLAttributes<HTMLTableCellElement>) => <th className={cn("border-b border-line bg-ink-2 px-4 py-2.5 text-left text-xs font-medium text-muted", className)} {...props} />;
export const Td = ({ className, ...props }: HTMLAttributes<HTMLTableCellElement>) => <td className={cn("border-b border-line-soft px-4 py-3 align-middle", className)} {...props} />;
