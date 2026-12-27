"use client";

import { Button, EmptyState, ErrorState, Figure, Skeleton, StatusBadge, Table, Td, Th } from "@holderflow/ui-igloo";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Clock, ExternalLink } from "lucide-react";
import Link from "next/link";
import { IglooLegend, LiveIgloo } from "@/components/igloo";
import { PurchaseStatusPanel } from "@/components/purchase-status";
import { api } from "@/lib/api";
import { fmtCompactToken, fmtCount, fmtDate, fmtPair, fmtPpm, fmtSol, fmtToken, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { burnFigures } from "@/lib/supply";
import type { CampaignDetail, Page, PairInfo, Round, RoundBurn } from "@/lib/types";

/**
 * Lamports per one million whole tokens, as an integer string (rounded down). Per-token prices
 * of these coins are too small to tell apart at nine decimals. Null when nothing was bought.
 */
function pricePerMillion(price: { lamports: string; tokens: string } | null | undefined, decimals: number): string | null {
  if (!price || BigInt(price.tokens) === 0n) return null;
  return ((BigInt(price.lamports) * 10n ** BigInt(decimals) * 1_000_000n) / BigInt(price.tokens)).toString();
}

/**
 * The same, for a coin bought with a pair token: that token's base units per one million whole
 * coins, as an integer string (rounded down). Null when nothing was bought.
 */
function pairPricePerMillion(price: { quote: string; tokens: string } | null | undefined, decimals: number): string | null {
  if (!price || BigInt(price.tokens) === 0n) return null;
  return ((BigInt(price.quote) * 10n ** BigInt(decimals) * 1_000_000n) / BigInt(price.tokens)).toString();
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

const clock = (seconds: number): string => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h > 0 ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s).padStart(2, "0")}`;
};

/**
 * Shown only when an older API answers without `purchaseStatus` (see PurchaseStatusPanel).
 * When the vault may buy next. The time comes from the campaign (`nextEligibleAt`): after every
 * purchase the vault waits a set interval. Being past that time does not mean a purchase follows;
 * the vault also has to hold enough for a block.
 */
export function NextPurchase({ c }: { c: CampaignDetail }) {
  const now = useNow(1_000);
  if (c.state === "CLOSED" || c.state === "PAUSED" || c.pauseRequested) return null;
  const at = c.nextEligibleAt ? new Date(c.nextEligibleAt).getTime() : null;
  const left = at === null ? null : Math.max(0, Math.ceil((at - now) / 1000));
  const minutes = Math.round(Number(c.settings?.intervalSeconds ?? 900) / 60);
  const buysWith = c.pair ? c.pair.symbol : "SOL";
  return (
    <div className="mt-3 flex items-center gap-4 rounded-lg border border-line bg-ink px-4 py-3" aria-label="Next purchase">
      <Clock className="size-6 shrink-0 text-sky" aria-hidden />
      <div className="min-w-0">
        {left === null ? (
          <p className="font-bold">No purchase yet</p>
        ) : left > 0 ? (
          <p className="font-bold">
            Earliest next purchase in <span className="tabular text-xl text-sky" role="timer">{clock(left)}</span>
          </p>
        ) : (
          <p className="font-bold">The wait since the last purchase is over</p>
        )}
        <p className="text-sm text-muted">
          {left === null
            ? `The vault makes its first purchase at a check after it holds enough ${buysWith} for a block.`
            : left > 0
              ? `At ${new Date(at!).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} your time. The vault waits at least ${minutes} minutes after a purchase, and buys only when it holds enough ${buysWith} for a block.`
              : `The vault buys at its next check if it holds enough ${buysWith} for a block. Until then nothing is bought.`}
        </p>
      </div>
    </div>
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
  // A coin paired with something other than SOL earns and spends that token: its three money figures are in it, never in SOL.
  const pair = c.pair ?? null;
  const own = pair ? (c.pairTokens?.find((t) => t.isOwnPair) ?? { ...pair, isOwnPair: true, received: "0", spentOnCoin: "0", exchangedForSol: "0", held: "0" }) : null;
  const others = (c.pairTokens ?? []).filter((t) => !t.isOwnPair);
  const exchangedSol = c.exchangedSol && c.exchangedSol.exchanges > 0 ? c.exchangedSol : null;
  const money: Array<[string, string, string?]> =
    pair && own
      ? [
          ["Stockpile", fmtPair(own.held, pair), `${pair.symbol} in the vault to buy with, and ${fmtSol(c.vault?.confirmedBalanceLamports)} for network fees`],
          ["Snow gathered", fmtPair(own.received, pair), `creator fees, paid in ${pair.symbol} because the coin trades against ${pair.symbol}`],
          ["Spent on blocks", fmtPair(own.spentOnCoin, pair), a ? `and ${fmtSol(a.solSpentLamports.total, 6)} in network fees and account rent` : `purchases, paid in ${pair.symbol}`],
        ]
      : [
          ["Stockpile", fmtSol(c.vault?.confirmedBalanceLamports), `SOL in the vault, observed ${timeAgo(c.vault?.balanceObservedAt, now)}`],
          // Without a computed total there is nothing to show: a dash, never a zero that was not measured.
          ["Snow gathered", a ? fmtSol(a.solReceivedLamports.total) : "—", a ? `${fmtSol(a.solReceivedLamports.verifiedCreatorFee, 3)} of it verified creator fees` : "SOL the vault has received: not added up yet"],
          ["Spent on blocks", a ? fmtSol(a.solSpentLamports.total) : "—", a ? `${fmtSol(a.solSpentLamports.networkFees, 6)} of it network fees` : "purchases and network fees: not added up yet"],
        ];
  const figures: Array<[string, string, string?]> = [
    ...money,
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
        {c.purchaseStatus ? <PurchaseStatusPanel c={c} /> : <NextPurchase c={c} />}
        {(pair || others.length > 0 || exchangedSol) && (
          <div className="mt-3 rounded-lg border border-line bg-ink px-4 py-3 text-sm" aria-label="Pair tokens">
            {pair && own && (
              <p>
                <span className="font-bold">Paired with {pair.symbol}.</span> This coin trades against {pair.symbol} on Pump.fun, so its creator fees arrive in {pair.symbol} and the vault buys the coin with {pair.symbol}.
                {BigInt(own.exchangedForSol) > 0n ? ` ${fmtPair(own.exchangedForSol, pair)} has been exchanged for SOL to pay network fees.` : ""} <span className="mt-0.5 block text-xs break-all text-muted">Token address: {pair.mint}</span>
              </p>
            )}
            {others.length > 0 && (
              <>
                <p className="font-bold">From coins paired with other tokens</p>
                <ul className="mt-1 grid gap-1">
                  {others.map((t) => (
                    <li key={t.mint} className="tabular">
                      {fmtPair(t.received, t)} received, {fmtPair(t.exchangedForSol, t)} exchanged for SOL, {fmtPair(t.held, t)} waiting
                    </li>
                  ))}
                </ul>
              </>
            )}
            {exchangedSol && (
              <p className="mt-1 text-muted">
                {fmtSol(exchangedSol.lamports, 6)} came from {fmtCount(exchangedSol.exchanges)} {exchangedSol.exchanges === 1 ? "exchange" : "exchanges"} of pair tokens. It is in the stockpile and is not counted as creator fees.
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** Every purchase the vault made and what happened to it. */
export function Blocks({ mint, decimals, pair = null }: { mint: string; decimals: number; pair?: PairInfo | null }) {
  const query = useInfiniteQuery({
    queryKey: ["token", mint, "rounds"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<Page<Round>>(`/v1/tokens/${mint}/rounds?limit=10${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (last) => last.nextCursor,
  });
  const rounds = query.data?.pages.flatMap((p) => p.items) ?? [];
  if (query.isLoading) return <Skeleton className="h-40" />;
  if (query.error) return <ErrorState detail={query.error.message} onRetry={() => void query.refetch()} />;
  if (rounds.length === 0) return <EmptyState title="No blocks yet">{pair ? `The first block is built once ${pair.symbol} from the coin's creator fees reaches the vault. Until then nothing is bought.` : "The first block is built once the vault holds at least the campaign's minimum. Until then the SOL stays in the vault and carries over."}</EmptyState>;
  // A coin's pair never changes, so every row of one coin is in the same asset.
  const asset = pair?.symbol ?? "SOL";
  return (
    <div className="grid gap-3">
      <Table>
        <thead>
          <tr>
            <Th>Block</Th>
            <Th>Date</Th>
            <Th className="text-right">{asset} spent</Th>
            <Th className="text-right">Tokens bought</Th>
            <Th className="text-right">Price paid, {asset} per 1M</Th>
            <Th>Against the line</Th>
            <Th className="text-right">Burned</Th>
            <Th className="text-right">Left locked</Th>
            <Th>Transactions</Th>
          </tr>
        </thead>
        <tbody>
          {rounds.map((r) => {
            const burn = r.burn ?? null;
            // Per-million prices, as plain numbers in the row's own asset.
            const inPair = r.pair ?? null;
            const perMillion = (units: string | null) => (units === null ? null : inPair ? (inPair.decimals === null ? `${BigInt(units).toLocaleString("en-US")} base units` : fmtToken(units, inPair.decimals, inPair.decimals)) : fmtSol(units, 9).replace(" SOL", ""));
            const price = perMillion(inPair ? pairPricePerMillion(burn?.pairPrice, decimals) : pricePerMillion(burn?.price, decimals));
            const lineOf = inPair ? burn?.pairLine : burn?.line;
            const line = perMillion(inPair ? pairPricePerMillion(burn?.pairLine, decimals) : pricePerMillion(burn?.line, decimals));
            return (
              <tr key={r.id}>
                <Td className="tabular">
                  <Link href={`/coin/${mint}/block/${r.number}`} className="text-sky hover:underline" title="This block's receipt">
                    #{r.number}
                  </Link>
                </Td>
                <Td className="whitespace-nowrap text-muted">{fmtDate(r.completedAt ?? r.startedAt)}</Td>
                <Td className="tabular text-right whitespace-nowrap">{inPair ? (inPair.spent === null ? "—" : fmtPair(inPair.spent, inPair, 6)) : fmtSol(r.solSpentLamports)}</Td>
                <Td className="tabular text-right whitespace-nowrap">{fmtToken(r.tokensPurchased, decimals)}</Td>
                <Td className="tabular text-right whitespace-nowrap">{price ?? "—"}</Td>
                <Td>
                  {burn ? (
                    <>
                      <DecisionBadge burn={burn} />
                      <p className="mt-1 text-xs text-muted">{lineOf ? `line ${line}, set by block #${lineOf.round}` : "first purchase: no line yet"}</p>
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
                    <Link href={`/coin/${mint}/block/${r.number}`} className="text-xs text-sky hover:underline">
                      receipt
                    </Link>
                  </div>
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <p className="text-xs text-muted">Price paid is what that purchase cost per one million tokens: {asset} spent divided by tokens received. A block seals when it is at or above the line and fractures when it is below. The decision is made on the exact amounts, not on the rounded figures shown.</p>
      {query.hasNextPage && (
        <Button variant="secondary" size="sm" className="justify-self-start" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          Load earlier blocks
        </Button>
      )}
    </div>
  );
}
