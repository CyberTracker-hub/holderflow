"use client";

import { cn } from "@holderflow/ui/variants";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Chip, SimStamp } from "@/components/dam/bits";
import { XTokenPage } from "@/components/dam/x-pages";
import { useXToken } from "@/lib/xlayer";
import { XIntelligence } from "./x-intelligence";
import { XRewards } from "./x-rewards";
import { XTerminal } from "./x-terminal";

const VIEWS = [
  ["dam", "Token"],
  ["terminal", "Terminal"],
  ["intelligence", "Intelligence"],
  ["rewards", "Rewards"],
] as const;
type View = (typeof VIEWS)[number][0];

/** One X Layer token, four views of it. The choice is in the address, so a link or a reload shows the same view. */
export function XTokenShell({ address }: { address: string }) {
  const params = useSearchParams();
  const token = useXToken(address);
  const view: View = VIEWS.some(([id]) => id === params.get("view")) ? (params.get("view") as View) : "dam";
  const href = (id: View) => {
    const next = new URLSearchParams(params.toString());
    if (id === "dam") next.delete("view");
    else next.set("view", id);
    const query = next.toString();
    return `/x/${address}${query ? `?${query}` : ""}`;
  };
  // An address that is not listed gets the plain "no launch here" page, without views that would have nothing to show.
  if (!token.data) return <XTokenPage address={address} />;
  const t = token.data;
  return (
    <>
      <nav className="border-b-2 border-pine bg-surface" aria-label="Views of this token">
        <div className="container-page flex h-12 items-center gap-1 overflow-x-auto">
          {VIEWS.map(([id, label]) => (
            <Link key={id} href={href(id)} scroll={false} aria-current={view === id ? "page" : undefined} className={cn("flex h-9 shrink-0 items-center rounded-md px-3.5 text-sm font-semibold hover:bg-paper-2", view === id && "bg-pine text-paper hover:bg-pine")}>
              {label}
            </Link>
          ))}
          <Link href={`/x/verify?q=${t.address}`} className="ml-auto hidden h-9 shrink-0 items-center px-2 text-sm font-semibold text-river-deep underline underline-offset-4 sm:flex">
            Verify this launch
          </Link>
        </div>
      </nav>
      {view === "dam" ? (
        <XTokenPage address={address} />
      ) : (
        <div className="container-page pt-6">
          <header className="flex flex-wrap items-center gap-4">
            <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded-full border-2 border-pine bg-water font-display text-xl font-extrabold">
              {t.symbol.slice(0, 1)}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h1 className="text-3xl break-words">{t.name}</h1>
                <span className="tabular text-lg font-bold text-muted">${t.symbol}</span>
                <Chip>X Layer</Chip>
                {t.simulated && <SimStamp />}
              </div>
              <p className="tabular text-sm break-all text-muted">{t.address}</p>
            </div>
          </header>
          {view === "terminal" ? <XTerminal token={t} /> : view === "intelligence" ? <XIntelligence token={t} /> : <XRewards token={t} />}
        </div>
      )}
    </>
  );
}
