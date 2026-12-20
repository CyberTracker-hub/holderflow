"use client";

import { Address, EmptyState, ErrorState, Panel, Skeleton, StatusBadge, shortAddress } from "@holderflow/ui";
import { buttonStyles } from "@holderflow/ui/variants";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { CENTRAL_SHARE_BPS, MAIN_TOKEN_MINT, api, solscanAccount } from "@/lib/api";
import { IGLOO_STATE, fmtBps, fmtCount, fmtSol, fmtToken, timeAgo } from "@/lib/format";
import type { CampaignDetail, CampaignSummary, Page, Round, Stats } from "@/lib/types";
import { TokenMark } from "./campaigns";

/* ─────────────────────────── the igloo drawing ─────────────────────────── */

/**
 * One purchase the vault made. `frozen` is the part of it that has been burned, `locked` the
 * part still held by the vault. A block exists only for a round that really bought tokens.
 */
export interface Block {
  round: number;
  decision: "SEAL" | "FRACTURE";
  /** "frozen": burned in full. "half": half burned, half still locked. "locked": bought, burn not confirmed yet. */
  state: "frozen" | "half" | "locked";
}

/** Turns a coin's rounds (newest first, as the API returns them) into blocks, oldest first. */
export function blocksOf(rounds: Round[]): Block[] {
  const built = rounds.filter((r) => r.burn).sort((a, b) => a.number - b.number);
  return built.map((r, i) => {
    const burn = r.burn!;
    const burned = burn.burned !== "0";
    // A seal burns everything locked, so a fractured block is whole again once a later seal has landed.
    const sealedLater = built.slice(i + 1).some((later) => later.burn!.decision === "SEAL" && later.burn!.burned !== "0");
    const state: Block["state"] = sealedLater ? "frozen" : !burned ? "locked" : burn.decision === "SEAL" ? "frozen" : "half";
    return { round: r.number, decision: burn.decision, state };
  });
}

const GROUND = 200;
const CX = 200;
const RX = 170;
const RY = 160;
const COURSE = 30;
const GAP = 3;
const DOOR = 26;

/** The places a block can go: five courses of a dome and a cap, laid bottom-up, left to right. */
const SLOTS: Array<{ x: number; y: number; w: number; h: number }> = (() => {
  const slots: Array<{ x: number; y: number; w: number; h: number }> = [];
  const halfWidth = (height: number) => RX * Math.sqrt(1 - (height / RY) ** 2);
  for (let course = 0; course < 5; course++) {
    const w = halfWidth(course * COURSE + COURSE / 2);
    const y = GROUND - (course + 1) * COURSE;
    const spans: Array<[number, number]> = course === 0 ? [[CX - w, CX - DOOR], [CX + DOOR, CX + w]] : [[CX - w, CX + w]];
    for (const [from, to] of spans) {
      const count = Math.max(1, Math.round((to - from) / 52));
      const width = (to - from) / count;
      for (let i = 0; i < count; i++) slots.push({ x: from + i * width + GAP / 2, y: y + GAP / 2, w: width - GAP, h: COURSE - GAP });
    }
  }
  const cap = halfWidth(5 * COURSE);
  slots.push({ x: CX - cap + GAP / 2, y: GROUND - 5 * COURSE - 12 + GAP / 2, w: cap * 2 - GAP, h: 12 - GAP });
  return slots;
})();

export const IGLOO_SLOTS = SLOTS.length;

/**
 * An igloo drawn from a coin's own purchases: one block per purchase, in the order they were
 * made. Solid ice is burned; a cracked block is half burned and half still locked; an outlined
 * block is bought and waiting to be burned. Empty places are drawn as dashed outlines, so an
 * igloo with no blocks looks unbuilt rather than finished.
 */
export function IglooFigure({ blocks, className, label }: { blocks: Block[]; className?: string; label?: string }) {
  const shown = blocks.slice(-SLOTS.length);
  const frozen = shown.filter((b) => b.state === "frozen").length;
  const half = shown.filter((b) => b.state === "half").length;
  const description =
    label ??
    (shown.length === 0
      ? "An igloo with no blocks yet: nothing has been bought."
      : `An igloo of ${shown.length} block${shown.length === 1 ? "" : "s"}: ${frozen} burned in full, ${half} half burned and half locked, ${shown.length - frozen - half} waiting to be burned.`);
  return (
    <svg viewBox="0 0 400 224" role="img" aria-label={description} className={className}>
      <defs>
        <clipPath id="igloo-dome">
          <path d={`M${CX - RX} ${GROUND}A${RX} ${RY} 0 0 1 ${CX + RX} ${GROUND}Z`} />
        </clipPath>
      </defs>
      <g clipPath="url(#igloo-dome)">
        {SLOTS.map((slot, i) => {
          const block = shown[i];
          if (!block) return <rect key={i} x={slot.x} y={slot.y} width={slot.w} height={slot.h} rx="3" fill="none" stroke="var(--color-line)" strokeWidth="1" strokeDasharray="3 4" />;
          const mid = slot.x + slot.w / 2;
          return (
            <g key={i}>
              <title>{`Block ${block.round}: ${block.state === "frozen" ? "burned" : block.state === "half" ? "fractured — half burned, half locked" : "locked, waiting to be burned"}`}</title>
              <rect x={slot.x} y={slot.y} width={slot.w} height={slot.h} rx="3" fill={block.state === "locked" ? "var(--color-surface)" : "var(--color-flow)"} fillOpacity={block.state === "locked" ? 1 : 0.92} stroke="var(--color-flow)" strokeWidth="1" />
              {block.state === "half" && (
                <>
                  <rect x={mid} y={slot.y} width={slot.w / 2} height={slot.h} fill="var(--color-fracture-dim)" stroke="var(--color-fracture)" strokeWidth="1" />
                  <path d={`M${mid} ${slot.y}l-4 ${slot.h * 0.3}l6 ${slot.h * 0.25}l-5 ${slot.h * 0.2}l3 ${slot.h * 0.25}`} fill="none" stroke="var(--color-fracture)" strokeWidth="1.6" strokeLinejoin="round" />
                </>
              )}
              {block.decision === "FRACTURE" && block.state === "frozen" && <path d={`M${mid} ${slot.y}l-4 ${slot.h * 0.3}l6 ${slot.h * 0.25}l-5 ${slot.h * 0.2}l3 ${slot.h * 0.25}`} fill="none" stroke="var(--color-ink)" strokeOpacity="0.35" strokeWidth="1.2" strokeLinejoin="round" />}
            </g>
          );
        })}
      </g>
      <path d={`M${CX - RX} ${GROUND}A${RX} ${RY} 0 0 1 ${CX + RX} ${GROUND}`} fill="none" stroke="var(--color-line)" strokeWidth="1.5" />
      <path d={`M${CX - DOOR + 2} ${GROUND}v-14a${DOOR - 2} ${DOOR - 2} 0 0 1 ${2 * DOOR - 4} 0v14Z`} fill="var(--color-ink)" stroke="var(--color-line)" strokeWidth="1.5" />
      <path d={`M8 ${GROUND}H392`} stroke="var(--color-text)" strokeOpacity="0.5" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function IglooLegend() {
  const items: Array<[string, string, string]> = [
    ["bg-flow border-flow", "Frozen", "bought and burned"],
    ["bg-fracture-dim border-fracture", "Locked half", "held by the vault after a fracture, burned at the next seal"],
    ["bg-transparent border-line border-dashed", "Not built", "no purchase yet"],
  ];
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted">
      {items.map(([swatch, name, meaning]) => (
        <li key={name} className="flex items-center gap-2">
          <span className={`size-3 rounded-[3px] border ${swatch}`} aria-hidden />
          <span>
            <span className="text-text">{name}</span>: {meaning}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Loads a coin's recent purchases and draws its igloo. */
export function LiveIgloo({ mint, className }: { mint: string; className?: string }) {
  const { data, isLoading } = useQuery({ queryKey: ["token", mint, "igloo"], queryFn: () => api<Page<Round>>(`/v1/tokens/${mint}/rounds?limit=100`), refetchInterval: 60_000 });
  if (isLoading) return <Skeleton className={className ?? "aspect-[400/224]"} />;
  return <IglooFigure blocks={blocksOf(data?.items ?? [])} className={className} />;
}

/* ─────────────────────────── the mechanism, in words ─────────────────────────── */

const CYCLE: Array<[string, string]> = [
  ["Gather", "Every trade of the coin on Pump.fun pays a creator fee in SOL. The creator has locked those fees to the coin's vault, so that is where they land."],
  ["Stockpile", "The SOL waits in the vault until there is enough for a purchase worth making after network fees."],
  ["Build", "The vault buys the coin on the open market, inside slippage and price-impact limits. The tokens it gets are one block."],
  ["Fracture or seal", "The price the vault just paid is compared with the price it paid last time. At or above it: seal. Below it: fracture."],
  ["Freeze", "A seal burns everything the vault holds. A fracture burns half of the new block and keeps the other half locked until the next seal."],
  ["Repeat", "The next fees start the next block. Nothing the vault buys is ever sold or handed out."],
];

export function Cycle() {
  return (
    <ol className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
      {CYCLE.map(([title, text], i) => (
        <li key={title} className="bg-ink p-5">
          <p className="tabular text-sm text-flow">{i + 1}</p>
          <h3 className="mt-2 text-lg">{title}</h3>
          <p className="mt-1.5 text-sm text-muted">{text}</p>
        </li>
      ))}
    </ol>
  );
}

/** Seal and fracture side by side, each drawn as the block it produces. */
export function SealOrFracture() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="rounded-lg border border-line p-5">
        <div className="flex items-center gap-3">
          <span className="h-7 w-12 rounded-[4px] border border-flow bg-flow" aria-hidden />
          <h3 className="text-lg">Seal</h3>
        </div>
        <p className="mt-3 text-sm text-muted">The vault paid the same or more per token than at its previous purchase, or this is its first purchase.</p>
        <p className="mt-2 text-sm">Everything the vault holds is burned in one transaction: the new block and any half left locked by earlier fractures.</p>
      </div>
      <div className="rounded-lg border border-line p-5">
        <div className="flex items-center gap-3">
          <span className="flex h-7 w-12 overflow-hidden rounded-[4px] border border-fracture" aria-hidden>
            <span className="w-1/2 bg-flow" />
            <span className="w-1/2 bg-fracture-dim" />
          </span>
          <h3 className="text-lg">Fracture</h3>
        </div>
        <p className="mt-3 text-sm text-muted">The vault paid less per token than at its previous purchase: the price is under the line.</p>
        <p className="mt-2 text-sm">Half of the new block is burned now. The other half stays locked in the vault and is burned at the next seal.</p>
      </div>
    </div>
  );
}

/** Where a coin's creator fees go once its creator locks them with the button. */
export function FeeSplit() {
  const central = CENTRAL_SHARE_BPS;
  const own = 10_000 - central;
  if (central <= 0) {
    return <p className="rounded-lg border border-line p-5 text-sm text-muted">On this deployment every coin sends 100% of its creator fees to its own vault. There is no central vault.</p>;
  }
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_auto_1fr] md:items-stretch">
      <div className="rounded-lg border border-line p-5">
        <p className="text-sm text-muted">A coin launched here</p>
        <div className="mt-3 flex h-3 overflow-hidden rounded-full" aria-hidden>
          <span className="bg-flow" style={{ width: `${own / 100}%` }} />
          <span className="bg-sky" style={{ width: `${central / 100}%` }} />
        </div>
        <dl className="mt-4 grid gap-3 text-sm">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="flex items-center gap-2">
              <span className="size-2.5 rounded-full bg-flow" aria-hidden /> Its own igloo
            </dt>
            <dd className="tabular text-lg">{fmtBps(own)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="flex items-center gap-2">
              <span className="size-2.5 rounded-full bg-sky" aria-hidden /> The central igloo
            </dt>
            <dd className="tabular text-lg">{fmtBps(central)}</dd>
          </div>
        </dl>
        <p className="mt-4 text-xs text-muted">Set by one transaction the creator signs. Pump.fun then locks the split, so it cannot be changed afterwards, by the creator or by this site.</p>
      </div>
      <div className="hidden items-center text-muted md:flex" aria-hidden>
        <svg width="40" height="12" viewBox="0 0 40 12" fill="none">
          <path d="M0 6h36m-5-5 5 5-5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      <div className="rounded-lg border border-line p-5">
        <p className="text-sm text-muted">The main token</p>
        <div className="mt-3 h-3 rounded-full bg-sky" aria-hidden />
        <dl className="mt-4 grid gap-3 text-sm">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="flex items-center gap-2">
              <span className="size-2.5 rounded-full bg-sky" aria-hidden /> The central igloo
            </dt>
            <dd className="tabular text-lg">100%</dd>
          </div>
        </dl>
        <p className="mt-4 text-xs text-muted">
          The central igloo is the main token's own vault. It gets all of the main token's creator fees and {fmtBps(central)} from every coin that locks here, and it does the same thing with them as every other vault: buy the main token, lock it, burn it.
        </p>
      </div>
    </div>
  );
}

/* ─────────────────────────── live panels ─────────────────────────── */

/** The main token's vault, with its real figures. Says plainly when it does not exist yet. */
export function CentralIgloo() {
  const mint = MAIN_TOKEN_MINT;
  const { data: c, isLoading, error } = useQuery({ queryKey: ["token", mint], queryFn: () => api<CampaignDetail>(`/v1/tokens/${mint}`), enabled: Boolean(mint), refetchInterval: 30_000, retry: false });
  if (!mint) {
    return (
      <Panel className="grid gap-6 p-6 md:grid-cols-[1fr_1.1fr] md:items-center">
        <IglooFigure blocks={[]} className="w-full" label="The central igloo, not built yet." />
        <div>
          <h3 className="text-xl">The central igloo has not been built yet</h3>
          <p className="mt-2 text-sm text-muted">It is the vault of the main token, and the main token has not been set on this site. Until it has, no coin can lock its fees here: a lock is permanent, so the place the {fmtBps(CENTRAL_SHARE_BPS)} goes has to exist first.</p>
        </div>
      </Panel>
    );
  }
  if (isLoading) return <Skeleton className="h-64" />;
  if (error || !c) {
    return (
      <Panel className="p-6">
        <h3 className="text-xl">The main token is not registered here yet</h3>
        <p className="mt-2 text-sm text-muted">
          The main token is set to <span className="tabular break-all">{mint}</span>, but it has no vault on this site yet. The central igloo appears here when it does.
        </p>
      </Panel>
    );
  }
  const routing = c.feeRouting;
  const ownsFees = routing?.status === "ACTIVE" && routing.vaultShareBps === 10_000 && routing.locked;
  return (
    <Panel className="grid gap-6 p-6 md:grid-cols-[1fr_1.1fr] md:items-center">
      <div>
        <LiveIgloo mint={mint} className="w-full" />
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-3">
          <TokenMark symbol={c.symbol} logoUri={c.logoUri} size={40} />
          <h3 className="text-2xl">{c.name ?? "Main token"}</h3>
          {c.symbol && <span className="tabular text-muted">${c.symbol}</span>}
        </div>
        {c.vault && <Address value={c.vault.address} href={c.vault.solscan} chars={6} className="mt-2 text-muted" />}
        <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 text-sm">
          <Fact label="Stockpile" value={fmtSol(c.vault?.confirmedBalanceLamports)} sub={`observed ${timeAgo(c.vault?.balanceObservedAt)}`} />
          <Fact label="Blocks built" value={fmtCount(c.roundCount)} />
          <Fact label="Burned" value={`${fmtToken(c.tokensBurned ?? "0", c.decimals)}${c.symbol ? ` ${c.symbol}` : ""}`} />
          <Fact label="Locked now" value={`${fmtToken(c.vault?.bookTokenBalance ?? "0", c.decimals)}${c.symbol ? ` ${c.symbol}` : ""}`} />
        </dl>
        <p className="mt-4 text-sm text-muted">
          {ownsFees ? "All of this token's creator fees are locked to this vault on Pump.fun." : "This token's own creator fees are not locked to this vault yet."} Coins that lock here send it {fmtBps(CENTRAL_SHARE_BPS)} of theirs.
        </p>
        <Link href={`/coin/${mint}`} className={buttonStyles({ variant: "secondary", size: "sm", className: "mt-4" })}>
          Open the central igloo
        </Link>
      </div>
    </Panel>
  );
}

function Fact({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="tabular mt-0.5 text-lg">{value}</dd>
      {sub && <dd className="text-xs text-muted">{sub}</dd>}
    </div>
  );
}

/** One coin in the village. */
export function IglooCard({ c }: { c: CampaignSummary }) {
  return (
    <Panel className="flex min-w-0 flex-col transition-colors hover:border-muted/50">
      <Link href={`/coin/${c.mint}`} className="flex items-center gap-3 p-4 pb-3">
        <TokenMark symbol={c.symbol} logoUri={c.logoUri} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{c.name ?? "Unnamed token"}</span>
          <span className="tabular block text-sm text-muted">{c.symbol ? `$${c.symbol}` : shortAddress(c.mint)}</span>
        </span>
        {c.isMain ? <span className="shrink-0 rounded-full border border-sky px-2 py-0.5 text-xs text-sky">Central</span> : <StatusBadge status={c.state} label={IGLOO_STATE[c.state]} className="shrink-0 whitespace-nowrap" />}
      </Link>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-line-soft px-4 py-3 text-sm">
        {[
          ["Snow gathered", fmtSol(c.solReceivedLamports, 3)],
          ["Spent on blocks", fmtSol(c.solSpentLamports, 3)],
          ["Blocks built", fmtCount(c.roundCount)],
          ["Last block", timeAgo(c.lastRoundAt)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="tabular mt-0.5">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-auto border-t border-line-soft px-4 py-2.5">
        <Address value={c.mint} href={solscanAccount(c.mint)} chars={6} className="text-muted" />
      </div>
    </Panel>
  );
}

export function Village({ limit = 6 }: { limit?: number }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["tokens", "village", limit], queryFn: () => api<Page<CampaignSummary>>(`/v1/tokens?limit=${limit}&sort=spend`) });
  if (isLoading) return <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-52" />)}</div>;
  if (error) return <ErrorState detail={error.message} onRetry={() => void refetch()} />;
  if (!data?.items.length) {
    return (
      <EmptyState
        title="The village is empty"
        action={
          <Link href="/launch" className="text-sm text-sky hover:underline">
            Launch the first coin
          </Link>
        }
      >
        An igloo appears here when a creator registers a coin. Nothing is shown before that.
      </EmptyState>
    );
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {data.items.map((c) => (
        <IglooCard key={c.campaignId} c={c} />
      ))}
    </div>
  );
}

export function VillageStats() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/v1/stats"), refetchInterval: 30_000 });
  if (error) return <ErrorState title="The figures are unavailable" detail={error.message} onRetry={() => void refetch()} />;
  const figures: Array<[string, string, string]> = [
    ["Igloos", fmtCount(data?.registeredTokens), "coins registered"],
    ["Snow gathered", fmtSol(data?.totalSolReceivedLamports, 3), "SOL received by vaults"],
    ["Spent on blocks", fmtSol(data?.totalSolSpentLamports, 3), "purchases and network fees"],
    ["Blocks built", fmtCount(data?.completedRounds), "completed purchases"],
    ["Burns", fmtCount(data?.confirmedBurns ?? 0), "confirmed burn transactions"],
  ];
  return (
    <div>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-5">
        {figures.map(([label, value, sub]) => (
          <div key={label} className="bg-ink px-5 py-4 max-md:last:col-span-2">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="tabular mt-1 text-xl">{isLoading ? <Skeleton className="h-6 w-20" /> : value}</dd>
            <dd className="text-xs text-muted">{sub}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-muted">Read from recorded on-chain transactions{data ? `, updated ${timeAgo(data.asOf)}` : ""}. Burned amounts are shown per coin; amounts of different tokens are never added together.</p>
    </div>
  );
}
