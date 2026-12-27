"use client";

import { Address, EmptyState, ErrorState, Panel, Skeleton, StatusBadge, Table, Td, Th, shortAddress } from "@holderflow/ui-igloo";
import Link from "next/link";
import { solscanAccount, solscanTx } from "@/lib/api";
import { EVENT_LABEL, IGLOO_STATE, fmtBps, fmtCount, fmtSol, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import type { ActivityItem, CampaignSummary } from "@/lib/types";

/** Token avatar: the logo when the token has one, otherwise its initials. Never a stock image. */
export function TokenMark({ symbol, logoUri, size = 36 }: { symbol: string | null; logoUri?: string | null; size?: number }) {
  if (logoUri && logoUri.startsWith("https://")) {
    return <img src={logoUri} alt="" width={size} height={size} className="rounded-full border border-line object-cover" style={{ width: size, height: size }} loading="lazy" referrerPolicy="no-referrer" />;
  }
  return (
    <span className="tabular grid shrink-0 place-items-center rounded-full border border-line bg-ink-2 text-xs text-muted" style={{ width: size, height: size }} aria-hidden>
      {(symbol ?? "?").slice(0, 3)}
    </span>
  );
}

const UNAVAILABLE = "Not indexed by this deployment";

export function CampaignCard({ c }: { c: CampaignSummary }) {
  return (
    <Panel className="flex min-w-0 flex-col transition-colors hover:border-muted/50">
      <Link href={`/coin/${c.mint}`} className="flex items-center gap-3 p-4 pb-3">
        <TokenMark symbol={c.symbol} logoUri={c.logoUri} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{c.name ?? "Unnamed token"}</span>
          <span className="tabular block text-sm text-muted">{c.symbol ? `$${c.symbol}` : shortAddress(c.mint)}</span>
        </span>
        <StatusBadge status={c.state} />
      </Link>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-line-soft px-4 py-3 text-sm">
        {[
          ["Wallets reached", fmtCount(c.walletsReached)],
          ["Retained now", c.retainedRecipients === null ? "—" : `${fmtCount(c.retainedRecipients)} (${fmtBps(c.retentionBps)})`],
          ["Spent on distribution", fmtSol(c.solSpentLamports, 3)],
          ["Rounds", fmtCount(c.roundCount)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="tabular mt-0.5">{value}</dd>
          </div>
        ))}
        <div title={UNAVAILABLE}>
          <dt className="text-xs text-muted">Market cap</dt>
          <dd className="tabular mt-0.5 text-muted">—</dd>
        </div>
        <div title={UNAVAILABLE}>
          <dt className="text-xs text-muted">24h volume</dt>
          <dd className="tabular mt-0.5 text-muted">—</dd>
        </div>
      </dl>
      <div className="mt-auto border-t border-line-soft px-4 py-2.5">
        <Address value={c.mint} href={solscanAccount(c.mint)} chars={6} className="text-muted" />
      </div>
    </Panel>
  );
}

export function CampaignTable({ items, burn = false }: { items: CampaignSummary[]; burn?: boolean }) {
  return (
    <Table>
      <thead>
        <tr>
          <Th>Token</Th>
          <Th>Status</Th>
          {burn ? <Th className="text-right">Snow gathered</Th> : <Th className="text-right">Wallets reached</Th>}
          {!burn && <Th className="text-right">Retained</Th>}
          {!burn && <Th className="text-right">Retention</Th>}
          <Th className="text-right">Spent</Th>
          <Th className="text-right">{burn ? "Blocks" : "Rounds"}</Th>
          <Th>Registered</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((c) => (
          <tr key={c.campaignId} className="hover:bg-ink-2/60">
            <Td>
              <Link href={`/coin/${c.mint}`} className="flex items-center gap-2.5">
                <TokenMark symbol={c.symbol} logoUri={c.logoUri} size={28} />
                <span>
                  <span className="block font-medium">{c.name ?? "Unnamed token"}</span>
                  <span className="tabular text-xs text-muted">{c.symbol ? `$${c.symbol}` : shortAddress(c.mint)}</span>
                </span>
              </Link>
            </Td>
            <Td>
              <StatusBadge status={c.state} label={burn ? IGLOO_STATE[c.state] : undefined} />
            </Td>
            {burn ? <Td className="tabular text-right">{fmtSol(c.solReceivedLamports, 3)}</Td> : <Td className="tabular text-right">{fmtCount(c.walletsReached)}</Td>}
            {!burn && <Td className="tabular text-right">{fmtCount(c.retainedRecipients)}</Td>}
            {!burn && <Td className="tabular text-right">{fmtBps(c.retentionBps)}</Td>}
            <Td className="tabular text-right">{fmtSol(c.solSpentLamports, 3)}</Td>
            <Td className="tabular text-right">{burn ? (c.blocksBuilt ?? 0) : c.roundCount}</Td>
            <Td className="text-muted">{new Date(c.registeredAt).toLocaleDateString("en-GB", { dateStyle: "medium" })}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export function ActivityList({ items, loading, error, onRetry }: { items: ActivityItem[] | undefined; loading: boolean; error: Error | null; onRetry: () => void }) {
  const now = useNow();
  if (loading) return <div className="grid gap-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>;
  if (error) return <ErrorState detail={error.message} onRetry={onRetry} />;
  if (!items?.length) return <EmptyState title="No confirmed activity yet">Deposits, purchases, burns and distributions appear here the moment their transactions confirm. Nothing is shown before that.</EmptyState>;
  return (
    <ul className="divide-y divide-line-soft rounded-lg border border-line">
      {items.map((item, i) => (
        <li key={`${item.signature ?? item.mint}-${item.type}-${i}`} className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
          <TokenMark symbol={item.symbol} logoUri={item.logoUri} size={30} />
          <div className="min-w-0">
            <p className="truncate">
              <span className="font-medium">{EVENT_LABEL[item.type] ?? item.type}</span>{" "}
              <Link href={`/coin/${item.mint}`} className="tabular text-sky hover:underline">
                {item.symbol ? `$${item.symbol}` : shortAddress(item.mint)}
              </Link>
            </p>
            <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted">
              <span>{timeAgo(item.at, now)}</span>
              {item.detail && <span>{item.detail.toLowerCase().replace(/_/g, " ")}</span>}
              {item.signature && (
                <a href={solscanTx(item.signature)} target="_blank" rel="noreferrer noopener" className="tabular hover:text-sky" title="View transaction on Solscan">
                  {shortAddress(item.signature, 6)}
                </a>
              )}
            </p>
          </div>
          <div className="text-right">
            {item.amountKind === "LAMPORTS" && <p className="tabular">{fmtSol(item.amount)}</p>}
            <StatusBadge status={item.status === "RECORDED" ? "CONFIRMED" : item.status} className="mt-0.5" />
          </div>
        </li>
      ))}
    </ul>
  );
}
