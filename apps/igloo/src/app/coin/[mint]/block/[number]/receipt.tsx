"use client";

import { Button } from "@holderflow/ui-igloo";
import { buttonStyles } from "@holderflow/ui-igloo/variants";
import { ArrowLeft, Check, Copy, Download, ExternalLink } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { fmtCompactToken, fmtPair, fmtPpm, fmtSol, fmtToken } from "@/lib/format";
import { MilestoneArt } from "@/components/milestone-art";
import { milestonesOf } from "@/lib/milestones";
import type { BlockReceipt } from "@/lib/types";

const utc = (iso: string | null): string => (iso ? `${new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC` : "—");

/** One block: its image for sharing, and every figure of it with the two transactions. */
export function Receipt({ r }: { r: BlockReceipt }) {
  const [copied, setCopied] = useState(false);
  const b = r.block;
  const burn = b.burn ?? null;
  const name = r.symbol ? `$${r.symbol}` : (r.name ?? "Unnamed token");
  const unit = r.symbol ? ` ${r.symbol}` : "";
  const burned = burn && burn.burned !== "0" ? burn.burned : null;
  const path = `/coin/${r.mint}/block/${b.number}`;
  const url = typeof window === "undefined" ? "" : `${window.location.origin}${path}`;
  const text = burned
    ? `${name} block #${b.number}: the vault bought the coin with creator fees and burned ${fmtCompactToken(burned, r.decimals)}${unit}.${r.burnedPpm && r.burnedPpm !== "0" ? ` That is ${fmtPpm(r.burnedPpm)} of its supply, gone for good.` : ""}`
    : `${name} block #${b.number}: the vault bought the coin with creator fees.`;
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch {
      /* the address is visible in the browser's address bar */
    }
  };
  const badges = milestonesOf(r.milestones);
  const split = r.breakdown && BigInt(r.breakdown.previouslyLocked) > 0n ? r.breakdown : null;
  const spent = b.pair ? (b.pair.spent === null ? "—" : fmtPair(b.pair.spent, b.pair, 6)) : fmtSol(b.solSpentLamports);
  const rows: Array<[string, string]> = [
    ["Purchased", utc(b.completedAt ?? b.startedAt)],
    [b.pair ? `${b.pair.symbol} spent` : "SOL spent", spent],
    ["Tokens bought", `${fmtToken(b.tokensPurchased, r.decimals)}${unit}`],
    ["Decision", burn ? (burn.decision === "SEAL" ? "Seal: the vault burns everything it holds" : "Fracture: half of this block is burned, half stays locked") : b.status.toLowerCase().replace(/_/g, " ")],
    ["Burned", burned ? `${fmtToken(burned, r.decimals)}${unit}${r.burnedPpm && r.burnedPpm !== "0" ? ` (${fmtPpm(r.burnedPpm)} of the registered supply)` : ""}` : "nothing yet"],
    ["Left locked in the vault", burn?.lockedAfter !== null && burn?.lockedAfter !== undefined ? `${fmtToken(burn.lockedAfter, r.decimals)}${unit}` : "—"],
  ];

  return (
    <div className="grid gap-8">
      <div>
        <Link href={`/coin/${r.mint}`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-sky hover:underline">
          <ArrowLeft className="size-4" aria-hidden /> {name}'s igloo
        </Link>
        <h1 className="mt-3 text-4xl">
          {name} block #{b.number}
        </h1>
        <p className="mt-1 text-lg text-muted">A receipt for one purchase by this coin's vault and the burn that followed. Every figure is from the vault's ledger; the transactions are on Solana.</p>
        {badges.length > 0 && (
          <ul className="mt-4 flex flex-wrap gap-2" aria-label="Milestones of this block">
            {badges.map((m) => (
              <li key={m.code} title={m.note} className="inline-flex items-center gap-2.5 rounded-full border-2 border-flow bg-surface py-1 pr-5 pl-1 font-semibold text-sky">
                <MilestoneArt code={m.code} size={40} /> {m.label}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr] lg:items-start">
        <img src={`${path}/opengraph-image`} alt={`Receipt card: ${text}`} width={1200} height={630} className="w-full rounded-[14px] border-2 border-line-soft" />
        <div>
          <dl className="grid gap-px overflow-hidden rounded-lg border border-line bg-line">
            {rows.map(([label, value]) => (
              <div key={label} className="grid grid-cols-[minmax(0,10rem)_1fr] gap-3 bg-ink px-4 py-3">
                <dt className="text-sm text-muted">{label}</dt>
                <dd className="tabular min-w-0 font-semibold break-words">{value}</dd>
              </div>
            ))}
          </dl>
          {split && (
            <div className="mt-4 rounded-lg border border-line bg-ink px-4 py-3" aria-label="Why this block burned more than it bought">
              <p className="font-bold">Why it burned more than it bought</p>
              <p className="mt-0.5 text-sm text-muted">A seal burns everything the vault holds: this purchase, and what earlier fractures left locked.</p>
              <dl className="tabular mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
                <dt>Bought in this block</dt>
                <dd className="text-right">{fmtToken(split.purchased, r.decimals)}</dd>
                <dt>Locked from earlier blocks</dt>
                <dd className="text-right">+ {fmtToken(split.previouslyLocked, r.decimals)}</dd>
                <dt className="border-t border-line-soft pt-1.5 font-bold">Burned</dt>
                <dd className="border-t border-line-soft pt-1.5 text-right font-bold">{fmtToken(split.burned, r.decimals)}</dd>
                <dt className="text-muted">Left locked</dt>
                <dd className="text-right text-muted">{split.remainingLocked === null ? "—" : fmtToken(split.remainingLocked, r.decimals)}</dd>
              </dl>
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm">
            {b.purchase?.solscan && (
              <a href={b.purchase.solscan} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-semibold text-sky hover:underline">
                Purchase transaction <ExternalLink className="size-3.5" aria-hidden />
              </a>
            )}
            {burn?.solscan && (
              <a href={burn.solscan} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-semibold text-sky hover:underline">
                Burn transaction <ExternalLink className="size-3.5" aria-hidden />
              </a>
            )}
          </div>
        </div>
      </div>

      <section aria-labelledby="receipt-share" className="rounded-[22px] border-2 border-line bg-surface p-6">
        <h2 id="receipt-share" className="text-2xl">
          Share this receipt
        </h2>
        <p className="mt-2 text-muted">The card above appears when this page's link is posted on X, Telegram or Discord.</p>
        <p className="mt-4 rounded-[14px] bg-sky-dim px-4 py-3 text-sm">{text}</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <a href={intent} target="_blank" rel="noreferrer noopener" className={buttonStyles({})}>
            Post on X <ExternalLink className="size-4" aria-hidden />
          </a>
          <Button variant="secondary" onClick={() => void copy()}>
            {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
            {copied ? "Link copied" : "Copy link"}
          </Button>
          <a href={`${path}/opengraph-image`} download={`${(r.symbol ?? "igloo").replace(/[^A-Za-z0-9]+/g, "-") || "igloo"}-block-${b.number}.png`} className={buttonStyles({ variant: "secondary" })}>
            <Download className="size-4" aria-hidden /> Download image
          </a>
        </div>
      </section>

      <nav aria-label="Other blocks" className="grid grid-cols-3 items-center gap-3 text-sm font-semibold">
        {typeof r.previous === "number" ? (
          <Link href={`/coin/${r.mint}/block/${r.previous}`} className="text-sky hover:underline">
            ← Block #{r.previous}
          </Link>
        ) : (
          <span />
        )}
        <Link href={`/coin/${r.mint}`} className="text-center text-sky hover:underline">
          Every block of this igloo
        </Link>
        {typeof r.next === "number" ? (
          <Link href={`/coin/${r.mint}/block/${r.next}`} className="text-right text-sky hover:underline">
            Block #{r.next} →
          </Link>
        ) : (
          <span className="text-right font-normal text-muted">Latest block</span>
        )}
      </nav>
    </div>
  );
}
