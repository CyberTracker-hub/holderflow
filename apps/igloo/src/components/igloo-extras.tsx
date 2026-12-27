"use client";

import { Address, Button, EmptyState, ErrorState, Skeleton, buttonStyles, cn } from "@holderflow/ui-igloo";
import { PublicKey } from "@solana/web3.js";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Minus, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { VERIFY_RPC_URLS, api, solscanAccount } from "@/lib/api";
import { fmtBps, fmtCompactToken, fmtCount, fmtPair, fmtPpm, fmtSol, fmtToken, iglooState, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { burnFigures } from "@/lib/supply";
import type { BoardKey, BurnFeed as BurnFeedData, CampaignDetail, CentralContributors as CentralContributorsData, CreatorCoins, IglooBoard } from "@/lib/types";

const coinName = (c: { symbol: string | null; name: string | null }) => (c.symbol ? `$${c.symbol}` : (c.name ?? "Unnamed"));

function Decision({ decision }: { decision: "SEAL" | "FRACTURE" | null }) {
  if (!decision) return <span className="w-[5.4rem] text-xs text-muted">Burn</span>;
  const seal = decision === "SEAL";
  return (
    <span className={cn("inline-flex w-[5.4rem] items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold", seal ? "border-flow text-flow" : "border-fracture text-fracture")}>
      <span className={cn("size-1.5 rounded-full", seal ? "bg-flow" : "bg-fracture")} aria-hidden />
      {seal ? "Seal" : "Fracture"}
    </span>
  );
}

/* ─────────────────────────── burn feed ─────────────────────────── */

/** The latest confirmed burns across every coin. Asks the API again every 15 seconds; shows nothing it was not given. */
export function BurnFeed({ limit = 8 }: { limit?: number }) {
  const now = useNow(15_000);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["burns", limit], queryFn: () => api<BurnFeedData>(`/v1/burns?limit=${limit}`), refetchInterval: 15_000 });
  if (isLoading) return <Skeleton className="h-80 rounded-[22px]" />;
  if (error) return <ErrorState detail={error.message} onRetry={() => void refetch()} />;
  if (!data?.items.length) return <EmptyState title="Nothing has been burned yet">A burn appears here the moment a vault's burn transaction is confirmed.</EmptyState>;
  return (
    <div className="overflow-hidden rounded-[22px] border-2 border-line bg-surface">
      <p className="flex flex-wrap items-baseline justify-between gap-x-4 border-b-2 border-line-soft px-5 py-3 text-sm text-muted">
        <span>
          <strong className="display tabular text-xl text-text">{fmtCount(data.totals.burns)}</strong> burns by{" "}
          <strong className="display tabular text-xl text-text">{fmtCount(data.totals.coins)}</strong> {data.totals.coins === 1 ? "igloo" : "igloos"}
        </span>
        <span className="text-xs">checked {timeAgo(data.asOf, now)}</span>
      </p>
      <ol>
        {data.items.map((b, index) => (
          <li key={`${b.signature ?? b.at}-${index}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-soft px-5 py-3 last:border-b-0">
            <Decision decision={b.decision} />
            <Link href={`/coin/${b.mint}`} className="display min-w-0 truncate text-lg hover:text-sky">
              {coinName(b)}
            </Link>
            <span className="tabular ml-auto text-right">
              <strong>{fmtCompactToken(b.amount, b.decimals)}</strong> burned
              {b.supplyPpm !== null && <span className="text-muted"> · {fmtPpm(b.supplyPpm)} of supply</span>}
            </span>
            <span className="flex w-full items-center justify-between gap-3 text-xs text-muted sm:w-auto sm:justify-end">
              <span className="whitespace-nowrap">{timeAgo(b.at, now)}</span>
              <span className="flex items-center gap-3">
                {b.block !== null && (
                  <Link href={`/coin/${b.mint}/block/${b.block}`} className="text-sky hover:underline" aria-label={`Receipt of block ${b.block} of ${coinName(b)}`}>
                    receipt
                  </Link>
                )}
                {b.solscan && (
                  <a href={b.solscan} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-sky hover:underline" aria-label={`Burn transaction of ${coinName(b)} on Solscan`}>
                    proof <ExternalLink className="size-3" aria-hidden />
                  </a>
                )}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/* ─────────────────────────── leaderboard ─────────────────────────── */

const BOARDS: ReadonlyArray<readonly [BoardKey, string]> = [
  ["frozen", "Supply frozen"],
  ["blocks", "Blocks built"],
  ["spent", "SOL on buybacks"],
];

/** Every coin ranked by what its own vault has done. */
export function IglooLeaderboard() {
  const [by, setBy] = useState<BoardKey>("frozen");
  const now = useNow(30_000);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["igloo-board", by], queryFn: () => api<IglooBoard>(`/v1/igloos/leaderboard?by=${by}&limit=50`), refetchInterval: 30_000 });
  const strong = (key: BoardKey) => (by === key ? "font-bold text-text" : "text-muted");
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Rank igloos by">
        {BOARDS.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={by === key}
            onClick={() => setBy(key)}
            className={cn("rounded-full border-2 px-5 py-2 font-semibold transition-colors", by === key ? "border-flow bg-flow-dim text-text" : "border-line bg-surface text-muted hover:border-flow")}
          >
            {label}
          </button>
        ))}
      </div>
      {isLoading ? (
        <Skeleton className="h-96 rounded-[22px]" />
      ) : error ? (
        <ErrorState detail={error.message} onRetry={() => void refetch()} />
      ) : !data?.items.length ? (
        <EmptyState title="The village is empty">An igloo is ranked here once a creator registers a coin.</EmptyState>
      ) : (
        <>
          <div className="overflow-x-auto rounded-[22px] border-2 border-line bg-surface">
            <table className="w-full min-w-[720px] border-collapse">
              <thead>
                <tr className="border-b-2 border-line-soft text-left text-sm text-muted">
                  <th className="py-3 pr-2 pl-5 font-semibold">Rank</th>
                  <th className="px-3 py-3 font-semibold">Igloo</th>
                  <th className={cn("px-3 py-3 text-right font-semibold", by === "frozen" && "text-text")}>Supply frozen</th>
                  <th className={cn("px-3 py-3 text-right font-semibold", by === "blocks" && "text-text")}>Blocks</th>
                  <th className="px-3 py-3 text-right font-semibold">Burned</th>
                  <th className="px-3 py-3 text-right font-semibold">By its vault</th>
                  <th className={cn("px-3 py-3 text-right font-semibold", by === "spent" && "text-text")}>SOL on buybacks</th>
                  <th className="px-5 py-3 text-right font-semibold">Last block</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.mint} className="border-b border-line-soft last:border-b-0">
                    <td className="display tabular py-3 pr-2 pl-5 text-2xl">{row.rank ?? "—"}</td>
                    <td className="px-3 py-3">
                      <Link href={`/coin/${row.mint}`} className="display text-xl hover:text-sky">
                        {coinName(row)}
                      </Link>
                      <span className="ml-2 hidden text-xs text-muted sm:inline">{row.isMain ? "Central Igloo" : iglooState(row.state, row.blocksBuilt)}</span>
                    </td>
                    <td className={cn("tabular px-3 py-3 text-right", strong("frozen"))}>{fmtPpm(row.frozenPpm)}</td>
                    <td className={cn("tabular px-3 py-3 text-right", strong("blocks"))}>{fmtCount(row.blocksBuilt)}</td>
                    <td className="tabular px-3 py-3 text-right text-muted">{fmtCompactToken(burnFigures(row).total.toString(), row.tokenDecimals)}</td>
                    <td className="tabular px-3 py-3 text-right text-muted">{fmtCompactToken(row.tokensBurned, row.tokenDecimals)}</td>
                    <td className={cn("tabular px-3 py-3 text-right whitespace-nowrap", strong("spent"))}>{fmtSol(row.buybackLamports, 2)}</td>
                    <td className="px-5 py-3 text-right text-sm whitespace-nowrap text-muted">{row.lastRoundAt ? timeAgo(row.lastRoundAt, now) : "not yet"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="max-w-[90ch] text-xs text-muted">
            {data.ranking} {data.note}
          </p>
        </>
      )}
    </div>
  );
}

/* ─────────────────────────── check it yourself ─────────────────────────── */

/** Pump.fun's fee program, which owns every fee-sharing account. */
const PUMP_FEES_PROGRAM = "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ";

interface RpcAccount {
  owner: string;
  lamports: number;
  data: [string, string];
}

/** One JSON-RPC call from this browser straight to Solana. Finalized state, like the site's books. */
async function rpcAt<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = (await response.json()) as { result?: T; error?: { message: string } };
  if (!response.ok || body.error) throw new Error(body.error?.message ?? `The RPC answered ${response.status}.`);
  return body.result as T;
}

const bytesOf = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
const u64At = (bytes: Uint8Array, offset: number): bigint => bytes.slice(offset, offset + 8).reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);

interface ChainReading {
  vaultLamports: bigint;
  vaultTokens: bigint;
  supply: bigint;
  /** The vault's share as written in Pump.fun's fee-sharing account; null when it could not be read here. */
  feeShareBps: number | null;
  feeAccountIsPumps: boolean | null;
  at: number;
  /** The RPC endpoint that answered, as a host name. */
  via: string;
}

/** Reads from the first endpoint that answers. Every figure of one reading comes from the same endpoint. */
async function readChain(c: CampaignDetail): Promise<ChainReading> {
  let last: unknown = new Error("No RPC endpoint is configured.");
  for (const url of VERIFY_RPC_URLS) {
    try {
      return await readChainFrom(c, url);
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

async function readChainFrom(c: CampaignDetail, url: string): Promise<ChainReading> {
  const rpc = <T,>(method: string, params: unknown[]) => rpcAt<T>(url, method, params);
  const vault = c.vault!;
  const finalized = { commitment: "finalized" };
  // Plain account reads only: every RPC provider answers these, including the ones that refuse indexed queries.
  const [balance, tokenAccount, mintAccount, feeAccount] = await Promise.all([
    rpc<{ value: number }>("getBalance", [vault.address, finalized]),
    vault.tokenAccount ? rpc<{ value: RpcAccount | null }>("getAccountInfo", [vault.tokenAccount, { ...finalized, encoding: "base64", dataSlice: { offset: 0, length: 72 } }]) : Promise.resolve({ value: null }),
    // A mint account holds its supply as eight bytes at offset 36, under both token programs.
    rpc<{ value: RpcAccount | null }>("getAccountInfo", [c.mint, { ...finalized, encoding: "base64", dataSlice: { offset: 36, length: 8 } }]),
    c.feeSharing ? rpc<{ value: RpcAccount | null }>("getAccountInfo", [c.feeSharing.address, { ...finalized, encoding: "base64" }]) : Promise.resolve({ value: null }),
  ]);
  if (!mintAccount.value) throw new Error("The token's mint account was not found.");
  if (mintAccount.value.owner !== c.tokenProgram) throw new Error("The token's mint account is not owned by the token program the site names.");
  const supply = u64At(bytesOf(mintAccount.value.data[0]), 0);

  let vaultTokens = 0n;
  if (tokenAccount.value) {
    // A token account starts with its mint (32 bytes), its owner (32 bytes) and the amount (8 bytes).
    const data = bytesOf(tokenAccount.value.data[0]);
    if (!sameBytes(data.slice(0, 32), new PublicKey(c.mint).toBytes()) || !sameBytes(data.slice(32, 64), new PublicKey(vault.address).toBytes())) {
      throw new Error("The vault's token account on Solana is not what the site says it is.");
    }
    vaultTokens = u64At(data, 64);
  }

  let feeShareBps: number | null = null;
  let feeAccountIsPumps: boolean | null = null;
  if (feeAccount.value) {
    feeAccountIsPumps = feeAccount.value.owner === PUMP_FEES_PROGRAM;
    // Each shareholder is written as its address followed by its share in basis points (two bytes).
    const data = bytesOf(feeAccount.value.data[0]);
    const key = new PublicKey(vault.address).toBytes();
    for (let i = 8; i + 34 <= data.length; i++) {
      if (sameBytes(data.slice(i, i + 32), key)) {
        feeShareBps = data[i + 32]! | (data[i + 33]! << 8);
        break;
      }
    }
  }
  return { vaultLamports: BigInt(balance.value), vaultTokens, supply, feeShareBps, feeAccountIsPumps, at: Date.now(), via: new URL(url).host };
}

type Verdict = "match" | "ahead" | "consistent" | "problem" | "unknown";

function VerdictMark({ verdict }: { verdict: Verdict }) {
  if (verdict === "match") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-flow-dim px-2.5 py-0.5 text-xs font-bold text-flow">
        <Check className="size-3.5" aria-hidden /> Matches
      </span>
    );
  }
  if (verdict === "problem") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-bad px-2.5 py-0.5 text-xs font-bold text-bad">
        <TriangleAlert className="size-3.5" aria-hidden /> Does not match
      </span>
    );
  }
  if (verdict === "consistent") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-flow px-2.5 py-0.5 text-xs font-bold text-flow">
        <Check className="size-3.5" aria-hidden /> Consistent
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-0.5 text-xs font-semibold text-muted">
      <Minus className="size-3.5" aria-hidden /> {verdict === "ahead" ? "Solana is ahead" : "Not compared"}
    </span>
  );
}

/**
 * Lets a visitor compare what this site says with what Solana says, from their own browser.
 * The readings on the right never pass through this site's servers.
 */
export function VerifyBox({ c }: { c: CampaignDetail }) {
  const [reading, setReading] = useState<ChainReading | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (!c.vault) return null;
  const vault = c.vault;
  const unit = c.symbol ? ` ${c.symbol}` : "";

  const check = async () => {
    setBusy(true);
    setFailure(null);
    try {
      setReading(await readChain(c));
    } catch (error) {
      setReading(null);
      setFailure(error instanceof Error ? error.message : "Solana could not be read just now.");
    } finally {
      setBusy(false);
    }
  };

  const bookSol = BigInt(vault.bookBalanceLamports);
  const bookTokens = BigInt(vault.bookTokenBalance);
  const registered = BigInt(c.tokenSupply ?? "0");
  const vaultBurned = BigInt(c.tokensBurned ?? "0");
  const shown = burnFigures(c);
  const gone = reading && registered > 0n ? registered - reading.supply : null;
  const routing = c.feeRouting;

  const rows: Array<{ label: string; site: string; chain: string | null; verdict: Verdict; note?: string }> = [
    {
      label: "SOL in the vault",
      site: fmtSol(vault.bookBalanceLamports, 9),
      chain: reading ? fmtSol(reading.vaultLamports.toString(), 9) : null,
      verdict: !reading ? "unknown" : reading.vaultLamports === bookSol ? "match" : reading.vaultLamports > bookSol ? "ahead" : "problem",
      note: reading && reading.vaultLamports > bookSol ? "New SOL shows on Solana first. The site records it once the transaction is final and has been read." : reading && reading.vaultLamports < bookSol ? "The vault holds less than the site's books say. That should never happen: please report it." : undefined,
    },
    {
      label: "Tokens locked in the vault",
      site: `${fmtToken(vault.bookTokenBalance, c.decimals, c.decimals)}${unit}`,
      chain: reading ? `${fmtToken(reading.vaultTokens.toString(), c.decimals, c.decimals)}${unit}` : null,
      verdict: !reading ? "unknown" : reading.vaultTokens === bookTokens ? "match" : reading.vaultTokens > bookTokens ? "ahead" : "problem",
      note: reading && reading.vaultTokens > bookTokens ? "The vault holds more than the books say: a purchase that is not final yet, or tokens someone sent to it." : reading && reading.vaultTokens < bookTokens ? "The vault holds fewer tokens than the site's books say. That should never happen: please report it." : undefined,
    },
    {
      // The site's figure is itself a reading of the supply, up to 30 seconds old; this is the visitor's own reading.
      label: "Gone from the supply since the coin was registered",
      site: shown.fromChain
        ? `${fmtToken(shown.total.toString(), c.decimals, c.decimals)}${unit}, of which this vault burned ${fmtToken(vaultBurned.toString(), c.decimals, c.decimals)}`
        : `${fmtToken(vaultBurned.toString(), c.decimals, c.decimals)}${unit} burned by this vault`,
      chain: gone === null ? null : `${fmtToken(gone.toString(), c.decimals, c.decimals)}${unit}`,
      verdict: gone === null ? "unknown" : gone < vaultBurned ? "problem" : gone === shown.total ? "match" : shown.fromChain && gone > shown.total ? "ahead" : "consistent",
      note:
        gone === null
          ? undefined
          : gone < vaultBurned
            ? "Less is gone from the supply than the site says this vault burned. That should never happen: please report it."
            : shown.fromChain && gone > shown.total
              ? "More has been burned since the site last read the supply. The site reads it again within 30 seconds."
              : gone > vaultBurned
                ? "More is gone than this vault burned: other holders have burned tokens too. The vault's burns fit inside the total."
                : undefined,
    },
    {
      label: "The vault's share of creator fees",
      site: routing?.status === "ACTIVE" ? `${fmtBps(routing.vaultShareBps)}${routing.locked ? ", locked" : ", not locked"}` : "not routed to the vault",
      chain: reading?.feeShareBps !== null && reading?.feeShareBps !== undefined ? fmtBps(reading.feeShareBps) : null,
      verdict: !reading || reading.feeShareBps === null || routing?.status !== "ACTIVE" ? "unknown" : reading.feeAccountIsPumps && reading.feeShareBps === routing.vaultShareBps ? "match" : "problem",
      note: c.feeSharing ? "Read from Pump.fun's fee-sharing account for this coin. Whether its admin has been removed (the lock) is shown on that account's page." : "This coin has no fee-sharing account on Pump.fun.",
    },
  ];

  const links: Array<[string, string]> = [
    ["The vault", vault.solscan],
    ["The token and its supply", solscanAccount(c.mint)],
    ...(c.feeSharing ? ([["Pump.fun's fee-sharing account", c.feeSharing.solscan]] as Array<[string, string]>) : []),
  ];

  return (
    <section aria-labelledby="verify-title" className="rounded-[22px] border-2 border-line bg-surface p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-[62ch]">
          <h2 id="verify-title" className="text-2xl">
            Check it yourself
          </h2>
          <p className="mt-2 text-muted">Do not take this page's word for it. The button asks a public Solana RPC node directly from your browser and puts the answers next to what the site says. Nothing on the right passes through our servers.</p>
        </div>
        <Button onClick={() => void check()} loading={busy}>
          {reading ? "Check again" : "Check against Solana"}
        </Button>
      </div>

      {failure && (
        <p role="alert" className="mt-4 rounded-md border border-warn/40 bg-warn/5 px-4 py-3 text-sm">
          Solana could not be read: {failure} Nothing was compared. Try again, or open the accounts below on Solscan.
        </p>
      )}

      <div className="mt-5 text-sm">
        <div className="hidden border-b-2 border-line-soft py-2 font-semibold text-muted md:grid md:grid-cols-[1.25fr_1.3fr_1.5fr_8rem] md:gap-x-6" aria-hidden>
          <span />
          <span>This site says</span>
          <span>Solana says{reading ? `, read ${new Date(reading.at).toLocaleTimeString("en-GB")} from ${reading.via}` : ""}</span>
          <span />
        </div>
        <dl>
          {rows.map((row) => (
            <div key={row.label} className="grid gap-x-6 gap-y-1.5 border-b border-line-soft py-3 last:border-b-0 md:grid-cols-[1.25fr_1.3fr_1.5fr_8rem]">
              <dt className="font-semibold">{row.label}</dt>
              <dd className="tabular min-w-0 break-words">
                <span className="mr-2 text-xs text-muted [font-variant-numeric:normal] md:hidden">This site:</span>
                {row.site}
              </dd>
              <dd className="tabular min-w-0 break-words">
                <span className="mr-2 text-xs text-muted [font-variant-numeric:normal] md:hidden">Solana:</span>
                {row.chain ?? <span className="text-muted [font-variant-numeric:normal]">{reading ? "could not be read here" : "press the button"}</span>}
                {reading && row.note && <p className="mt-1 max-w-[44ch] text-xs text-muted [font-variant-numeric:normal]">{row.note}</p>}
              </dd>
              <dd className="md:text-right">{reading && <VerdictMark verdict={row.verdict} />}</dd>
            </div>
          ))}
        </dl>
        {reading && <p className="mt-2 text-xs text-muted md:hidden">Solana was read at {new Date(reading.at).toLocaleTimeString("en-GB")} from {reading.via}.</p>}
      </div>

      <p className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="text-muted">Or look for yourself on Solscan:</span>
        {links.map(([label, href]) => (
          <a key={label} href={href} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-sky hover:underline">
            {label} <ExternalLink className="size-3.5" aria-hidden />
          </a>
        ))}
      </p>
      <p className="mt-2 max-w-[90ch] text-xs text-muted">A match shows the site's books agree with the chain right now. It does not show who can sign for the vault: that is explained under custody on this page.</p>
    </section>
  );
}

/* ─────────────────────────── share ─────────────────────────── */

/** The coin's share card with a ready-made post. The post's figures are this page's figures. */
export function ShareIgloo({ c }: { c: CampaignDetail }) {
  const [copied, setCopied] = useState(false);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const url = `${origin}/coin/${c.mint}`;
  const blocks = c.blocksBuilt ?? 0;
  const ppm = burnFigures(c).ppm;
  const name = coinName(c);
  const text =
    blocks === 0
      ? `${name} is laying the foundation of its igloo. Its vault buys the coin with creator fees and burns it.`
      : `${name} has built ${fmtCount(blocks)} ice ${blocks === 1 ? "block" : "blocks"} with creator fees.${ppm && ppm !== "0" ? ` ${fmtPpm(ppm)} of its supply is burned for good.` : ""}`;
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch {
      /* the address is visible in the browser's address bar */
    }
  };
  return (
    <section aria-labelledby="share-title" className="grid gap-6 rounded-[22px] border-2 border-line bg-surface p-6 lg:grid-cols-[1.1fr_1fr] lg:items-center">
      <img src={`/coin/${c.mint}/opengraph-image`} alt={`Share card of ${name}: ${fmtCount(blocks)} blocks built.`} width={1200} height={630} loading="lazy" className="w-full rounded-[14px] border-2 border-line-soft" />
      <div>
        <h2 id="share-title" className="text-2xl">
          Share this igloo
        </h2>
        <p className="mt-2 text-muted">This card appears when the page's link is posted on X, Telegram or Discord. Its figures are read when the card is made and are at most a minute old.</p>
        <p className="mt-4 rounded-[14px] bg-sky-dim px-4 py-3 text-sm">{text}</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <a href={intent} target="_blank" rel="noreferrer noopener" className={buttonStyles({})}>
            Post on X <ExternalLink className="size-4" aria-hidden />
          </a>
          <Button variant="secondary" onClick={() => void copy()}>
            {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
            {copied ? "Link copied" : "Copy link"}
          </Button>
        </div>
      </div>
    </section>
  );
}

/* ─────────────────────────── creator page ─────────────────────────── */

function LockState({ routing }: { routing: { status: string; vaultShareBps: number; locked: boolean } | null }) {
  if (!routing) return <span className="text-muted">could not be read just now</span>;
  if (routing.status !== "ACTIVE") return <span className="font-semibold text-warn">Fees not routed to the vault</span>;
  return routing.locked ? (
    <span className="inline-flex items-center gap-1.5 font-semibold text-flow">
      <Check className="size-4" aria-hidden /> {fmtBps(routing.vaultShareBps)} to its vault, locked
    </span>
  ) : (
    <span className="font-semibold text-warn">{fmtBps(routing.vaultShareBps)} to its vault, not locked: the creator can still change it</span>
  );
}

/** Every coin one wallet registered here, with what Pump.fun's accounts say about its creator fees. */
export function CreatorCoinsView({ wallet }: { wallet: string }) {
  const now = useNow(30_000);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["creator", wallet], queryFn: () => api<CreatorCoins>(`/v1/creators/${wallet}`), refetchInterval: 60_000, retry: false });
  if (isLoading) return <Skeleton className="h-96 rounded-[22px]" />;
  if (error) {
    const missing = "status" in error && error.status === 404;
    return missing ? (
      <EmptyState title="This wallet has registered no coin here">
        <span className="tabular break-all">{wallet}</span> has no igloo on this site. Coins it may have created elsewhere are not listed.
      </EmptyState>
    ) : (
      <ErrorState detail={error.message} onRetry={() => void refetch()} />
    );
  }
  if (!data) return null;
  const totals: Array<[string, string]> = [
    [fmtCount(data.totals.coins), data.totals.coins === 1 ? "igloo registered" : "igloos registered"],
    [`${fmtCount(data.totals.lockedToVault)} of ${fmtCount(data.totals.coins)}`, "with fees locked to the vault"],
    [fmtCount(data.totals.blocksBuilt), "ice blocks built"],
  ];
  return (
    <div className="grid gap-8">
      <header>
        <h1 className="text-4xl">Creator</h1>
        <Address value={data.wallet} href={data.solscan} full className="mt-3 text-muted" />
      </header>
      <dl className="grid gap-3 sm:grid-cols-3">
        {totals.map(([value, label]) => (
          <div key={label} className="flex flex-col-reverse rounded-[22px] border-2 border-line bg-surface px-6 py-4">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="display tabular text-3xl">{value}</dd>
          </div>
        ))}
      </dl>
      <ul className="grid gap-4">
        {data.coins.map((coin) => (
          <li key={coin.mint} className="grid gap-x-6 gap-y-3 rounded-[22px] border-2 border-line bg-surface px-6 py-5 md:grid-cols-[1.2fr_1.6fr_auto] md:items-center">
            <div className="min-w-0">
              <Link href={`/coin/${coin.mint}`} className="display block truncate text-2xl hover:text-sky">
                {coinName(coin)}
              </Link>
              <p className="mt-1 text-sm text-muted">
                {coin.isMain ? "Central Igloo" : iglooState(coin.state, coin.blocksBuilt)} · registered {timeAgo(coin.registeredAt, now)}
                {coin.migrated ? " · graduated from the bonding curve" : ""}
              </p>
            </div>
            <div className="grid gap-1 text-sm">
              <LockState routing={coin.feeRouting} />
              <span className="tabular text-muted">
                {fmtCount(coin.blocksBuilt)} {coin.blocksBuilt === 1 ? "block" : "blocks"} · {fmtCompactToken(burnFigures(coin).total.toString(), coin.tokenDecimals)} burned · {fmtPpm(coin.frozenPpm)} of supply
              </span>
            </div>
            <Link href={`/coin/${coin.mint}`} className={buttonStyles({ variant: "secondary", size: "sm" })}>
              Open igloo
            </Link>
          </li>
        ))}
      </ul>
      <p className="max-w-[90ch] text-xs text-muted">{data.note} The lock is read from Pump.fun's fee-sharing account for each coin, not from this site's database.</p>
    </div>
  );
}

/* ─────────────────────────── central igloo: contributors ─────────────────────────── */

/** Which igloos have sent SOL to the central vault, and how much. Read from the recorded fee payouts. */
export function CentralContributors() {
  const now = useNow(30_000);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["central", "contributors"], queryFn: () => api<CentralContributorsData>("/v1/central/contributors"), refetchInterval: 30_000, retry: false });
  if (isLoading) return <Skeleton className="h-64 rounded-[22px]" />;
  if (error) return <ErrorState detail={error.message} onRetry={() => void refetch()} />;
  if (!data?.items.length) return <EmptyState title="No igloo has contributed yet">A coin appears here the first time its creator fees are paid out with a share to the central vault.</EmptyState>;
  return (
    <div className="grid gap-3">
      <div className="overflow-x-auto rounded-[22px] border-2 border-line bg-surface">
        <table className="w-full min-w-[560px] border-collapse">
          <thead>
            <tr className="border-b-2 border-line-soft text-left text-sm text-muted">
              <th className="py-3 pr-2 pl-5 font-semibold">Rank</th>
              <th className="px-3 py-3 font-semibold">Igloo</th>
              <th className="px-3 py-3 text-right font-semibold">Sent to the Central Igloo</th>
              <th className="px-3 py-3 font-semibold">Share of all contributions</th>
              <th className="px-3 py-3 text-right font-semibold">Payouts</th>
              <th className="px-5 py-3 text-right font-semibold">Latest</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((row) => {
              const percent = row.sharePpm === null ? 0 : Number(BigInt(row.sharePpm) / 10_000n);
              return (
                <tr key={row.mint} className="border-b border-line-soft last:border-b-0">
                  <td className="display tabular py-3 pr-2 pl-5 text-2xl">{row.rank}</td>
                  <td className="px-3 py-3">
                    <Link href={`/coin/${row.mint}`} className="display text-xl hover:text-sky">
                      {coinName(row)}
                    </Link>
                  </td>
                  <td className="tabular px-3 py-3 text-right font-bold whitespace-nowrap">
                    {/* SOL and each pair token on a line of its own: amounts in different assets are never added together. */}
                    {(row.lamports !== "0" || !row.pairTokens?.length) && <span className="block">{fmtSol(row.lamports, 4)}</span>}
                    {row.pairTokens?.map((t) => (
                      <span key={t.mint} className="block">
                        {fmtPair(t.amount, t, 4)}
                      </span>
                    ))}
                  </td>
                  <td className="px-3 py-3">
                    <div className={row.sharePpm === null ? "hidden" : "flex items-center gap-3"}>
                      <div className="h-3 w-full max-w-48 overflow-hidden rounded-full bg-line-soft" aria-hidden>
                        <div className="h-full rounded-full bg-[var(--color-ice-edge)]" style={{ width: `${percent}%` }} />
                      </div>
                      <span className="tabular text-sm">{fmtPpm(row.sharePpm)}</span>
                    </div>
                    {row.sharePpm === null && <span className="text-sm text-muted">not ranked: sent in another token</span>}
                  </td>
                  <td className="tabular px-3 py-3 text-right text-muted">{fmtCount(row.payouts)}</td>
                  <td className="px-5 py-3 text-right text-sm whitespace-nowrap text-muted">{timeAgo(row.lastAt, now)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="max-w-[90ch] text-xs text-muted">
        {fmtSol(data.totalLamports, 4)} from {fmtCount(data.coins)} {data.coins === 1 ? "igloo" : "igloos"}. Counted from fee payouts that paid a coin&apos;s own vault and the central vault in the same transaction. The main token&apos;s own creator fees are not a contribution and are not included.
        {data.pairTotals?.length ? ` Coins paired with another token send their share in that token (${data.pairTotals.map((t) => fmtPair(t.amount, t, 4)).join(", ")} so far); the central vault exchanges it for SOL. Those amounts are not part of the SOL total, the ranking or the shares.` : ""}
      </p>
    </div>
  );
}
