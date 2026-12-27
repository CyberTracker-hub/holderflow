"use client";

import Link from "next/link";
import { Chip } from "@/components/dam/bits";
import { fmtPct, fmtPpmPct, fmtQuote, fmtTokens } from "@/lib/dam";
import type { XToken } from "@/lib/xlayer";
import { OKB, useXIntelligence } from "@/lib/xv2";

const CURVE_TEXT: Record<string, string> = { TRADABLE: "Trading on Flap's curve", DEX: "On the exchange", IN_DUEL: "In a duel on Flap", KILLED: "Closed on Flap", STAGED: "Not opened yet", INVALID: "Not known to Flap" };

/** How deep the token's market is right now, and what its tax has done so far. Every figure is read, none is estimated. */
export function XIntelligence({ token }: { token: XToken }) {
  const data = useXIntelligence(token.address);
  if (data.isLoading) return <div className="mt-6 h-96 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  if (!data.data) return <p className="sheet mt-6 p-6">The figures could not be read: the API did not answer.</p>;
  const i = data.data;
  const h = i.health;
  const unread = <span className="font-normal text-muted">Not read</span>;
  const taxRows: Array<[string, React.ReactNode]> = [
    ["Tax on a buy", fmtPct(i.tax.buyBps)],
    ["Tax on a sell", fmtPct(i.tax.sellBps)],
    ["Flap's own fee, taken first", i.tax.flapFeeBps === null ? (i.simulated ? <span className="font-normal text-muted">Not known in the simulation</span> : unread) : `${fmtPct(i.tax.flapFeeBps)} of the tax`],
    ["Burned so far", i.tax.burnedTokens === null ? unread : `${fmtTokens(i.tax.burnedTokens, 18)} tokens`],
    ["Added as liquidity so far", i.tax.addedAsLiquidity === null ? unread : fmtQuote(i.tax.addedAsLiquidity, OKB, 6)],
    ["Paid to The Big DAM so far", i.tax.paidToBigDam === null ? unread : fmtQuote(i.tax.paidToBigDam, OKB, 6)],
    ["The receiver is The Big DAM", i.tax.receiverIsBigDam === null ? unread : i.tax.receiverIsBigDam ? "Yes" : <b className="text-bad">No: it was changed after the launch</b>],
  ];
  return (
    <div className="grid gap-5 pt-5 lg:grid-cols-2">
      <section className="sheet p-5" aria-label="Liquidity Health Score">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-2xl">Liquidity Health Score</h2>
          {i.curve.status && <Chip tone="water">{CURVE_TEXT[i.curve.status] ?? i.curve.status}</Chip>}
        </div>
        {h.status === "OK" ? (
          <>
            <p className="mt-3 flex items-baseline gap-2">
              <span className="display tabular text-6xl">{h.score}</span>
              <span className="text-lg font-semibold text-muted">of 100</span>
            </p>
            <div className="mt-3 flex h-4 overflow-hidden rounded-sm border-2 border-pine" role="img" aria-label={`Score ${h.score} of 100`}>
              <div className="bg-river" style={{ width: `${h.score}%` }} />
            </div>
            <ul className="ledger mt-4 grid">
              {h.parts.map((part) => (
                <li key={part.name} className="py-2">
                  <p className="flex items-baseline justify-between gap-3 font-semibold">
                    <span>{part.name}</span>
                    <span className="tabular">
                      {part.points} of {part.max}
                    </span>
                  </p>
                  <p className="mt-0.5 text-sm text-muted">{part.explanation}</p>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-sm">{h.reason}</p>
          </>
        ) : (
          <>
            <p className="display mt-3 text-3xl">Insufficient data</p>
            <p className="mt-2 max-w-[56ch]">{h.reason} No score is shown until there is something to score.</p>
          </>
        )}
        <p className="mt-3 text-sm text-muted">{h.disclaimer}</p>
      </section>

      <section className="sheet p-5" aria-label="Market depth">
        <h2 className="text-2xl">Market depth</h2>
        <p className="mt-1 text-sm text-muted">What a buy of each size would do to the price right now. {i.depthSource}</p>
        <table className="tabular mt-3 w-full text-sm">
          <caption className="sr-only">Price impact by order size</caption>
          <thead>
            <tr className="text-left text-muted">
              <th className="py-1.5 font-semibold">Order</th>
              <th className="text-right font-semibold">Price impact</th>
              <th className="text-right font-semibold">Tokens out</th>
            </tr>
          </thead>
          <tbody className="ledger">
            {i.depth.map((row) => (
              <tr key={row.order}>
                <td className="py-1.5">{fmtQuote(row.order, OKB, 2)}</td>
                <td className={`text-right font-semibold ${row.impactPpm !== null && row.impactPpm > 100_000 ? "text-bad" : ""}`}>{row.impactPpm === null ? "No quote" : fmtPpmPct(row.impactPpm)}</td>
                <td className="text-right">{row.expectedOut === null ? "–" : fmtTokens(row.expectedOut, 18)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
          <div>
            <dt className="text-muted">OKB on the curve</dt>
            <dd className="tabular font-semibold">{i.curve.reserve === null ? "Not read" : fmtQuote(i.curve.reserve, OKB, 4)}</dd>
          </div>
          <div>
            <dt className="text-muted">Curve sold</dt>
            <dd className="tabular font-semibold">{i.curve.progressBps === null ? "Not read" : fmtPct(i.curve.progressBps)}</dd>
          </div>
        </dl>
      </section>

      <section className="sheet p-5 lg:col-span-2" aria-label="What the tax has done">
        <h2 className="text-2xl">What the tax has done</h2>
        <p className="mt-1 max-w-[72ch] text-sm text-muted">{i.simulated ? "From the simulated trades made in this demo." : "Asked from the token and its tax processor on X Layer just now. Nothing here is stored or computed by DAM.FUN."}</p>
        <dl className="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-[auto_1fr]">
          {taxRows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="font-semibold">{label}</dt>
              <dd className="tabular font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 max-w-[72ch] text-sm">{i.engine}</p>
        <Link href={`/x/simulator?tax=${i.tax.buyBps / 100}`} className="mt-2 inline-block text-sm font-semibold text-river-deep underline underline-offset-4">
          Work out the tax for a volume of your own
        </Link>
      </section>
    </div>
  );
}
