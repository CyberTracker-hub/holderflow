"use client";

import { buttonStyles, cn } from "@holderflow/ui/variants";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { SimStamp } from "@/components/dam/bits";
import { api } from "@/lib/api";
import { MINT_RE, explorerTx, fmtLp, fmtSummary, ticker, useDam, utcStamp } from "@/lib/dam";
import type { ExplorerItem, ExplorerPage } from "@/lib/v2";

const KINDS: Array<[string, string]> = [
  ["FEE", "Fees"],
  ["CYCLE", "80/20 and cycles"],
  ["BUY", "Buybacks"],
  ["BURN", "Burns"],
  ["LIQUIDITY", "Liquidity"],
  ["PERMANENT_SECTION", "Permanent locks"],
  ["LOCK_TIMED", "Timed locks"],
  ["WAIT", "Waits"],
  ["PROBLEM", "Problems"],
];
const TONE: Record<string, string> = { PERMANENT_SECTION: "bg-timber", LIQUIDITY: "bg-river", BUY: "bg-signal", BURN: "bg-pine", FEE: "bg-water", WAIT: "bg-paper-3", PROBLEM: "bg-bad" };

/** The three kinds of LP a dam can hold, shown apart so that none is counted as another. */
function LpClasses({ mint }: { mint: string }) {
  const dam = useDam(mint);
  if (!dam.data) return null;
  const lp = dam.data.ledger.lp;
  const rows: Array<[string, string, string]> = [
    ["Permanently bound", lp.lockedPermanent, "Burned, or in a lock nobody can open and that never ends. Only this builds a section of the dam."],
    ["Time-locked", lp.lockedTimed, "In a lock with an end date. It builds nothing, and is shown with its date on its receipt."],
    ["Held by the dam, can be withdrawn", lp.unlocked, "Deposited and not locked. The dam's own rules still control it."],
  ];
  return (
    <section className="sheet mt-5 p-5" aria-label="LP positions">
      <h2 className="text-xl">LP held for {ticker(dam.data)}, by what can still be done with it</h2>
      <dl className="mt-3 grid gap-4 sm:grid-cols-3">
        {rows.map(([label, value, text]) => (
          <div key={label} className="border-t-2 border-pine pt-2">
            <dt className="font-semibold">{label}</dt>
            <dd className="tabular text-lg font-bold">{fmtLp(value)}</dd>
            <dd className="mt-1 text-sm text-muted">{text}</dd>
          </div>
        ))}
      </dl>
      <p className="tabular mt-3 text-sm text-muted">
        LP received in all: {fmtLp(lp.received)}. The three add up to it; nothing is in two of them.
      </p>
    </section>
  );
}

export function Explorer() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const q = params.get("q") ?? "";
  const kinds = (params.get("kinds") ?? "").split(",").filter(Boolean);
  const [text, setText] = useState(q);
  const [pages, setPages] = useState<ExplorerPage[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  useEffect(() => setText(q), [q]);
  const key = `${q}|${kinds.join(",")}`;
  // A new search starts a new list.
  useEffect(() => {
    setPages([]);
    setCursor(null);
  }, [key]);
  const page = useQuery({
    queryKey: ["dam", "v2", "explorer", key, cursor],
    queryFn: () => api<ExplorerPage>(`/v1/dam/explorer?limit=25${q ? `&q=${encodeURIComponent(q)}` : ""}${kinds.length ? `&kinds=${kinds.join(",")}` : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
  });
  useEffect(() => {
    const data = page.data;
    if (!data) return;
    setPages((have) => (have.some((p) => p.nextCursor === data.nextCursor && p.items[0]?.id === data.items[0]?.id) ? have : cursor === null ? [data] : [...have, data]));
  }, [page.data, cursor]);
  const go = (next: { q?: string; kinds?: string[] }) => {
    const query = new URLSearchParams(params.toString());
    const nq = next.q ?? q;
    const nk = next.kinds ?? kinds;
    if (nq) query.set("q", nq);
    else query.delete("q");
    if (nk.length) query.set("kinds", nk.join(","));
    else query.delete("kinds");
    router.replace(`${pathname}${query.toString() ? `?${query.toString()}` : ""}`, { scroll: false });
  };
  // Each event once, whatever order the pages arrived in.
  const seen = new Set<string>();
  const items: ExplorerItem[] = pages.flatMap((p) => p.items).filter((item) => (seen.has(`${item.mint}:${item.id}`) ? false : (seen.add(`${item.mint}:${item.id}`), true)));
  const first = pages[0] ?? page.data;
  const last = pages.at(-1);
  const match = first?.match ?? null;
  const matchText =
    match === null
      ? null
      : match.type === "MINT"
        ? "A token with this mint."
        : match.type === "VAULT"
          ? "This address is a dam's vault."
          : match.type === "TRANSACTION"
            ? "One event carries this reference."
            : match.type === "CYCLE"
              ? `Cycle ${match.cycle} of this dam: from the event that opened it until the next cycle opened.`
              : match.reason;
  return (
    <div className="container-page pt-10">
      <h1 className="text-5xl">Explorer</h1>
      <p className="mt-3 max-w-[66ch] text-lg">Every fee, split, buyback, burn, deposit and lock a dam has made, each with its receipt. Search by mint, transaction, vault address or cycle. No wallet is needed.</p>
      <form
        className="mt-6 flex flex-wrap gap-2"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: text.trim() });
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Search by mint, transaction, vault or cycle" placeholder="Mint, transaction, vault address or cycle:<mint>:<number>" className="tabular h-11 min-w-0 flex-1 rounded-md border-2 border-pine bg-surface px-3" autoComplete="off" spellCheck={false} />
        <button type="submit" className={buttonStyles({ size: "md" })}>
          Search
        </button>
        {q && (
          <button type="button" onClick={() => go({ q: "" })} className={buttonStyles({ variant: "secondary", size: "md" })}>
            Clear
          </button>
        )}
      </form>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Kinds of event">
        {KINDS.map(([id, label]) => {
          const active = kinds.includes(id);
          return (
            <button key={id} type="button" aria-pressed={active} onClick={() => go({ kinds: active ? kinds.filter((k) => k !== id) : [...kinds, id] })} className={cn("h-9 rounded-md border-2 border-pine px-3 text-sm font-semibold", active ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2")}>
              {label}
            </button>
          );
        })}
      </div>

      {matchText && (
        <p className={cn("mt-5 border-l-4 pl-3 font-semibold", match?.type === "NONE" ? "border-warn" : "border-river")} role="status">
          {matchText}{" "}
          {match && match.type !== "NONE" && (
            <Link href={match.type === "TRANSACTION" ? `/dam/${match.mint}/receipt/${match.receiptId}` : `/dam/${match.mint}`} className="text-river-deep underline underline-offset-4">
              {match.type === "TRANSACTION" ? "Open its receipt" : "Open the dam"}
            </Link>
          )}
        </p>
      )}
      {match && match.type !== "NONE" && MINT_RE.test(match.mint) && <LpClasses mint={match.mint} />}

      <section className="mt-6" aria-label="Events">
        <p className="tabular text-sm text-muted" role="status">
          {page.isLoading && items.length === 0 ? "Reading the books" : first ? `${first.total} ${first.total === 1 ? "event" : "events"}${first.total > items.length ? `, ${items.length} shown` : ""}. Times are UTC.` : ""}
        </p>
        {page.isError && items.length === 0 ? (
          <p className="sheet mt-3 p-6">The events could not be read: the API did not answer.</p>
        ) : first && items.length === 0 ? (
          <p className="sheet mt-3 p-6">{match?.type === "NONE" ? "Nothing to show for this search." : "No event of the chosen kinds."}</p>
        ) : (
          <ol className="sheet ledger mt-3 grid">
            {items.map((item) => {
              const tx = explorerTx(item.signature, item.network);
              return (
                <li key={`${item.mint}:${item.id}`} className="grid gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[1fr_auto]">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2">
                      <span aria-hidden className={cn("size-3 shrink-0 rounded-sm border border-pine", TONE[item.tone] ?? "bg-surface")} />
                      <Link href={`/dam/${item.mint}/receipt/${item.id}`} className="font-semibold text-river-deep underline underline-offset-4">
                        {item.title}
                      </Link>
                      <Link href={`/dam/${item.mint}`} className="tabular text-sm font-semibold hover:underline">
                        {ticker(item)}
                      </Link>
                      {item.simulated && <SimStamp />}
                    </p>
                    <p className="tabular mt-0.5 truncate text-sm text-muted">
                      {item.signature ? (tx ? <a href={tx} target="_blank" rel="noreferrer noopener" className="underline">{item.signature.slice(0, 16)}…</a> : `${item.signature.slice(0, 16)}…`) : item.simRef ? `Test data reference ${item.simRef}` : "An entry in the dam's books, not a transaction"}
                    </p>
                  </div>
                  <p className="tabular text-sm sm:text-right">
                    <span className="font-semibold">{fmtSummary(item.summary, { quote: { symbol: "SOL", decimals: 9 }, decimals: 6, symbol: item.symbol })}</span>
                    <br />
                    <span className="text-muted">{utcStamp(item.at)}</span>
                  </p>
                </li>
              );
            })}
          </ol>
        )}
        {last?.nextCursor && (
          <button type="button" onClick={() => setCursor(last.nextCursor)} disabled={page.isFetching} className={`${buttonStyles({ variant: "secondary" })} mt-4`}>
            {page.isFetching ? "Reading" : "Show more"}
          </button>
        )}
      </section>
    </div>
  );
}
