"use client";

import { Button, EmptyState, ErrorState, Figure, Skeleton, StatusBadge, Table, Td, Th } from "@holderflow/ui";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { IglooLegend, LiveIgloo } from "@/components/igloo";
import { api } from "@/lib/api";
import { fmtCompactToken, fmtCount, fmtDate, fmtPpm, fmtSol, fmtToken, timeAgo } from "@/lib/format";
import { burnFigures } from "@/lib/supply";
import type { CampaignDetail, Page, Round, RoundBurn } from "@/lib/types";

/**
 * Lamports per one million whole tokens, as an integer string (rounded down). Per-token prices
 * of these coins are too small to tell apart at nine decimals. Null when nothing was bought.
 */
function pricePerMillion(price: { lamports: string; tokens: string } | null | undefined, decimals: number): string | null {
  if (!price || BigInt(price.tokens) === 0n) return null;
  return ((BigInt(price.lamports) * 10n ** BigInt(decimals) * 1_000_000n) / BigInt(price.tokens)).toString();
}

export function DecisionBadge({ burn }: { burn: RoundBurn }) {
  const seal = burn.decision === "SEAL";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs ${seal ? "border-flow text-flow" : "border-fracture text-fracture"}`}>
      <span className={`size-1.5 rounded-full ${seal ? "bg-flow" : "bg-fracture"}`} aria-hidden />
      {seal ? "Seal" : "Fracture"}
    </span>
  );
}

/** The coin's igloo and the figures that describe it. */
export function IglooPanel({ c, now }: { c: CampaignDetail; now: number }) {
  const a = c.analytics;
  const unit = c.symbol ? ` ${c.symbol}` : "";
  const gone = burnFigures(c);
  const short = (units: bigint) => `${fmtCompactToken(units.toString(), c.decimals)}${unit}`;
  // The supply on Solana is the whole truth about what is burned; the vault's own part is named beside it.
  // The big figure is short, without the symbol, so that it fits a phone; the exact amount opens the line under it.
  const exact = `${fmtToken(gone.total.toString(), c.decimals)}${unit}`;
  const burnedNote = !gone.fromChain
    ? `${exact} by this vault; the supply on Solana could not be read just now`
    : `${exact}${gone.ppm === null ? "" : `, ${fmtPpm(gone.ppm)} of the supply`}, gone for good: ${short(gone.byVault)} by this vault${gone.byOthers !== null && gone.byOthers > 0n ? `, ${short(gone.byOthers)} by other holders` : ""}`;
  const lockedUnits = BigInt(c.vault?.bookTokenBalance ?? "0");
  const figures: Array<[string, string, string?]> = [
    ["Stockpile", fmtSol(c.vault?.confirmedBalanceLamports), `SOL in the vault, observed ${timeAgo(c.vault?.balanceObservedAt, now)}`],
    // Without a computed total there is nothing to show: a dash, never a zero that was not measured.
    ["Snow gathered", a ? fmtSol(a.solReceivedLamports.total) : "—", a ? `${fmtSol(a.solReceivedLamports.verifiedCreatorFee, 3)} of it verified creator fees` : "SOL the vault has received: not added up yet"],
    ["Spent on blocks", a ? fmtSol(a.solSpentLamports.total) : "—", a ? `${fmtSol(a.solSpentLamports.networkFees, 6)} of it network fees` : "purchases and network fees: not added up yet"],
    ["Blocks built", fmtCount(c.blocksBuilt ?? 0), "purchases the vault has made"],
    [gone.fromChain ? "Supply burned" : "Burned", fmtCompactToken(gone.total.toString(), c.decimals), burnedNote],
    ["Locked now", fmtCompactToken(lockedUnits.toString(), c.decimals), `${fmtToken(lockedUnits.toString(), c.decimals)}${unit} held by the vault until the next seal`],
  ];
  return (
    <section aria-label="This coin's igloo" className="grid gap-6 lg:grid-cols-[1fr_1.15fr] lg:items-center">
      <figure className="min-w-0">
        <LiveIgloo mint={c.mint} className="w-full" />
        <figcaption className="mt-3">
          <IglooLegend />
        </figcaption>
      </figure>
      <div>
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line">
          {figures.map(([label, value, sub]) => (
            <div key={label} className="bg-ink px-5 py-4">
              <Figure label={label} value={value} sub={sub} />
            </div>
          ))}
        </dl>
        <p className="mt-2 text-xs text-muted">
          {gone.fromChain
            ? "Supply burned is how far the coin's supply has fallen on Solana since it was registered here, read at most 30 seconds ago; it counts every burn, whoever made it. "
            : ""}
          What this vault burned and holds comes from the vault's ledger, which is checked against the chain after every transaction. The drawing shows the latest purchases, one block each.
        </p>
      </div>
    </section>
  );
}

/** Every purchase the vault made and what happened to it. */
export function Blocks({ mint, decimals }: { mint: string; decimals: number }) {
  const query = useInfiniteQuery({
    queryKey: ["token", mint, "rounds"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<Page<Round>>(`/v1/tokens/${mint}/rounds?limit=10${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (last) => last.nextCursor,
  });
  const rounds = query.data?.pages.flatMap((p) => p.items) ?? [];
  if (query.isLoading) return <Skeleton className="h-40" />;
  if (query.error) return <ErrorState detail={query.error.message} onRetry={() => void query.refetch()} />;
  if (rounds.length === 0) return <EmptyState title="No blocks yet">The first block is built once the vault holds at least the campaign's minimum. Until then the SOL stays in the vault and carries over.</EmptyState>;
  return (
    <div className="grid gap-3">
      <Table>
        <thead>
          <tr>
            <Th>Block</Th>
            <Th>Date</Th>
            <Th className="text-right">SOL spent</Th>
            <Th className="text-right">Tokens bought</Th>
            <Th className="text-right">Price paid, SOL per 1M</Th>
            <Th>Against the line</Th>
            <Th className="text-right">Burned</Th>
            <Th className="text-right">Left locked</Th>
            <Th>Transactions</Th>
          </tr>
        </thead>
        <tbody>
          {rounds.map((r) => {
            const burn = r.burn ?? null;
            const price = pricePerMillion(burn?.price, decimals);
            const line = pricePerMillion(burn?.line, decimals);
            return (
              <tr key={r.id}>
                <Td className="tabular">#{r.number}</Td>
                <Td className="whitespace-nowrap text-muted">{fmtDate(r.completedAt ?? r.startedAt)}</Td>
                <Td className="tabular text-right whitespace-nowrap">{fmtSol(r.solSpentLamports)}</Td>
                <Td className="tabular text-right whitespace-nowrap">{fmtToken(r.tokensPurchased, decimals)}</Td>
                <Td className="tabular text-right whitespace-nowrap">{price ? fmtSol(price, 9).replace(" SOL", "") : "—"}</Td>
                <Td>
                  {burn ? (
                    <>
                      <DecisionBadge burn={burn} />
                      <p className="mt-1 text-xs text-muted">{burn.line ? `line ${fmtSol(line, 9).replace(" SOL", "")}, set by block #${burn.line.round}` : "first purchase: no line yet"}</p>
                    </>
                  ) : (
                    <StatusBadge status={r.status} />
                  )}
                  {r.note && <p className="mt-1 max-w-[30ch] text-xs text-muted">{r.note}</p>}
                </Td>
                <Td className="tabular text-right">{burn ? (burn.burned === "0" ? <span className="text-muted">not yet</span> : fmtToken(burn.burned, decimals)) : "—"}</Td>
                <Td className="tabular text-right">{burn?.lockedAfter !== null && burn?.lockedAfter !== undefined ? fmtToken(burn.lockedAfter, decimals) : "—"}</Td>
                <Td>
                  <div className="flex flex-wrap gap-x-2 gap-y-1">
                    {r.purchase?.solscan && (
                      <a href={r.purchase.solscan} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-sky hover:underline">
                        purchase <ExternalLink className="size-3" />
                      </a>
                    )}
                    {burn?.solscan && (
                      <a href={burn.solscan} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-sky hover:underline">
                        burn <ExternalLink className="size-3" />
                      </a>
                    )}
                  </div>
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <p className="text-xs text-muted">Price paid is what that purchase cost per one million tokens: SOL spent divided by tokens received. A block seals when it is at or above the line and fractures when it is below. The decision is made on the exact amounts, not on the rounded figures shown.</p>
      {query.hasNextPage && (
        <Button variant="secondary" size="sm" className="justify-self-start" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          Load earlier blocks
        </Button>
      )}
    </div>
  );
}
