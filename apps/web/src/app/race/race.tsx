"use client";

import Link from "next/link";
import { Beaver } from "@/components/dam/art";
import { SimStamp } from "@/components/dam/bits";
import { fmtQuote, shortMint, useRace, utcStamp } from "@/lib/dam";

export function Race() {
  const race = useRace();
  const data = race.data;
  return (
    <div className="container-page pt-10">
      <header className="grid items-end gap-8 lg:grid-cols-[1fr_auto]">
        <div>
          <h1 className="text-5xl md:text-6xl">The Race</h1>
          <p className="mt-3 max-w-[60ch] text-lg">Which dam locked the most liquidity for good this week. Only LP that a dam deposited itself and then verifiably locked counts.</p>
          {data && (
            <p className="tabular mt-2 font-semibold">
              Week {utcStamp(data.from)} to {utcStamp(data.to)}
            </p>
          )}
        </div>
        <Beaver pose="carry" className="hidden h-40 w-auto lg:block" />
      </header>
      {race.isLoading ? (
        <div className="mt-8 h-64 animate-pulse rounded-lg bg-paper-2" aria-busy />
      ) : race.isError || !data ? (
        <p className="sheet mt-8 p-6">The ranking could not be read: the API did not answer. No result is lost; it is computed from the dams' receipts each time.</p>
      ) : data.boards.length === 0 ? (
        <div className="sheet mt-8 flex flex-wrap items-center gap-6 p-8">
          <Beaver pose="survey" className="h-28 w-auto" />
          <div>
            <h2 className="text-2xl">Nobody has locked LP yet this week</h2>
            <p className="mt-2 max-w-[52ch]">The board fills when a dam's deposit is verified as locked for good. The week began {utcStamp(data.from)}.</p>
          </div>
        </div>
      ) : (
        data.boards.map((board) => (
          <section key={board.quote.mint} className="pt-10" aria-label={`Ranking in ${board.quote.symbol}`}>
            <h2 className="text-2xl">Locked this week, in {board.quote.symbol}</h2>
            <ol className="ledger mt-3 border-y-2 border-pine">
              {board.rows.map((row) => (
                <li key={row.mint}>
                  <Link href={`/dam/${row.mint}?tab=liquidity`} className="group grid grid-cols-[3rem_1fr_auto] items-center gap-x-4 py-3 hover:bg-paper-2">
                    <span className={`display tabular grid size-11 place-items-center rounded-full border-2 border-pine text-xl ${row.rank === 1 ? "bg-signal" : "bg-surface"}`}>{row.rank}</span>
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className="display truncate text-xl group-hover:underline">{row.name ?? row.symbol ?? shortMint(row.mint)}</span>
                        {row.symbol && <span className="tabular text-sm font-semibold text-muted">${row.symbol}</span>}
                        {row.simulated && <SimStamp />}
                      </span>
                      <span className="tabular block text-xs text-muted">{shortMint(row.mint)}</span>
                    </span>
                    <span className="tabular text-right">
                      <span className="display block text-xl">{fmtQuote(row.valueQuote, board.quote, 2)}</span>
                      <span className="block text-xs text-muted">
                        value at deposit, {row.sections} {row.sections === 1 ? "section" : "sections"}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        ))
      )}
      {data && <p className="mt-6 max-w-[80ch] text-sm text-muted">{data.rule}</p>}
    </div>
  );
}
