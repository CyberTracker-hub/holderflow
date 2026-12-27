"use client";

import { EmptyState, ErrorState, Notice, Skeleton, StatusBadge, Table, Td, Th, cn, shortAddress } from "@holderflow/ui-igloo";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { TokenMark } from "@/components/campaigns";
import { api } from "@/lib/api";
import { fmtBps, fmtCount, fmtSol, fmtUsdMicros, timeAgo } from "@/lib/format";
import type { LeaderboardEntry } from "@/lib/types";

interface Board {
  window: string;
  ranking: string;
  note: string;
  items: LeaderboardEntry[];
  definitions: Record<string, string>;
  asOf: string;
}

const WINDOWS = [
  ["24h", "24 hours"],
  ["7d", "7 days"],
  ["30d", "30 days"],
  ["all", "All time"],
] as const;

export function Leaderboard() {
  const [window, setWindow] = useState<(typeof WINDOWS)[number][0]>("all");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["leaderboard", window], queryFn: () => api<Board>(`/v1/leaderboard?window=${window}`), refetchInterval: 20_000 });

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Time window">
        {WINDOWS.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={window === key} onClick={() => setWindow(key)} className={cn("rounded-md border px-3 py-1.5 text-sm", window === key ? "border-flow/50 bg-flow/10" : "border-line text-muted hover:text-text")}>
            {label}
          </button>
        ))}
        {data && <span className="ml-auto self-center text-xs text-muted">Updated {timeAgo(data.asOf)}</span>}
      </div>

      {isLoading ? (
        <Skeleton className="h-72" />
      ) : error || !data ? (
        <ErrorState detail={error?.message} onRetry={() => void refetch()} />
      ) : data.items.length === 0 ? (
        <EmptyState title="No campaigns to rank yet">The leaderboard fills in once campaigns have completed distribution rounds.</EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Rank</Th>
              <Th>Token</Th>
              <Th className="text-right" title={data.definitions.walletsReached}>Wallets reached</Th>
              <Th className="text-right" title={data.definitions.retainedRecipients}>Retained now</Th>
              <Th className="text-right" title={data.definitions.retentionRate}>Retention</Th>
              <Th className="text-right" title={data.definitions.solSpent}>SOL distributed</Th>
              <Th className="text-right" title={data.definitions.distributionValue}>Value</Th>
              <Th className="text-right">Rounds</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((e) => (
              <tr key={e.campaignId} className="hover:bg-ink-2/60">
                <Td className="tabular text-muted">{e.rank}</Td>
                <Td>
                  <Link href={`/coin/${e.mint}`} className="flex items-center gap-2.5">
                    <TokenMark symbol={e.symbol} size={28} />
                    <span>
                      <span className="block font-medium">{e.name ?? "Unnamed token"}</span>
                      <span className="tabular text-xs text-muted">{e.symbol ? `$${e.symbol}` : shortAddress(e.mint)}</span>
                    </span>
                  </Link>
                </Td>
                <Td className="tabular text-right">{fmtCount(e.walletsReached)}</Td>
                <Td className="tabular text-right">
                  {fmtCount(e.retainedRecipients)}
                  <span className="block text-xs text-muted">of {fmtCount(e.observedRecipients)} observed</span>
                </Td>
                <Td className="tabular text-right">{fmtBps(e.retentionBps)}</Td>
                <Td className="tabular text-right">{fmtSol(e.solDistributedLamports, 3)}</Td>
                <Td className="tabular text-right">{fmtUsdMicros(e.distributionValueUsdMicros)}</Td>
                <Td className="tabular text-right">{e.completedRounds}</Td>
                <Td>
                  <StatusBadge status={e.state} />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {data && (
        <div className="grid gap-4 md:grid-cols-2">
          <Notice tone="info" title="How the ranking works">
            {data.ranking} A campaign cannot climb by sending dust to many wallets: reach alone does not rank, and each campaign's own cost rule limits how small a drop can be.
          </Notice>
          <Notice tone="info" title="Recipients are not buyers">
            {data.note}
          </Notice>
          <dl className="grid gap-3 text-sm md:col-span-2 md:grid-cols-2">
            {(["walletsReached", "retainedRecipients", "retentionRate", "solSpent", "distributionValue"] as const).map((key) => (
              <div key={key}>
                <dt className="font-medium">{{ walletsReached: "Wallets reached", retainedRecipients: "Retained now", retentionRate: "Retention", solSpent: "SOL distributed", distributionValue: "Value" }[key]}</dt>
                <dd className="text-muted">{data.definitions[key]}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
