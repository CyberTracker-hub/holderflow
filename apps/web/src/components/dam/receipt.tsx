"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { NETWORK_NAME, explorerTx, fmtLp, fmtQuote, fmtSummary, fmtTokens, shortMint, ticker, useReceipt, utcStamp, type ReceiptDto } from "@/lib/dam";
import { Beaver, Flag } from "./art";
import { CopyMint, SimStamp } from "./bits";

function value(row: ReceiptDto["rows"][number], r: ReceiptDto): string {
  if (row.unit === "QUOTE") return fmtQuote(row.value, r.quote, 9);
  if (row.unit === "TOKEN") return `${fmtTokens(row.value, r.decimals)}${r.symbol ? ` $${r.symbol}` : ""}`;
  if (row.unit === "LP") return fmtLp(row.value);
  return row.value;
}

/** The body of a receipt. Also used inline by Replay build, whose receipts exist only in the replay. */
export function ReceiptSheet({ r, links = true }: { r: ReceiptDto; links?: boolean }) {
  const tx = explorerTx(r.signature, r.network);
  return (
    <article className="sheet relative overflow-hidden" aria-label={`Build receipt: ${r.title}`}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-pine bg-paper-2 px-5 py-4">
        <div>
          <p className="map-label">Build receipt</p>
          <h1 className="mt-1 text-3xl">{r.title}</h1>
          <p className="mt-1 font-semibold">
            {links ? (
              <Link href={`/dam/${r.mint}`} className="underline underline-offset-4">
                {r.name ?? ticker(r)}
              </Link>
            ) : (
              (r.name ?? ticker(r))
            )}
            {r.symbol && <span className="tabular ml-2 text-muted">${r.symbol}</span>}
          </p>
        </div>
        {r.status === "SIMULATED" ? (
          <SimStamp className="h-8 px-3 text-sm" />
        ) : (
          <span className="inline-flex h-8 items-center gap-2 rounded-sm border-2 border-pine bg-pine px-3 text-sm font-bold text-paper">
            <svg width="14" height="14" viewBox="-2 -24 18 26" aria-hidden>
              <Flag x={0} y={0} />
            </svg>
            Confirmed
          </span>
        )}
      </header>
      <dl className="ledger px-5">
        {r.rows.map((row) => (
          <div key={row.label} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-2.5">
            <dt className="text-muted">{row.label}</dt>
            <dd className={`tabular text-right font-semibold ${row.unit === "TEXT" ? "max-w-[36rem] break-words" : "text-lg"}`}>{value(row, r)}</dd>
          </div>
        ))}
      </dl>
      {r.note && <p className="mx-5 mb-4 border-l-4 border-river bg-paper-2 px-4 py-2.5 text-sm">{r.note}</p>}
      <dl className="grid gap-x-8 gap-y-3 border-t-2 border-pine bg-paper-2 px-5 py-4 sm:grid-cols-2">
        <div>
          <dt className="map-label">Time</dt>
          <dd className="tabular font-semibold">{utcStamp(r.at)}</dd>
        </div>
        <div>
          <dt className="map-label">Status and network</dt>
          <dd className="font-semibold">
            {r.status === "SIMULATED" ? "Simulated: test data, on no network" : `Confirmed, final, on ${NETWORK_NAME[r.network] ?? r.network}`}
          </dd>
        </div>
        <div>
          <dt className="map-label">Program</dt>
          <dd className="tabular font-semibold break-all">{r.program ?? "None: an entry in the dam's books, not a transaction"}</dd>
        </div>
        <div className="min-w-0">
          <dt className="map-label">Mint</dt>
          <dd>
            <CopyMint mint={r.mint} short />
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="map-label">Transaction</dt>
          <dd className="font-semibold">
            {tx ? (
              <a href={tx} target="_blank" rel="noreferrer noopener" className="tabular break-all text-river-deep underline underline-offset-4">
                {r.signature}
              </a>
            ) : r.status === "SIMULATED" ? (
              <span>
                None. This event comes from the fixed test data, so there is nothing to look up on a chain.
                {r.simRef && <span className="tabular block text-sm font-normal break-all text-muted">Test data reference: {r.simRef}</span>}
              </span>
            ) : r.signature ? (
              <span className="tabular break-all">{r.signature}</span>
            ) : (
              "None: this entry is the dam's own bookkeeping (an allocation), derived from the transactions around it."
            )}
          </dd>
        </div>
      </dl>
    </article>
  );
}

export function Receipt({ mint, id }: { mint: string; id: string }) {
  const query = useReceipt(mint, id);
  if (query.isLoading) return <div className="container-page py-10"><div className="mx-auto h-96 max-w-3xl animate-pulse rounded-lg bg-paper-2" aria-busy /></div>;
  const r = query.data;
  if (!r) {
    const missing = (query.error as { status?: number } | null)?.status === 404;
    return (
      <div className="container-page py-14">
        <div className="sheet mx-auto flex max-w-3xl flex-wrap items-center gap-6 p-8">
          <Beaver pose="survey" className="h-32 w-auto" />
          <div>
            <h1 className="text-3xl">{missing ? "No such receipt" : "This receipt could not be read"}</h1>
            <p className="mt-2 max-w-[50ch]">{missing ? `This dam has no receipt called "${id}". Receipts are never removed, so the link was probably cut short.` : "The API did not answer. Try again in a moment."}</p>
            <Link href={`/dam/${mint}?tab=receipts`} className={`${buttonStyles({ variant: "secondary" })} mt-4`}>
              All receipts of this dam
            </Link>
          </div>
        </div>
      </div>
    );
  }
  const index = r.trail.findIndex((t) => t.id === r.id);
  const isSection = r.kind === "LP_LOCKED" && r.title.startsWith("Section built");
  return (
    <div className="container-page py-8">
      <div className="mx-auto max-w-3xl">
        <nav aria-label="Breadcrumb" className="mb-4 flex flex-wrap items-center gap-2 text-sm font-semibold">
          <Link href="/river" className="underline underline-offset-4">
            River
          </Link>
          <span aria-hidden>/</span>
          <Link href={`/dam/${r.mint}`} className="underline underline-offset-4">
            {ticker(r)} <span className="tabular font-normal text-muted">{shortMint(r.mint)}</span>
          </Link>
          <span aria-hidden>/</span>
          <Link href={`/dam/${r.mint}?tab=receipts`} className="underline underline-offset-4">
            Receipts
          </Link>
        </nav>
        <ReceiptSheet r={r} />

        {isSection && (
          <p className="mt-4">
            <Link href={`/dam/${r.mint}?built=${r.id}`} className={buttonStyles({ variant: "secondary" })}>
              Watch this log being set on the dam
            </Link>
          </p>
        )}
        {r.bigDam && (
          <p className="mt-4 border-l-4 border-river bg-paper-2 px-4 py-3">
            The share for The Big DAM has its own receipt there.{" "}
            <Link href={`/dam/${r.bigDam.mint}/receipt/${r.bigDam.receiptId}`} className="font-semibold text-river-deep underline underline-offset-4">
              Follow it to The Big DAM
            </Link>
          </p>
        )}

        {r.trail.length > 1 && (
          <section className="mt-10" aria-label="How this was funded and what followed">
            <h2 className="text-2xl">{isSection ? "How this section was funded and locked" : "Before and after"}</h2>
            <ol className="mt-4">
              {r.trail.map((t, i) => (
                <li key={t.id} className="relative flex gap-4 pb-5 last:pb-0">
                  {i < r.trail.length - 1 && <span className="absolute top-6 bottom-0 left-[0.6875rem] border-l-[3px] border-dotted border-pine" aria-hidden />}
                  <span className={`tabular relative z-10 grid size-6 shrink-0 place-items-center rounded-full border-2 border-pine text-xs font-bold ${i === index ? "bg-signal" : "bg-surface"}`}>{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    {i === index ? (
                      <span className="font-bold">{t.title} (this receipt)</span>
                    ) : (
                      <Link href={`/dam/${r.mint}/receipt/${t.id}`} className="font-semibold text-river-deep underline underline-offset-4">
                        {t.title}
                      </Link>
                    )}
                    <span className="tabular block text-sm text-muted">
                      {fmtSummary(t.summary, r)}, {utcStamp(t.at)}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>
    </div>
  );
}
