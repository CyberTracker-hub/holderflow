"use client";

import { Button, EmptyState, ErrorState, Field, Input, Skeleton, cn } from "@holderflow/ui-igloo";
import { useInfiniteQuery } from "@tanstack/react-query";
import { LayoutGrid, Rows3 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { CampaignCard, CampaignTable } from "@/components/campaigns";
import { BURNS, api } from "@/lib/api";
import { IglooCard } from "@/components/igloo";
import { IglooLeaderboard } from "@/components/igloo-extras";
import type { CampaignSummary, Page } from "@/lib/types";

type View = "all" | "recent" | "active" | "awaiting" | "distributed" | "retention" | "value";
const VIEWS: ReadonlyArray<readonly [View, string]> = BURNS
  ? [
      ["all", "Every igloo"],
      ["active", "Building"],
      ["awaiting", "Waiting for snow"],
      ["distributed", "Latest block"],
      ["value", "Most spent on blocks"],
    ]
  : [
      ["all", "All campaigns"],
      ["recent", "Recently registered"],
      ["active", "Active"],
      ["awaiting", "Awaiting funding"],
      ["distributed", "Recently distributed"],
      ["retention", "Highest retention"],
      ["value", "Largest distribution"],
    ];

const ACTIVE = new Set(["READY", "QUOTING", "PURCHASING", "PURCHASE_CONFIRMED", "SELECTING_RECIPIENTS", "DISTRIBUTING", "RECONCILING", "COMPLETED"]);

export function Explore({ initialSearch, initialBoard = false }: { initialSearch: string; initialBoard?: boolean }) {
  const [board, setBoard] = useState(initialBoard);
  const [view, setView] = useState<View>("all");
  const [layout, setLayout] = useState<"cards" | "table">("cards");
  const [search, setSearch] = useState(initialSearch);
  const [since, setSince] = useState("");
  const [minReached, setMinReached] = useState("");
  const [minRetention, setMinRetention] = useState("");
  const [minSpent, setMinSpent] = useState("");

  const query = useInfiniteQuery({
    queryKey: ["tokens", "explore", search],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: "48" });
      if (search.trim()) params.set("search", search.trim());
      if (pageParam) params.set("cursor", pageParam);
      return api<Page<CampaignSummary>>(`/v1/tokens?${params}`);
    },
    getNextPageParam: (last) => last.nextCursor,
  });

  const items = useMemo(() => {
    let list = query.data?.pages.flatMap((p) => p.items) ?? [];
    if (view === "active") list = list.filter((c) => ACTIVE.has(c.state));
    if (view === "awaiting") list = list.filter((c) => c.state === "AWAITING_FUNDS");
    if (view === "distributed") list = list.filter((c) => c.lastRoundAt).sort((a, b) => (b.lastRoundAt ?? "").localeCompare(a.lastRoundAt ?? ""));
    if (view === "retention") list = list.filter((c) => c.retentionBps !== null).sort((a, b) => Number(b.retentionBps) - Number(a.retentionBps));
    if (view === "value") list = [...list].sort((a, b) => (BigInt(b.solSpentLamports) > BigInt(a.solSpentLamports) ? 1 : -1));
    if (since) list = list.filter((c) => c.registeredAt >= since);
    if (minReached) list = list.filter((c) => c.walletsReached >= Number(minReached));
    if (minRetention) list = list.filter((c) => c.retentionBps !== null && Number(c.retentionBps) >= Number(minRetention) * 100);
    if (minSpent && /^\d+(\.\d+)?$/.test(minSpent)) list = list.filter((c) => Number(BigInt(c.solSpentLamports) / 1_000_000n) / 1000 >= Number(minSpent));
    return list;
  }, [query.data, view, since, minReached, minRetention, minSpent]);

  const filtered = Boolean(since || minReached || minRetention || minSpent || view !== "all");

  return (
    <div className="grid gap-6">
      {BURNS ? (
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex gap-2" role="tablist" aria-label="Village views">
            {([[false, "Every igloo"], [true, "Leaderboard"]] as const).map(([value, label]) => (
              <button key={label} role="tab" aria-selected={board === value} onClick={() => setBoard(value)} className={cn("display rounded-full border-2 px-6 py-2.5 text-lg transition-colors", board === value ? "border-flow bg-flow-dim" : "border-line bg-surface text-muted hover:border-flow")}>
                {label}
              </button>
            ))}
          </div>
          {!board && (
            <div className="w-full max-w-sm">
              <Field label="Find an igloo" htmlFor="q" hint="Name, symbol or exact mint">
                <Input id="q" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="e.g. FROST" />
              </Field>
            </div>
          )}
        </div>
      ) : (
        <>
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Campaign views">
        {VIEWS.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={view === key} onClick={() => setView(key)} className={cn("rounded-md border px-3 py-1.5 text-sm", view === key ? "border-flow/50 bg-flow/10 text-text" : "border-line text-muted hover:text-text")}>
            {label}
          </button>
        ))}
        <div className="ml-auto flex rounded-md border border-line p-0.5">
          {(["cards", "table"] as const).map((mode) => (
            <button key={mode} onClick={() => setLayout(mode)} aria-pressed={layout === mode} aria-label={`${mode} layout`} className={cn("grid size-8 place-items-center rounded", layout === mode ? "bg-surface text-text" : "text-muted")}>
              {mode === "cards" ? <LayoutGrid className="size-4" /> : <Rows3 className="size-4" />}
            </button>
          ))}
        </div>
      </div>

      <div className={`grid gap-4 rounded-lg border border-line bg-ink-2 p-4 sm:grid-cols-2 ${BURNS ? "lg:grid-cols-3" : "lg:grid-cols-5"}`}>
        <Field label="Search" htmlFor="q" hint="Name, symbol or exact mint">
          <Input id="q" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="e.g. IGLOO" />
        </Field>
        <Field label="Registered since" htmlFor="since">
          <Input id="since" type="date" value={since} onChange={(e) => setSince(e.target.value)} />
        </Field>
        {!BURNS && (
          <Field label="Wallets reached, at least" htmlFor="reach">
            <Input id="reach" inputMode="numeric" value={minReached} onChange={(e) => setMinReached(e.target.value.replace(/\D/g, ""))} placeholder="0" />
          </Field>
        )}
        {!BURNS && (
          <Field label="Retention, at least (%)" htmlFor="ret">
            <Input id="ret" inputMode="numeric" value={minRetention} onChange={(e) => setMinRetention(e.target.value.replace(/\D/g, "").slice(0, 3))} placeholder="0" />
          </Field>
        )}
        <Field label="Spent, at least (SOL)" htmlFor="spent">
          <Input id="spent" inputMode="decimal" value={minSpent} onChange={(e) => setMinSpent(e.target.value)} placeholder="0" />
        </Field>
        <p className={`text-xs text-muted sm:col-span-2 ${BURNS ? "lg:col-span-3" : "lg:col-span-5"}`}>Liquidity and market-cap filters are not offered: this deployment does not index market data, and it will not estimate it.</p>
      </div>

        </>
      )}

      {BURNS && board ? (
        <IglooLeaderboard />
      ) : query.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-56" />)}</div>
      ) : query.error ? (
        <ErrorState detail={query.error.message} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={filtered || search ? "Nothing matches these filters" : BURNS ? "The village is empty" : "No campaigns registered yet"}
          action={
            filtered || search ? undefined : (
              <Link href="/register" className="text-sm text-sky hover:underline">
                Register a token
              </Link>
            )
          }
        >
          {filtered || search ? "Loosen a filter or clear the search to see more." : "When a creator registers a token it shows up here."}
        </EmptyState>
      ) : layout === "cards" ? (
        <div className={BURNS ? "grid gap-5 sm:grid-cols-2 lg:grid-cols-4" : "grid gap-4 sm:grid-cols-2 lg:grid-cols-3"}>
          {items.map((c) => (
            BURNS ? <IglooCard key={c.campaignId} c={c} /> : <CampaignCard key={c.campaignId} c={c} />
          ))}
        </div>
      ) : (
        <CampaignTable items={items} burn={BURNS} />
      )}

      {!(BURNS && board) && query.hasNextPage && (
        <Button variant="secondary" className="justify-self-center" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          Load more
        </Button>
      )}
    </div>
  );
}
