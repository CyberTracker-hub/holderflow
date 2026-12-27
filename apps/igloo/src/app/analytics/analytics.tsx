"use client";

import { EmptyState, ErrorState, Figure, SectionHeading, Skeleton, Table, Td, Th, shortAddress } from "@holderflow/ui-igloo";
import { useQueries, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/api";
import { fmtBps, fmtCount, fmtSol, timeAgo } from "@/lib/format";
import type { CampaignDetail, CampaignSummary, Page, Stats } from "@/lib/types";

const FORMULAS: Array<[string, string, string]> = [
  ["Retention rate", "retained recipients ÷ observed eligible recipients", "Only recipients whose balance was actually observed after the window count. Unobserved recipients are reported separately, never assumed either way."],
  ["Cost per recipient", "total campaign expenditure ÷ confirmed unique recipients", "Expenditure is purchases plus account rent plus network fees."],
  ["Cost per retained recipient", "total campaign expenditure ÷ observed retained recipients", "Rises when recipients sell; undefined until at least one retained recipient has been observed."],
];

export function Analytics() {
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/v1/stats") });
  const tokens = useQuery({ queryKey: ["tokens", "analytics"], queryFn: () => api<Page<CampaignSummary>>("/v1/tokens?limit=25&sort=reach") });
  const details = useQueries({ queries: (tokens.data?.items ?? []).map((t) => ({ queryKey: ["token", t.mint], queryFn: () => api<CampaignDetail>(`/v1/tokens/${t.mint}`) })) });
  const rows = details.map((d) => d.data).filter((d): d is CampaignDetail => Boolean(d?.analytics));
  const s = stats.data;
  const retention = s && s.observedRecipients > 0 ? Math.floor((s.retainedRecipients * 10_000) / s.observedRecipients) : null;

  return (
    <div className="grid gap-12">
      <section>
        {stats.error ? (
          <ErrorState detail={stats.error.message} onRetry={() => void stats.refetch()} />
        ) : (
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-4">
            {[
              ["Wallets reached", fmtCount(s?.uniqueWalletsReached)],
              ["Observed retention", fmtBps(retention), s ? `${fmtCount(s.retainedRecipients)} of ${fmtCount(s.observedRecipients)} observed` : undefined],
              ["SOL spent", fmtSol(s?.totalSolSpentLamports, 3)],
              ["Completed rounds", fmtCount(s?.completedRounds)],
            ].map(([label, value, sub]) => (
              <div key={label} className="bg-ink px-5 py-4">
                <Figure label={label!} value={value} sub={sub} loading={stats.isLoading} />
              </div>
            ))}
          </dl>
        )}
        {s && <p className="mt-2 text-xs text-muted">Across all campaigns, from recorded data, {timeAgo(s.asOf)}.</p>}
      </section>

      <section>
        <SectionHeading title="Campaign effectiveness" description="What each campaign paid to reach a wallet, and to reach one that still holds. Lower is not automatically better: very cheap drops are usually worthless ones." />
        {tokens.isLoading ? (
          <Skeleton className="h-56" />
        ) : tokens.error ? (
          <ErrorState detail={tokens.error.message} onRetry={() => void tokens.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="No analytics yet">Effectiveness figures appear after a campaign's first completed round and the indexer's next pass.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Token</Th>
                <Th className="text-right">Reached</Th>
                <Th className="text-right">Cost per recipient</Th>
                <Th className="text-right">Cost per retained</Th>
                <Th className="text-right">1h</Th>
                <Th className="text-right">24h</Th>
                <Th className="text-right">7d</Th>
                <Th className="text-right">30d</Th>
                <Th className="text-right">Completion</Th>
                <Th className="text-right">Failed tx</Th>
                <Th className="text-right">Avg tx fee</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const a = c.analytics!;
                return (
                  <tr key={c.campaignId}>
                    <Td>
                      <Link href={`/coin/${c.mint}`} className="tabular hover:text-sky">
                        {c.symbol ? `$${c.symbol}` : shortAddress(c.mint)}
                      </Link>
                    </Td>
                    <Td className="tabular text-right">{fmtCount(a.walletsReached)}</Td>
                    <Td className="tabular text-right">{fmtSol(a.costPerRecipientLamports, 6)}</Td>
                    <Td className="tabular text-right">{fmtSol(a.costPerRetainedRecipientLamports, 6)}</Td>
                    {(["1h", "24h", "7d", "30d"] as const).map((w) => (
                      <Td key={w} className="tabular text-right" title={`${a.retention[w].retained} of ${a.retention[w].observed} observed; ${a.retention[w].notYetDue} not yet due; ${a.retention[w].unobserved} not observed`}>
                        {fmtBps(a.retention[w].rateBps)}
                      </Td>
                    ))}
                    <Td className="tabular text-right">{fmtBps(a.completionRateBps)}</Td>
                    <Td className="tabular text-right">{fmtBps(a.transactions.failureRateBps)}</Td>
                    <Td className="tabular text-right">{fmtSol(a.transactions.averageFeeLamports, 6)}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        <p className="mt-2 text-xs text-muted">A dash means the figure is not known yet. Hover a retention cell for its sample. Organic purchases are not reported: they cannot be reliably told apart from other buying with the data this deployment records.</p>
      </section>

      <section>
        <SectionHeading title="How the numbers are defined" />
        <div className="grid gap-4 md:grid-cols-3">
          {FORMULAS.map(([name, formula, note]) => (
            <div key={name} className="rounded-lg border border-line p-5">
              <h3 className="text-base font-medium">{name}</h3>
              <p className="tabular mt-2 text-sm text-flow">{formula}</p>
              <p className="mt-2 text-sm text-muted">{note}</p>
            </div>
          ))}
        </div>
        <ul className="mt-5 grid max-w-[80ch] gap-2 text-sm text-muted">
          <li>Retention means a recipient still held a positive balance when last observed. It says nothing about purchasing intent or engagement, and it does not show that a campaign caused any trading.</li>
          <li>Historical USD values use the SOL price recorded at the time of each round. Where no such observation exists the value is left blank; it is never back-filled with today's price.</li>
          <li>Token amounts are never added together across different tokens.</li>
        </ul>
      </section>
    </div>
  );
}
