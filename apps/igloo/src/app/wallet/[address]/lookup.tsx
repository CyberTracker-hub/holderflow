"use client";

import { Address, EmptyState, ErrorState, Notice, Skeleton, StatusBadge, Table, Td, Th } from "@holderflow/ui-igloo";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api, solscanAccount } from "@/lib/api";
import { fmtDate, fmtToken } from "@/lib/format";
import type { WalletLookupResult } from "@/lib/types";

export function Lookup({ address }: { address: string }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["wallet", address], queryFn: () => api<WalletLookupResult>(`/v1/wallets/${address}`) });
  if (isLoading) return <Skeleton className="h-72" />;
  if (error || !data) return <ErrorState detail={error?.message} onRetry={() => void refetch()} />;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-10">
      <header>
        <h1 className="text-3xl">Wallet</h1>
        <Address value={address} href={solscanAccount(address)} full className="mt-2 text-muted" />
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          {data.mode === "HOLDERS" ? (
            <>
              <StatusBadge status={data.optedOut ? "CLOSED" : "ACTIVE"} />
              <span className="text-muted">{data.optedOut ? "Opted out: this wallet receives no distributions." : "Paid automatically by every campaign whose token it holds."}</span>
              <Link href="/enroll" className="text-sky hover:underline">
                {data.optedOut ? "Receive again" : "Opt out"}
              </Link>
            </>
          ) : (
            <>
              <StatusBadge status={data.enrolled ? "ACTIVE" : "CLOSED"} />
              <span className="text-muted">{data.enrolled ? `Enrolled until ${fmtDate(data.enrollmentExpiresAt)}` : "Not enrolled: this wallet receives no distributions."}</span>
              <Link href="/enroll" className="text-sky hover:underline">
                {data.enrolled ? "Manage enrollment" : "Enroll"}
              </Link>
            </>
          )}
        </div>
      </header>

      <section>
        <h2 className="mb-4 text-xl">Eligibility by campaign</h2>
        {data.campaigns.length === 0 ? (
          <EmptyState title="No active campaigns">Eligibility is evaluated per campaign. There are none running right now.</EmptyState>
        ) : (
          <ul className="grid gap-3">
            {data.campaigns.map((c) => (
              <li key={c.campaignId} className="rounded-lg border border-line p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Link href={`/coin/${c.mint}`} className="tabular font-medium hover:text-sky">
                    {c.symbol ? `$${c.symbol}` : `${c.mint.slice(0, 8)}…`}
                  </Link>
                  <StatusBadge status={c.eligible ? "READY" : "CLOSED"} className={c.eligible ? "" : "text-muted"} />
                </div>
                {c.eligible ? (
                  <p className="mt-2 text-sm text-muted">{data.mode === "HOLDERS" ? "Paid in every round, in proportion to its balance, as long as its share is worth more than it costs to send and it is among the largest holders the campaign pays per round." : "Eligible. Selection among eligible wallets is random and reproducible; eligibility is not a promise of a distribution."}</p>
                ) : (
                  <ul className="mt-2 list-disc pl-5 text-sm text-muted">
                    {c.reasons.map((r) => (
                      <li key={r.code}>{r.message}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-4 text-xl">Distributions received</h2>
        {data.distributions.length === 0 ? (
          <EmptyState title="Nothing received">This wallet has no confirmed distribution from any campaign.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Token</Th>
                <Th className="text-right">Amount</Th>
                <Th>Date</Th>
                <Th className="text-right">Last observed balance</Th>
                <Th>Transaction</Th>
              </tr>
            </thead>
            <tbody>
              {data.distributions.map((d) => (
                <tr key={`${d.mint}-${d.signature}`}>
                  <Td>
                    <Link href={`/coin/${d.mint}`} className="tabular hover:text-sky">
                      {d.symbol ? `$${d.symbol}` : `${d.mint.slice(0, 8)}…`}
                    </Link>
                  </Td>
                  <Td className="tabular text-right">{fmtToken(d.amount, d.decimals)}</Td>
                  <Td className="text-muted">{fmtDate(d.distributedAt)}</Td>
                  <Td className="tabular text-right" title={d.balanceObservedAt ? `Observed ${fmtDate(d.balanceObservedAt)}` : undefined}>
                    {fmtToken(d.lastObservedBalance, d.decimals)}
                  </Td>
                  <Td>{d.signature && d.solscan ? <Address value={d.signature} href={d.solscan} chars={5} className="text-muted" /> : "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>

      <Notice tone="info" title="What this page is based on">
        {data.privacy}
      </Notice>
    </div>
  );
}
