"use client";

import { cn } from "@holderflow/ui/variants";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { TokenMark, CopyMint, SimStamp } from "@/components/dam/bits";
import { TokenDam } from "@/components/dam/token-dam";
import { ticker, useDam } from "@/lib/dam";
import { Intelligence } from "./intelligence";
import { RewardsView } from "./rewards-view";
import { Terminal } from "./terminal";

const VIEWS = [
  ["dam", "Dam"],
  ["terminal", "Terminal"],
  ["intelligence", "Intelligence"],
  ["rewards", "Rewards"],
] as const;
type View = (typeof VIEWS)[number][0];

/** One token, four views of it. The choice is in the address, and switching keeps the interval and the filters that are there. */
export function TokenShell({ mint }: { mint: string }) {
  const params = useSearchParams();
  const view: View = VIEWS.some(([id]) => id === params.get("view")) ? (params.get("view") as View) : "dam";
  const href = (id: View) => {
    const next = new URLSearchParams(params.toString());
    if (id === "dam") next.delete("view");
    else next.set("view", id);
    const query = next.toString();
    return `/dam/${mint}${query ? `?${query}` : ""}`;
  };
  return (
    <>
      <nav className="border-b-2 border-pine bg-surface" aria-label="Views of this token">
        <div className="container-page flex h-12 items-center gap-1 overflow-x-auto">
          {VIEWS.map(([id, label]) => (
            <Link key={id} href={href(id)} scroll={false} aria-current={view === id ? "page" : undefined} className={cn("flex h-9 shrink-0 items-center rounded-md px-3.5 text-sm font-semibold hover:bg-paper-2", view === id && "bg-pine text-paper hover:bg-pine")}>
              {label}
            </Link>
          ))}
          <Link href={`/explorer?q=${mint}`} className="ml-auto hidden h-9 shrink-0 items-center px-2 text-sm font-semibold text-river-deep underline underline-offset-4 sm:flex">
            Open in Explorer
          </Link>
        </div>
      </nav>
      {view === "dam" ? (
        <TokenDam mint={mint} />
      ) : (
        <div className="container-page pt-6">
          <TokenHeader mint={mint} />
          {view === "terminal" ? <Terminal mint={mint} /> : view === "intelligence" ? <Intelligence mint={mint} /> : <RewardsView mint={mint} />}
        </div>
      )}
    </>
  );
}

function TokenHeader({ mint }: { mint: string }) {
  const dam = useDam(mint);
  if (dam.isLoading) return <div className="h-14 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  if (!dam.data) return <h1 className="text-3xl">{dam.isError && (dam.error as { status?: number }).status !== 404 ? "The API did not answer" : "No dam at this address"}</h1>;
  const d = dam.data;
  return (
    <header className="flex flex-wrap items-center gap-4">
      <TokenMark dam={d} size={48} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-3xl break-words">{d.name ?? ticker(d)}</h1>
          {d.symbol && <span className="tabular text-lg font-bold text-muted">${d.symbol}</span>}
          {d.simulated && <SimStamp />}
        </div>
        <CopyMint mint={d.mint} />
      </div>
    </header>
  );
}
