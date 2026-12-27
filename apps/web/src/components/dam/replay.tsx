"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { fmtQuote, fmtSummary, fmtTokens, utcStamp, type ReplayDto } from "@/lib/dam";
import { usePrefersReducedMotion } from "@/lib/hooks";
import { SimStamp } from "./bits";
import { ResponsiveDam } from "./dam-scene";
import { ReceiptSheet } from "./receipt";

const SCENARIOS = [
  ["NORMAL", "Normal liquidity"],
  ["LOW", "Low liquidity"],
  ["HIGH", "High liquidity"],
  ["EXTREME", "Extreme volatility"],
  ["WAITING_FOR_POOL", "Waiting for pool"],
] as const;
const QUOTE = { symbol: "SOL", decimals: 9 };

/**
 * Replay build: one complete cycle, fee to receipt, on fixed test data. The replay runs in a
 * world of its own on the server, so pressing it again shows the same events (the fingerprint
 * below proves it) and never changes any dam's books.
 */
export function ReplayBuild() {
  const [scenario, setScenario] = useState<(typeof SCENARIOS)[number][0]>("LOW");
  const replay = useQuery({ queryKey: ["dam", "replay", scenario], queryFn: () => api<ReplayDto>(`/v1/dam/replay?scenario=${scenario}`), staleTime: Infinity });
  const reduced = usePrefersReducedMotion();
  const steps = useMemo(() => replay.data?.steps ?? [], [replay.data]);
  // -1: not started. steps.length - 1: finished.
  const [at, setAt] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [openStep, setOpenStep] = useState<number | null>(null);
  const [runs, setRuns] = useState(0);

  useEffect(() => {
    setAt(-1);
    setPlaying(false);
    setOpenStep(null);
  }, [scenario]);

  useEffect(() => {
    if (!playing) return;
    if (at >= steps.length - 1) {
      setPlaying(false);
      return;
    }
    // A step that builds a section is given time for the log to be pulled into place.
    const next = steps[at + 1];
    const timer = setTimeout(() => setAt((i) => i + 1), next?.event.tone === "PERMANENT_SECTION" ? 900 : 650);
    return () => clearTimeout(timer);
  }, [playing, at, steps]);

  const start = () => {
    setRuns((n) => n + 1);
    setOpenStep(null);
    if (reduced) {
      // No motion: show the finished build at once.
      setAt(steps.length - 1);
      return;
    }
    setAt(-1);
    setPlaying(true);
  };
  const current = at >= 0 ? steps[at] : null;
  const sectionsNow = current?.after.sections ?? 0;
  const sectionIds = steps.filter((s) => s.event.tone === "PERMANENT_SECTION" && s.index <= at).map((s) => ({ id: s.event.id, label: "The section built in this replay", href: "#replay-steps" }));
  const fresh = current?.event.tone === "PERMANENT_SECTION" && playing ? current.event.id : null;
  const a = replay.data?.allocation;
  const dam = { quote: QUOTE, decimals: 6, symbol: null };

  return (
    <section aria-label="Replay build">
      <div className="flex flex-wrap items-center gap-2">
        <SimStamp />
        <fieldset className="flex flex-wrap items-center gap-2">
          <legend className="sr-only">Scenario</legend>
          {SCENARIOS.map(([id, label]) => (
            <button key={id} onClick={() => setScenario(id)} aria-pressed={scenario === id} className={`h-10 rounded-md border-2 border-pine px-3.5 text-sm font-semibold ${scenario === id ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2"}`}>
              {label}
            </button>
          ))}
        </fieldset>
      </div>
      {replay.isError ? (
        <p className="sheet mt-4 p-5">The replay could not be loaded: the API did not answer. Nothing was changed anywhere.</p>
      ) : (
        <div className="mt-4 grid gap-6 lg:grid-cols-[1.1fr_1fr]">
          <div>
            <div className="sheet overflow-hidden bg-paper">
              <ResponsiveDam key={`${scenario}-${runs}`} sections={sectionIds} water={current ? Math.min(1, 0.12 + (Number(BigInt(current.after.reservoir) / 10_000_000n) / 100) * 0.05) : 0.08} fresh={fresh} beaver={fresh ? "place" : sectionsNow > 0 ? "wave" : "survey"} title={`Replay: ${sectionsNow} ${sectionsNow === 1 ? "section" : "sections"} built so far`} caption={at < 0 ? "Not started" : `${sectionsNow} ${sectionsNow === 1 ? "section" : "sections"}`} />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button onClick={start} disabled={replay.isLoading || playing} className={buttonStyles({ size: "md" })}>
                Replay build
              </button>
              {playing && (
                <button onClick={() => (setPlaying(false), setAt(steps.length - 1))} className={buttonStyles({ variant: "secondary", size: "md" })}>
                  Skip to the end
                </button>
              )}
              <span className="tabular text-sm text-muted" role="status">
                {replay.isLoading ? "Loading the fixed data" : at < 0 ? `${steps.length} events ready` : `Event ${at + 1} of ${steps.length}`}
              </span>
            </div>
            {a && (
              <dl className="ledger tabular mt-4 border-y-2 border-pine text-sm">
                {(
                  [
                    ["Creator fees in", a.gross],
                    ["To The Big DAM", a.bigDam],
                    ["Buyback budget", a.buyback],
                    ["Liquidity budget", a.liquidity],
                    ["Reservoir", a.reservoir],
                  ] as const
                ).map(([label, v]) => (
                  <div key={label} className="flex justify-between py-1.5">
                    <dt>{label}</dt>
                    <dd className="font-semibold">{fmtQuote(v, QUOTE)}</dd>
                  </div>
                ))}
              </dl>
            )}
            <ul className="mt-3 list-disc pl-5 text-sm text-muted">{replay.data?.assumptions.map((line) => <li key={line}>{line}</li>)}</ul>
            {replay.data && <p className="tabular mt-2 text-xs text-muted">Fingerprint of this replay's events: {replay.data.fingerprint}. It is the same every time.</p>}
          </div>
          <div id="replay-steps">
            <h3 className="text-xl">Events, in order</h3>
            <ol className="ledger mt-3 border-y-2 border-pine">
              {steps.map((s) => {
                const done = s.index <= at;
                return (
                  <li key={s.event.id} className={done ? "" : "opacity-35"}>
                    <button disabled={!done} onClick={() => setOpenStep(openStep === s.index ? null : s.index)} aria-expanded={openStep === s.index} className="flex min-h-12 w-full items-center gap-3 py-1.5 text-left enabled:hover:bg-paper-2">
                      <span className={`tabular grid size-6 shrink-0 place-items-center rounded-full border-2 border-pine text-xs font-bold ${s.index === at ? "bg-signal" : s.event.tone === "WAIT" ? "bg-paper-3" : "bg-surface"}`}>{s.index + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{s.event.title}</span>
                        <span className="tabular block text-xs text-muted">{utcStamp(s.event.at)}</span>
                      </span>
                      <span className="tabular shrink-0 text-sm font-semibold">{fmtSummary(s.event.summary, dam)}</span>
                    </button>
                    {openStep === s.index && (
                      <div className="pb-4">
                        <ReceiptSheet r={s.receipt} links={false} />
                        <p className="tabular mt-2 text-xs text-muted">
                          After this event: {fmtQuote(s.after.buybackSpent, QUOTE)} spent on buybacks, {fmtTokens(s.after.tokensBought, 6)} tokens bought, {fmtTokens(s.after.tokensBurned, 6)} burned, {fmtQuote(s.after.liquidityDeposited, QUOTE)} deposited, {s.after.sections} {s.after.sections === 1 ? "section" : "sections"}.
                        </p>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            <p className="mt-2 text-sm text-muted">Press a finished event to open its receipt.</p>
          </div>
        </div>
      )}
    </section>
  );
}
