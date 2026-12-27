"use client";

import { regimeLabel, type LiquidityRegime } from "@holderflow/dam/split";
import Link from "next/link";
import { Chip } from "@/components/dam/bits";
import { fmtPct, fmtPpmPct, fmtQuote, fmtTokens, useDam, utcStamp } from "@/lib/dam";
import { fmtBps, fmtPrice, useIntelligence } from "@/lib/v2";

const minutes = (seconds: number) => (seconds < 90 ? `${seconds} seconds` : seconds < 5_400 ? `${Math.round(seconds / 60)} minutes` : seconds < 172_800 ? `${Math.round(seconds / 3_600)} hours` : `${Math.round(seconds / 86_400)} days`);

/** Why the engine did what it did, with the figures behind it. Every figure can be recomputed from what is shown. */
export function Intelligence({ mint }: { mint: string }) {
  const data = useIntelligence(mint);
  const dam = useDam(mint);
  if (data.isLoading || dam.isLoading) return <div className="mt-6 h-96 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  if (!data.data || !dam.data) return <p className="sheet mt-6 p-6">{(data.error as { status?: number } | null)?.status === 404 ? "There is no dam at this address." : "The figures could not be read: the API did not answer."}</p>;
  const i = data.data;
  const d = dam.data;
  const quote = d.quote;
  const h = i.health;
  return (
    <div className="grid gap-5 pt-5 lg:grid-cols-2">
      <section className="sheet p-5" aria-label="Liquidity Health Score">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-2xl">Liquidity Health Score</h2>
          {i.regime && <Chip tone={i.regime === "EXTREME_VOLATILITY" ? "warn" : "water"}>{regimeLabel(i.regime as LiquidityRegime)}</Chip>}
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
            <p className="mt-3 text-sm">
              {h.reason} {h.ageSeconds !== null && `The newest is ${minutes(h.ageSeconds)} old.`}
              {h.stale && <b> That is older than the {i.limits.windowMinutes} minutes the engine accepts: before it acts, it measures again.</b>}
            </p>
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
                <td className="py-1.5">{fmtQuote(row.order, quote, 0)}</td>
                <td className={`text-right font-semibold ${row.impactPpm !== null && row.impactPpm > i.limits.maxImpactPpm ? "text-bad" : ""}`}>{row.impactPpm === null ? "No pool" : fmtPpmPct(row.impactPpm)}</td>
                <td className="text-right">{row.expectedOut === null ? "–" : fmtTokens(row.expectedOut, d.decimals)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-sm">
          The engine sends no buyback order that would move the price more than <b>{fmtPpmPct(i.limits.maxImpactPpm)}</b>, and splits a budget into at most {i.limits.maxParts} orders.
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
          <div>
            <dt className="text-muted">Volatility, as measured</dt>
            <dd className="tabular font-semibold">{i.volatility.measured ? fmtPpmPct(i.volatility.ppm!) : "Not measured here"}</dd>
          </div>
          <div>
            <dt className="text-muted">Volume, 24 h</dt>
            <dd className="tabular font-semibold">{i.tape ? `${fmtQuote(i.tape.volume24h, quote, 2)} (simulated tape)` : "Not connected"}</dd>
          </div>
        </dl>
      </section>

      <section className="sheet p-5" aria-label="Decisions">
        <h2 className="text-2xl">Why it bought, or waited</h2>
        {i.nextBuyback && (
          <p className="mt-2">
            <b>Next: </b>
            {i.nextBuyback.reason} {i.nextBuyback.nextEvaluationAt && <span className="tabular text-muted">Next look {utcStamp(i.nextBuyback.nextEvaluationAt)}.</span>}
            {BigInt(i.nextBuyback.available) > 0n && <span className="tabular"> Unused buyback budget: {fmtQuote(i.nextBuyback.available, quote)}.</span>}
          </p>
        )}
        {i.waiting.map((w) => (
          <p key={`${w.subject}${w.code}`} className="mt-2 border-l-4 border-warn pl-3 text-sm">
            <b>{w.subject === "LIQUIDITY" ? "Liquidity waits" : w.subject === "BUYBACK" ? "Buyback waits" : "Waiting"}:</b> {w.reason}
          </p>
        ))}
        {i.decisions.length === 0 ? (
          <p className="mt-3 text-muted">No cycle has run for this dam yet, so there is no decision to explain.</p>
        ) : (
          <ol className="ledger mt-3 grid">
            {i.decisions.map((decision) => (
              <li key={`${decision.kind}${decision.at}`} className="py-2">
                <p className="flex flex-wrap items-baseline justify-between gap-x-4">
                  {decision.receiptId ? (
                    <Link href={`/dam/${mint}/receipt/${decision.receiptId}`} className="font-semibold text-river-deep underline underline-offset-4">
                      {decision.title}
                    </Link>
                  ) : (
                    <span className="font-semibold">{decision.title}</span>
                  )}
                  <span className="tabular text-sm text-muted">{utcStamp(decision.at)}</span>
                </p>
                <p className="mt-0.5 text-sm">{decision.reason}</p>
              </li>
            ))}
          </ol>
        )}
        {i.liquidityJob && (
          <p className="mt-3 text-sm">
            <b>Liquidity job:</b> {i.liquidityJob.state.toLowerCase().replace(/_/g, " ")}
            {i.liquidityJob.waiting ? `. ${i.liquidityJob.waiting}` : "."} Tokens bought for liquidity are kept apart from buybacks and are never burned as one.
          </p>
        )}
      </section>

      <section className="sheet p-5" aria-label="Execution analytics">
        <h2 className="text-2xl">Execution analytics</h2>
        {i.execution && i.execution.orders > 0 ? (
          <>
            <p className="mt-1 text-sm text-muted">
              Cycle {i.execution.cycle}, opened in {regimeLabel(i.execution.regime as LiquidityRegime).toLowerCase()}.{" "}
              <Link href={`/explorer?q=${encodeURIComponent(i.execution.cycleId)}`} className="font-semibold text-river-deep underline underline-offset-4">
                Every event of this cycle
              </Link>
            </p>
            <dl className="ledger mt-3 grid text-sm">
              {(
                [
                  ["Orders filled", String(i.execution.orders)],
                  ["Budget executed", `${fmtPct(i.execution.executedBps)} of ${fmtQuote(i.execution.budget, quote)}`],
                  ["Paid for tokens", fmtQuote(i.execution.spent, quote)],
                  ["Network fees and rent", fmtQuote(i.execution.otherCosts, quote, 6)],
                  ["Tokens received", fmtTokens(i.execution.tokens, d.decimals)],
                  ["Total cost per token", fmtPrice(i.execution.costPerTokenE12, d.decimals, quote)],
                  ["Reference price", fmtPrice(i.execution.referenceE12, d.decimals, quote)],
                  ["Against the reference", fmtBps(i.execution.vsReferenceBps)],
                  ["Against the TWAP", fmtBps(i.execution.vsTwapBps)],
                  ["From first order to last", minutes(Math.round(i.execution.durationMs / 1_000))],
                ] as Array<[string, string]>
              ).map(([label, value]) => (
                <div key={label} className="flex items-baseline justify-between gap-3 py-1.5">
                  <dt className="text-muted">{label}</dt>
                  <dd className="tabular text-right font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-sm">
              {i.execution.worseThanReference ? <b>The cycle paid more per token than the reference price. </b> : i.execution.worseThanReference === false ? <b>The cycle paid no more per token than the reference price. </b> : null}
              A positive figure means more was paid than the comparison. {i.execution.referenceRule}
            </p>
          </>
        ) : (
          <p className="mt-2 max-w-[56ch] text-muted">{i.execution ? "The latest cycle has not filled a buyback order yet, so there is nothing to compare." : "No cycle has run for this dam yet."}</p>
        )}
        <p className="mt-4">
          <Link href="/simulator" className="font-semibold text-river-deep underline decoration-2 underline-offset-4">
            Try other market conditions in the simulator
          </Link>
        </p>
      </section>
    </div>
  );
}
