"use client";

import { HolidayLights } from "./holiday";
import { PurchaseStatusPanel } from "./purchase-status";
import { StarButton } from "./watch";
import { CX, DOME, DOOR, GROUND, RX, RY, SLOTS } from "@/lib/igloo-geometry";
import { Address, EmptyState, ErrorState, Skeleton } from "@holderflow/ui-igloo";
import { buttonStyles } from "@holderflow/ui-igloo/variants";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CENTRAL_SHARE_BPS, MAIN_TOKEN_MINT, api } from "@/lib/api";
import { fmtBps, fmtCount, fmtSol, iglooState, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { burnFigures } from "@/lib/supply";
import type { CampaignDetail, CampaignSummary, Page, Round, Stats } from "@/lib/types";

/* ─────────────────────────── the igloo drawing ─────────────────────────── */

/**
 * One purchase the vault made. A block exists only for a round that really bought tokens.
 * "frozen": burned in full. "half": half burned, half still locked. "locked": bought, burn not confirmed yet.
 */
export interface Block {
  round: number;
  decision: "SEAL" | "FRACTURE";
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

/**
 * The igloo. With `blocks` it is drawn from a coin's own purchases, one block per purchase in
 * the order they were made: a white block is burned, a block with a warm half is half burned
 * and half still locked, a tinted block is bought and waiting. Places with no purchase are left
 * as bare dome behind a dashed outline, so an igloo with no blocks looks unbuilt.
 * With `count` it shows that many plain blocks (how many purchases, nothing about their state).
 * With `art` it is the finished mascot, an illustration that stands for no data at all.
 */
export function IglooFigure({ blocks, count, art = false, face = false, className, label, fresh }: { blocks?: Block[]; count?: number; art?: boolean; face?: boolean; className?: string; label?: string; /** Round numbers of blocks that have just been built: they are animated in once. */ fresh?: ReadonlySet<number> }) {
  const shown: Block[] = art
    ? SLOTS.map((_, i) => ({ round: i + 1, decision: "SEAL", state: "frozen" }))
    : blocks
      ? blocks.slice(-SLOTS.length)
      : Array.from({ length: Math.min(count ?? 0, SLOTS.length) }, (_, i) => ({ round: i + 1, decision: "SEAL" as const, state: "frozen" as const }));
  const frozen = shown.filter((b) => b.state === "frozen").length;
  const half = shown.filter((b) => b.state === "half").length;
  const description =
    label ??
    (art
      ? "An igloo."
      : !blocks
        ? `An igloo with ${shown.length} block${shown.length === 1 ? "" : "s"}.`
        : shown.length === 0
          ? "An igloo with no blocks yet: nothing has been bought."
          : `An igloo of ${shown.length} block${shown.length === 1 ? "" : "s"}: ${frozen} burned in full, ${half} half burned and half locked, ${shown.length - frozen - half} waiting to be burned.`);
  const complete = shown.length >= SLOTS.length;
  const id = art ? "igloo-dome-art" : blocks ? "igloo-dome" : "igloo-dome-count";
  return (
    <svg viewBox="0 0 400 240" role="img" aria-label={description} className={className}>
      <defs>
        <clipPath id={id}>
          <path d={DOME} />
        </clipPath>
      </defs>
      <ellipse cx={CX} cy={GROUND + 4} rx="198" ry="20" fill="var(--color-flow-dim)" />
      <path d={DOME} fill="var(--color-dome)" />
      <g clipPath={`url(#${id})`}>
        {SLOTS.map((slot, i) => {
          const block = shown[i];
          if (!block) return null;
          const mid = slot.x + slot.w / 2;
          const crack = `M${mid} ${slot.y}l-5 ${slot.h * 0.3}l7 ${slot.h * 0.25}l-6 ${slot.h * 0.2}l4 ${slot.h * 0.25}`;
          return (
            <g key={i} className={fresh?.has(block.round) ? `igloo-block-new${block.decision === "SEAL" ? " igloo-block-seal" : ""}` : undefined}>
              {blocks && <title>{`Block ${block.round}: ${block.state === "frozen" ? "burned" : block.state === "half" ? "fractured — half burned, half locked" : "locked, waiting to be burned"}`}</title>}
              <rect x={slot.x} y={slot.y} width={slot.w} height={slot.h} rx="9" fill={block.state === "locked" ? "var(--color-flow-dim)" : "#fff"} stroke="var(--color-ice-edge)" strokeWidth="3" />
              {block.state === "half" && (
                <>
                  <path d={`M${mid} ${slot.y + 1.5}H${slot.x + slot.w - 9}a7.5 7.5 0 0 1 7.5 7.5V${slot.y + slot.h - 9}a7.5 7.5 0 0 1 -7.5 7.5H${mid}Z`} fill="var(--color-fracture-dim)" />
                  <path d={crack} fill="none" stroke="var(--color-fracture)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
                </>
              )}
              {blocks && block.decision === "FRACTURE" && block.state === "frozen" && <path d={crack} fill="none" stroke="var(--color-ice-edge)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />}
            </g>
          );
        })}
      </g>
      <path d={`M${CX - RX} ${GROUND}A${RX} ${RY} 0 0 1 ${CX + RX} ${GROUND}`} fill="none" stroke="var(--color-ice-edge)" strokeWidth="3" strokeLinecap="round" strokeDasharray={complete ? undefined : "12 9"} />
      <path d={`M${CX - DOOR} ${GROUND + 2}V${GROUND - 38}a${DOOR} ${DOOR} 0 0 1 ${2 * DOOR} 0V${GROUND + 2}Z`} fill="var(--color-flow-dim)" stroke="var(--color-ice-edge)" strokeWidth="3" strokeLinejoin="round" />
      <path d={`M${CX - 27} ${GROUND + 2}V${GROUND - 38}a27 27 0 0 1 54 0V${GROUND + 2}Z`} fill="var(--color-door)" />
      {face && <path d={`M${CX - 16} ${GROUND - 26}a5.5 5.5 0 0 1 11 0M${CX + 5} ${GROUND - 26}a5.5 5.5 0 0 1 11 0`} fill="none" stroke="var(--color-dome)" strokeWidth="3" strokeLinecap="round" />}
      <HolidayLights />
    </svg>
  );
}

export function IglooLegend() {
  const items: Array<[string, string, string]> = [
    ["bg-white border-[var(--color-ice-edge)]", "Frozen", "bought and burned"],
    ["bg-fracture-dim border-fracture", "Locked half", "kept by the vault after a fracture, burned at the next seal"],
    ["bg-[var(--color-dome)] border-[var(--color-ice-edge)] border-dashed", "Not built", "no purchase yet"],
  ];
  return (
    <ul className="flex flex-wrap justify-center gap-x-5 gap-y-1.5 text-xs text-muted">
      {items.map(([swatch, name, meaning]) => (
        <li key={name} className="flex items-center gap-2">
          <span className={`size-3.5 rounded-[4px] border-2 ${swatch}`} aria-hidden />
          <span>
            <span className="font-semibold text-text">{name}</span>: {meaning}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Loads a coin's recent purchases and draws its igloo. */
export function LiveIgloo({ mint, className }: { mint: string; className?: string }) {
  const { data, isLoading } = useQuery({ queryKey: ["token", mint, "igloo"], queryFn: () => api<Page<Round>>(`/v1/tokens/${mint}/rounds?limit=100`), refetchInterval: 60_000 });
  const blocks = blocksOf(data?.items ?? []);
  const newest = blocks.length ? blocks[blocks.length - 1]!.round : 0;
  const seen = useRef<number | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<number>>(() => new Set());
  // A block that arrives while the page is open is animated in. Blocks already there when the page loaded are not.
  useEffect(() => {
    if (isLoading) return;
    const before = seen.current;
    seen.current = newest;
    if (before === null || newest <= before) return;
    setFresh(new Set(blocks.filter((b) => b.round > before).map((b) => b.round)));
    const timer = setTimeout(() => setFresh(new Set()), 4_000);
    return () => clearTimeout(timer);
    // Keyed on the newest block alone: `blocks` is derived from the same data.
  }, [newest, isLoading]);
  if (isLoading) return <Skeleton className={className ?? "aspect-[400/240]"} />;
  return <IglooFigure blocks={blocks} className={className} fresh={fresh} />;
}

/* ─────────────────────────── decoration ─────────────────────────── */

/** Snow hills behind a heading. Decoration only. */
export function Hills({ className, flip = false }: { className?: string; flip?: boolean }) {
  return (
    <svg viewBox="0 0 260 70" className={className} style={flip ? { transform: "scaleX(-1)" } : undefined} aria-hidden>
      <path d="M0 70C40 60 62 8 104 8c30 0 38 30 62 32 20 2 26-10 44-8 22 2 36 26 50 38Z" fill="var(--color-flow-dim)" />
    </svg>
  );
}

export function Eyebrow({ children, dot = false }: { children: React.ReactNode; dot?: boolean }) {
  return (
    <p className="inline-flex items-center gap-2.5 rounded-full bg-flow-dim px-4 py-1.5 text-center text-xs font-bold tracking-[0.08em] uppercase sm:px-5 sm:text-sm sm:tracking-[0.2em]">
      {dot && <span className="size-2 rounded-full bg-flow" aria-hidden />}
      {children}
    </p>
  );
}

/** The three short strokes that sit beside a drawing. Decoration only. */
export function Sparkle({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden>
      <path d="M8 6l4 10M22 4l-3 11M36 14l-11 5" stroke="var(--color-ice-edge)" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

/* ─────────────────────────── the mechanism ─────────────────────────── */

function CoinsIcon() {
  return (
    <svg viewBox="0 0 120 96" className="h-24" aria-hidden>
      <g stroke="var(--color-door)" strokeWidth="3" fill="var(--color-flow-dim)">
        <path d="M10 62v10c0 8 15 14 34 14s34-6 34-14V62" />
        <ellipse cx="44" cy="62" rx="34" ry="14" fill="var(--color-dome)" />
        <path d="M42 34v12c0 8 15 14 34 14s34-6 34-14V34" />
        <ellipse cx="76" cy="34" rx="34" ry="14" fill="var(--color-dome)" />
      </g>
      <path d="M62 30h24M66 36h22" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

function CubesIcon() {
  const cube = (x: number, y: number) => (
    <g transform={`translate(${x} ${y})`} stroke="var(--color-ice-edge)" strokeWidth="3" strokeLinejoin="round">
      <path d="M0 12 24 0l24 12v26L24 50 0 38Z" fill="var(--color-dome)" />
      <path d="M0 12 24 0l24 12-24 12Z" fill="#fff" />
      <path d="M24 24v26" fill="none" />
    </g>
  );
  return (
    <svg viewBox="0 0 120 96" className="h-24" aria-hidden>
      {cube(36, 2)}
      {cube(8, 42)}
      {cube(64, 42)}
    </svg>
  );
}

const STEPS: Array<{ title: string; text: string; icon: React.ReactNode }> = [
  { title: "Gather", text: "Collect creator fees from trading activity.", icon: <CoinsIcon /> },
  { title: "Stockpile", text: "Accumulate fees in the vault.", icon: <CubesIcon /> },
  { title: "Build", text: "Use accumulated fees to buy and lock tokens, adding ice blocks to the Igloo.", icon: <IglooFigure count={8} className="h-24" label="An igloo being built." /> },
  { title: "Freeze", text: "Permanently burn tokens, reducing the supply.", icon: <IglooFigure art className="h-24" /> },
];

/** Gather → Stockpile → Build → Freeze, as four cards joined by arrows. */
export function BlueprintSteps() {
  return (
    <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 lg:gap-9">
      {STEPS.map((step, i) => (
        <li key={step.title} className="relative rounded-[28px] bg-ink-2 px-6 py-9 text-center">
          <div className="flex justify-center">{step.icon}</div>
          <h3 className="mt-4 text-3xl">{step.title}</h3>
          <p className="mx-auto mt-2 max-w-[24ch] text-muted">{step.text}</p>
          {i < STEPS.length - 1 && (
            <svg viewBox="0 0 24 24" className="absolute top-1/2 -right-[30px] hidden size-6 -translate-y-1/2 lg:block" aria-hidden>
              <path d="M3 12h17m-6-6 6 6-6 6" fill="none" stroke="var(--color-text)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </li>
      ))}
    </ol>
  );
}

/** Seal and fracture side by side, each drawn as the block it produces. */
export function SealOrFracture() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="rounded-[28px] bg-ink-2 p-7">
        <div className="flex items-center gap-3">
          <span className="h-8 w-14 rounded-[9px] border-[3px] border-[var(--color-ice-edge)] bg-white" aria-hidden />
          <h3 className="text-2xl">Seal</h3>
        </div>
        <p className="mt-3 text-muted">The vault paid the same or more per token than at its previous purchase, or this is its first purchase.</p>
        <p className="mt-2 font-medium">Everything the vault holds is burned in one transaction: the new block and any half left locked by earlier fractures.</p>
      </div>
      <div className="rounded-[28px] bg-ink-2 p-7">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-14 overflow-hidden rounded-[9px] border-[3px] border-[var(--color-ice-edge)]" aria-hidden>
            <span className="w-1/2 bg-white" />
            <span className="w-1/2 bg-fracture-dim" />
          </span>
          <h3 className="text-2xl">Fracture</h3>
        </div>
        <p className="mt-3 text-muted">The vault paid less per token than at its previous purchase: the price is under the line.</p>
        <p className="mt-2 font-medium">Half of the new block is burned now. The other half stays locked in the vault and is burned at the next seal.</p>
      </div>
    </div>
  );
}

/** The two tiles that say where a coin's creator fees go once its creator locks them. */
export function FeeSplit() {
  const central = CENTRAL_SHARE_BPS;
  const own = 10_000 - central;
  return (
    <div className="rounded-[28px] bg-sky-dim p-6">
      <h3 className="text-2xl">Creator Fee Split</h3>
      <div className={`mt-4 grid gap-4 ${central > 0 ? "sm:grid-cols-2" : ""}`}>
        <div className="rounded-[20px] bg-flow-dim px-6 py-5">
          <p className="display text-4xl">{fmtBps(own)}</p>
          <p className="mt-1">Builds your Igloo</p>
          <p className="text-sm text-muted">(buyback, lock and burn)</p>
        </div>
        {central > 0 && (
          <div className="rounded-[20px] border-2 border-white px-6 py-5">
            <p className="display text-4xl">{fmtBps(central)}</p>
            <p className="mt-1">Builds the central IGLOO</p>
            <p className="text-sm text-muted">(buyback, lock and burn)</p>
          </div>
        )}
      </div>
      <p className="mt-4 text-sm text-muted">You set this with one signature on your coin's page after launch. Pump.fun then locks the split for good.</p>
    </div>
  );
}

/* ─────────────────────────── live figures ─────────────────────────── */

/**
 * Burned supply as a share of the supply the coin had when it was registered, in basis points:
 * how far the supply has fallen on Solana (every burn), or the vault's own burns when the chain
 * could not be read. Null when the supply is unknown.
 */
export function frozenBps(c: Pick<CampaignSummary, "tokensBurned" | "supplyBurned" | "burnedByOthers" | "tokenSupply">): string | null {
  const supply = BigInt(c.tokenSupply ?? "0");
  if (supply === 0n) return null;
  return ((burnFigures(c).total * 10_000n) / supply).toString();
}

export function useCentral() {
  return useQuery({ queryKey: ["token", MAIN_TOKEN_MINT], queryFn: () => api<CampaignDetail>(`/v1/tokens/${MAIN_TOKEN_MINT}`), enabled: Boolean(MAIN_TOKEN_MINT), refetchInterval: 30_000, retry: false });
}

/** The four figures under the home page's igloo. Every one is read from the API; none is typed in here. */
export function HomeStats() {
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/v1/stats"), refetchInterval: 30_000 });
  const central = useCentral();
  const frozen = central.data ? frozenBps(central.data) : null;
  const symbol = central.data?.symbol ? `$${central.data.symbol}` : "Main token";
  const figures: Array<[string, string]> = [
    [fmtSol(stats.data?.creatorFeesLamports, 2), "Creator fees collected"],
    [fmtCount(stats.data?.blocksBuilt ?? 0), "Ice blocks built"],
    [fmtCount(stats.data?.registeredTokens), "Igloos in the village"],
    [frozen === null ? "—" : fmtBps(frozen), `${symbol} supply frozen`],
  ];
  if (stats.error) return <ErrorState title="The figures are unavailable" detail={stats.error.message} onRetry={() => void stats.refetch()} />;
  const day = stats.data?.last24h;
  const today: Array<[string, string]> = day
    ? [
        [fmtCount(day.blocksBuilt), day.blocksBuilt === 1 ? "block built" : "blocks built"],
        [fmtCount(day.confirmedBurns), day.confirmedBurns === 1 ? "burn" : "burns"],
        [fmtSol(day.buybackLamports, 2), "spent on buybacks"],
        [fmtSol(day.creatorFeesLamports, 2), "creator fees collected"],
      ]
    : [];
  return (
    <>
      <dl className="grid grid-cols-2 gap-y-8 md:grid-cols-4 md:divide-x-2 md:divide-line-soft">
        {figures.map(([value, label]) => (
          <div key={label} className="flex flex-col-reverse px-4 text-center">
            <dt className="mt-2 text-xs font-semibold tracking-[0.16em] text-muted uppercase">{label}</dt>
            <dd className="display tabular text-3xl md:text-4xl">{stats.isLoading ? <Skeleton className="mx-auto h-9 w-28" /> : value}</dd>
          </div>
        ))}
      </dl>
      {day && (
        <div className="mx-auto mt-8 flex max-w-4xl flex-wrap items-center justify-center gap-x-6 gap-y-2 rounded-[26px] border-2 border-line bg-surface px-6 py-4" aria-label="The last 24 hours">
          <span className="display rounded-full bg-flow-dim px-4 py-1 text-lg">Last 24 hours</span>
          <dl className="flex flex-wrap items-baseline justify-center gap-x-6 gap-y-1">
            {today.map(([value, label]) => (
              <div key={label} className="flex items-baseline gap-2">
                <dd className="display tabular text-2xl">{value}</dd>
                <dt className="text-sm text-muted">{label}</dt>
              </div>
            ))}
          </dl>
        </div>
      )}
    </>
  );
}

function CopyCa({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch {
      /* the address is on the page and can be selected by hand */
    }
  };
  return (
    <button type="button" onClick={() => void copy()} className="shrink-0 rounded-full bg-sky-dim px-4 py-1.5 text-sm font-semibold text-sky hover:bg-flow-dim" aria-live="polite">
      {copied ? "Copied" : "Copy CA"}
    </button>
  );
}

/** How much of the supply is gone, split into what this vault burned and what anyone else burned. From the supply on Solana. */
function SupplySplit({ c }: { c: CampaignDetail }) {
  const gone = burnFigures(c);
  const supply = BigInt(c.tokenSupply ?? "0");
  const share = (units: bigint) => (supply > 0n ? Number((units * 10_000n) / supply) / 100 : 0);
  const others = gone.byOthers ?? 0n;
  const unit = c.symbol ? ` ${c.symbol}` : "";
  return (
    <div className="rounded-[22px] border-2 border-line bg-surface px-6 py-5">
      <p className="font-semibold text-muted">Supply burned</p>
      <p className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="display tabular text-4xl">{compact(gone.total.toString(), c.decimals, null)}</span>
        <span className="display tabular text-3xl text-sky">{gone.ppm === null ? "—" : fmtBps((BigInt(gone.ppm) / 100n).toString())}</span>
      </p>
      <div className="mt-3 flex h-4 overflow-hidden rounded-full bg-line-soft" role="img" aria-label={`Of the supply: ${share(gone.byVault)}% burned by this vault, ${share(others)}% burned by other holders.`}>
        <div className="h-full bg-flow" style={{ width: `${share(gone.byVault)}%` }} />
        <div className="h-full bg-[var(--color-ice-edge)]" style={{ width: `${share(others)}%` }} />
      </div>
      <dl className="mt-3 grid gap-1.5 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="flex items-center gap-2">
            <span className="size-3 rounded-full bg-flow" aria-hidden /> Burned by this vault
          </dt>
          <dd className="tabular font-semibold">
            {compact(gone.byVault.toString(), c.decimals, null)}
            {unit}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="flex items-center gap-2">
            <span className="size-3 rounded-full bg-[var(--color-ice-edge)]" aria-hidden /> Burned by other holders
          </dt>
          <dd className="tabular font-semibold">{gone.byOthers === null ? "could not be read" : `${compact(others.toString(), c.decimals, null)}${unit}`}</dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-muted">{gone.fromChain ? "The bar is drawn against the whole registered supply. The total is how far the supply has fallen on Solana." : "The supply on Solana could not be read just now, so only this vault's own burns are shown."}</p>
    </div>
  );
}

/** The newest block of a coin, from the same rounds its igloo is drawn from. */
function LatestBlock({ mint, decimals, symbol }: { mint: string; decimals: number; symbol: string | null }) {
  const now = useNow(15_000);
  const { data } = useQuery({ queryKey: ["token", mint, "igloo"], queryFn: () => api<Page<Round>>(`/v1/tokens/${mint}/rounds?limit=100`), refetchInterval: 60_000 });
  const latest = data?.items.find((r) => r.burn) ?? null;
  if (!latest) return null;
  const burn = latest.burn!;
  return (
    <div className="rounded-lg border border-line bg-ink px-4 py-3">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-bold">Latest block</span>
        <Link href={`/coin/${mint}/block/${latest.number}`} className="tabular font-semibold text-sky hover:underline">
          #{latest.number}
        </Link>
        <span className={`rounded-full border px-2 py-0.5 text-xs ${burn.decision === "SEAL" ? "border-flow text-flow" : "border-fracture text-fracture"}`}>{burn.decision === "SEAL" ? "Seal" : "Fracture"}</span>
        <span className="text-sm text-muted">{timeAgo(latest.completedAt ?? latest.startedAt, now)}</span>
      </p>
      <p className="mt-1 text-sm text-muted">
        Bought {compact(latest.tokensPurchased, decimals, symbol)}, burned {burn.burned === "0" ? "nothing yet" : compact(burn.burned, decimals, symbol)}
        {burn.lockedAfter && burn.lockedAfter !== "0" ? `, ${compact(burn.lockedAfter, decimals, symbol)} left locked` : ""}.
      </p>
    </div>
  );
}

function Tile({ label, sub, value, strong = false }: { label: string; sub?: string; value: string; strong?: boolean }) {
  return (
    <div className={`rounded-[22px] px-6 py-5 ${strong ? "bg-flow-dim" : "border-2 border-line bg-surface"}`}>
      <dt className="font-semibold text-muted">
        {label}
        {sub && <span className="block text-sm font-medium">{sub}</span>}
      </dt>
      <dd className="display tabular mt-2 text-2xl whitespace-nowrap xl:text-[1.7rem]">{value}</dd>
    </div>
  );
}

/** Compact token amount: 8,240,000 → 8.24M. Integer maths, rounded down; the full figure is on the coin's page. */
function compact(units: string | null | undefined, decimals: number, symbol: string | null): string {
  if (units === null || units === undefined) return "—";
  const whole = BigInt(units) / 10n ** BigInt(decimals);
  const steps: Array<[bigint, string]> = [[1_000_000_000n, "B"], [1_000_000n, "M"], [1_000n, "K"]];
  const unit = symbol ? ` ${symbol}` : "";
  for (const [size, suffix] of steps) {
    if (whole >= size) {
      const hundredths = (whole * 100n) / size;
      return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}${suffix}${unit}`;
    }
  }
  return `${whole}${unit}`;
}

/** The Central Igloo page: the main token's vault with its real figures. Says plainly when it does not exist yet. */
export function CentralIgloo() {
  const { data: c, isLoading, error } = useCentral();
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/v1/stats"), refetchInterval: 30_000 });
  if (!MAIN_TOKEN_MINT || (!isLoading && (error || !c))) {
    return (
      <div className="mx-auto max-w-2xl text-center">
        <IglooFigure blocks={[]} className="mx-auto w-full max-w-xl" label="The central igloo, not built yet." />
        <h2 className="mt-6 text-3xl">Not built yet</h2>
        <p className="mt-3 text-muted">
          {MAIN_TOKEN_MINT
            ? "The main token is set, but it has no vault on this site yet. The Central Igloo appears here when it does."
            : `The Central Igloo is the main token's vault, and the main token has not been set on this site. Until it has, no coin can lock its fees here: a lock is permanent, so the place the ${fmtBps(CENTRAL_SHARE_BPS)} goes has to exist first.`}
        </p>
      </div>
    );
  }
  if (isLoading || !c) return <Skeleton className="mx-auto h-96 max-w-3xl" />;
  const locked = c.vault?.bookTokenBalance ?? "0";
  const burned = c.tokensBurned ?? "0";
  const bought = (BigInt(locked) + BigInt(burned)).toString();
  const frozen = frozenBps(c);
  const gone = burnFigures(c);
  const routing = c.feeRouting;
  const ownsFees = routing?.status === "ACTIVE" && routing.vaultShareBps === 10_000 && routing.locked;
  return (
    <>
      <div className="mx-auto mb-6 max-w-2xl text-center">
        <p className="display text-3xl">
          {c.name ?? "Unnamed token"} {c.symbol && <span className="text-muted">${c.symbol}</span>}
        </p>
        <div className="mt-3 inline-flex max-w-full items-center gap-3 rounded-full border-2 border-line bg-surface py-1.5 pr-1.5 pl-5">
          <span className="tabular min-w-0 truncate text-sm" title="Contract address (mint)">
            {c.mint}
          </span>
          <CopyCa value={c.mint} />
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1.15fr_1fr] lg:items-center">
        <figure className="min-w-0">
          <LiveIgloo mint={c.mint} className="w-full" />
          <figcaption className="mt-3">
            <IglooLegend />
          </figcaption>
        </figure>
        <div className="grid gap-3">
          <SupplySplit c={c} />
          <LatestBlock mint={c.mint} decimals={c.decimals} symbol={c.symbol} />
          <PurchaseStatusPanel c={c} compact />
        </div>
      </div>
      <dl className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-[1.7fr_1fr_1fr_1fr_1fr]">
        <Tile strong label="Central Vault Balance" value={fmtSol(c.vault?.confirmedBalanceLamports, 2)} />
        <Tile label="Ecosystem" sub="Contributions" value={`+${fmtSol(c.sharedPayouts?.lamports ?? "0", 2)}`} />
        <Tile label="Buybacks" value={compact(bought, c.decimals, c.symbol)} />
        <Tile label="Locked" sub="(Ice Blocks)" value={compact(locked, c.decimals, c.symbol)} />
        <Tile label="Burned" sub="(by this vault)" value={compact(burned, c.decimals, c.symbol)} />
      </dl>
      <dl className="mt-4 grid grid-cols-2 gap-y-6 rounded-[22px] border-2 border-line bg-surface px-6 py-5 md:grid-cols-4 md:divide-x-2 md:divide-line-soft">
        {[
          ["Total Igloos", fmtCount(stats.data?.registeredTokens)],
          ["Ice Blocks Built", fmtCount(c.blocksBuilt ?? 0)],
          ["% of Supply Frozen", frozen === null ? "—" : fmtBps(frozen)],
          ["Igloos contributing", fmtCount(c.sharedPayouts?.coins ?? 0)],
        ].map(([label, value]) => (
          <div key={label} className="px-4 text-center">
            <dt className="font-semibold text-muted">{label}</dt>
            <dd className="display tabular mt-1 text-2xl md:text-3xl">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mx-auto mt-6 grid max-w-[90ch] gap-2 text-center text-sm text-muted">
        <p>The vault is an ordinary Solana account whose key is held by the platform's signing service. What it holds is "locked" by rules in the platform's software and by its operator, not by an on-chain program.</p>
        <p>
          {ownsFees ? "All of this token's creator fees are locked to this vault on Pump.fun." : "This token's own creator fees are not locked to this vault yet."} Ecosystem contributions are SOL that arrived in fee payouts shared with other coins. Buybacks are everything the vault has bought: what it burned plus what it still holds.
        </p>
        <p>
          {gone.fromChain
            ? `Supply frozen is how far the supply has fallen on Solana since the token was registered: ${compact(gone.total.toString(), c.decimals, c.symbol)} is burned for good. This vault burned ${compact(gone.byVault.toString(), c.decimals, c.symbol)} of it${gone.byOthers !== null && gone.byOthers > 0n ? `, and ${compact(gone.byOthers.toString(), c.decimals, c.symbol)} was burned by other holders` : ""}.`
            : "Supply frozen counts this vault's own burns against the supply the token had when it was registered. The supply on Solana could not be read just now, so burns by anyone else are not included."}
        </p>
        {c.vault && (
          <p className="flex flex-wrap items-center justify-center gap-x-2">
            Vault: <Address value={c.vault.address} href={c.vault.solscan} chars={6} />
          </p>
        )}
        <Link href={`/coin/${c.mint}`} className={buttonStyles({ variant: "secondary", size: "sm", className: "mx-auto mt-2" })}>
          Every block and transaction
        </Link>
      </div>
    </>
  );
}

/** How close a vault's stockpile is to its next purchase, 0–100. Null when the minimum is unknown. */
function nextBlockPercent(c: CampaignSummary): number | null {
  // What the vault really has to hold: the round minimum plus its fee reserve. An older API sends the minimum only.
  const need = BigInt(c.requiredBalanceLamports ?? c.minRoundLamports ?? "0");
  if (need === 0n) return null;
  const have = BigInt(c.stockpileLamports ?? "0");
  return Number(have >= need ? 100n : (have * 100n) / need);
}

/** One coin in the village. The star sits beside the link, not inside it: a button inside a link cannot be reached properly with a keyboard. */
export function IglooCard({ c }: { c: CampaignSummary }) {
  const percent = nextBlockPercent(c);
  const blocks = c.blocksBuilt ?? 0;
  const name = c.symbol ? `$${c.symbol}` : (c.name ?? "Unnamed");
  return (
    <div className="relative min-w-0">
      <Link href={`/coin/${c.mint}`} className="flex h-full min-w-0 flex-col items-center rounded-[26px] border-2 border-line bg-surface px-6 py-6 text-center transition-colors hover:border-flow">
        <IglooFigure count={blocks} className="h-24" label={`${blocks} block${blocks === 1 ? "" : "s"} built.`} />
        <p className="display mt-3 max-w-full truncate text-2xl">{name}</p>
        <div className="mt-3 flex w-full items-center gap-3" title="SOL in the vault against what it has to hold before its next purchase">
          <div className="h-3 flex-1 overflow-hidden rounded-full bg-line-soft" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? 0} aria-label="Stockpile towards the next block">
            <div className="h-full rounded-full bg-[var(--color-ice-edge)]" style={{ width: `${percent ?? 0}%` }} />
          </div>
          <span className="tabular w-11 text-right font-semibold">{percent === null ? "—" : `${percent}%`}</span>
        </div>
        <p className="mt-1 text-xs text-muted">
          to the next block · {fmtCount(blocks)} built{c.lastRoundAt ? ` · last ${timeAgo(c.lastRoundAt)}` : ""}
        </p>
        <span className="mt-4 rounded-full bg-sky-dim px-4 py-1.5 font-semibold text-sky">{c.isMain ? "Central Igloo" : iglooState(c.state, blocks)}</span>
      </Link>
      <StarButton mint={c.mint} name={name} className="absolute top-2.5 right-2.5" />
    </div>
  );
}

export function Village({ limit = 8 }: { limit?: number }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["tokens", "village", limit], queryFn: () => api<Page<CampaignSummary>>(`/v1/tokens?limit=${limit}&sort=spend`) });
  if (isLoading) return <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-64 rounded-[26px]" />)}</div>;
  if (error) return <ErrorState detail={error.message} onRetry={() => void refetch()} />;
  if (!data?.items.length) {
    return (
      <EmptyState
        title="The village is empty"
        action={
          <Link href="/launch" className="text-sm text-sky hover:underline">
            Build the first igloo
          </Link>
        }
      >
        An igloo appears here when a creator registers a coin. Nothing is shown before that.
      </EmptyState>
    );
  }
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
      {data.items.map((c) => (
        <IglooCard key={c.campaignId} c={c} />
      ))}
    </div>
  );
}

/** The top of the Village page: the central igloo between its name and three real figures. */
export function VillageHeader() {
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/v1/stats"), refetchInterval: 30_000 });
  const central = useCentral();
  const c = central.data;
  const frozen = c ? frozenBps(c) : null;
  const pills: Array<[string, string]> = [
    [`${fmtCount(stats.data?.registeredTokens)} Igloos`, "in the Village"],
    [fmtCount(stats.data?.blocksBuilt ?? 0), "ice blocks built"],
    [frozen === null ? "—" : fmtBps(frozen), c?.symbol ? `of $${c.symbol} supply frozen` : "of main token supply frozen"],
  ];
  return (
    <div className="grid items-center gap-8 lg:grid-cols-[1fr_1.5fr_1fr]">
      <Link href="/central" className="mx-auto rounded-[40px] border-2 border-line bg-sky-dim px-10 py-5 text-center transition-colors hover:border-flow">
        <span className="block font-semibold">The Central Igloo</span>
        <span className="display block text-3xl">{c?.symbol ? `$${c.symbol}` : "not built yet"}</span>
      </Link>
      {MAIN_TOKEN_MINT && c ? <LiveIgloo mint={MAIN_TOKEN_MINT} className="mx-auto w-full max-w-lg" /> : <IglooFigure blocks={[]} className="mx-auto w-full max-w-lg" label="The central igloo, not built yet." />}
      <dl className="grid gap-3">
        {pills.map(([value, label]) => (
          <div key={label} className="flex flex-col-reverse rounded-full border-2 border-line bg-surface px-7 py-2.5">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="display tabular text-xl">{stats.isLoading ? <Skeleton className="h-6 w-24" /> : value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
