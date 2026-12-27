"use client";

import { regimeLabel, type LiquidityRegime } from "@holderflow/dam/split";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { SimStamp } from "@/components/dam/bits";
import { ReplayBuild } from "@/components/dam/replay";
import { api } from "@/lib/api";
import { fmtPpmPct, fmtQuote, fmtTokens } from "@/lib/dam";
import { toUnits } from "@/lib/v2";

interface SimResult {
  creatorFees: string;
  own: string;
  bigDam: string;
  regime: string | null;
  regimeReason: string;
  buyback: string;
  liquidity: string;
  reservoir: string;
  referenceImpactPpm: number | null;
  plan: { decision: "SINGLE" | "SPLIT" | "WAIT"; orders: string[]; tokens: string; tradeFees: string; networkFees: string; unused: string; reason: string };
  liquidityStatus: "WAITING_FOR_POOL" | "READY" | "NOTHING_TO_ADD";
  reconciles: boolean;
  note: string;
}

const SOL = { symbol: "SOL", decimals: 9 };
const field = "tabular h-11 w-full rounded-md border-2 border-pine bg-surface px-3";

/** Market Simulator: from trading volume to creator fees to both levels of the split. It reads no balance and places no order. */
export function MarketSimulator() {
  const [volume, setVolume] = useState("10000");
  const [fee, setFee] = useState("1");
  const [depth, setDepth] = useState("13000");
  const [noPool, setNoPool] = useState(false);
  const [volatility, setVolatility] = useState("0.8");
  const [tradeFee, setTradeFee] = useState("0.25");
  const [networkFee, setNetworkFee] = useState("0.000005");
  const [force, setForce] = useState<"" | LiquidityRegime>("");
  const v = toUnits(volume, 9);
  const d = toUnits(depth, 9);
  const n = toUnits(networkFee, 9);
  const feeBps = Math.round(Number(fee) * 100);
  const volPpm = Math.round(Number(volatility) * 10_000);
  const tradeBps = Math.round(Number(tradeFee) * 100);
  const problem = v === null ? "Volume must be an amount in SOL." : !Number.isFinite(feeBps) || feeBps < 0 || feeBps > 1_000 ? "The creator fee must be between 0% and 10% of volume." : !noPool && (d === null || d === 0n) ? "Pool depth must be an amount in SOL, or choose that there is no pool yet." : !Number.isFinite(volPpm) || volPpm < 0 || volPpm > 1_000_000 ? "Volatility must be between 0% and 100%." : !Number.isFinite(tradeBps) || tradeBps < 0 || tradeBps > 1_000 ? "The trading fee must be between 0% and 10%." : n === null ? "The network fee must be an amount in SOL." : null;
  const body = problem ? null : { volume: v!.toString(), creatorFeeBps: feeBps, poolQuote: noPool ? null : d!.toString(), volatilityPpm: volPpm, tradeFeeBps: tradeBps, networkFee: n!.toString(), ...(force ? { forceRegime: force } : {}) };
  const result = useQuery({ queryKey: ["dam", "v2", "simulate", body], queryFn: () => api<SimResult>("/v1/dam/simulate/market", { method: "POST", body }), enabled: body !== null, placeholderData: (previous) => previous });
  const r = result.data;
  const input = (label: string, value: string, set: (v: string) => void, hint: string, disabled = false) => (
    <label className="grid gap-1.5">
      <span className="text-sm font-semibold">{label}</span>
      <input value={value} onChange={(e) => set(e.target.value)} inputMode="decimal" autoComplete="off" disabled={disabled} className={`${field} disabled:opacity-50`} />
      <span className="text-xs text-muted">{hint}</span>
    </label>
  );
  return (
    <div className="container-page pt-10">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-5xl">Market Simulator</h1>
        <SimStamp />
      </div>
      <p className="mt-3 max-w-[68ch] text-lg">Change the market and see what a dam would do with the creator fees it produces. A simulation in a pool of its own: it reads no balance and places no order.</p>

      <div className="mt-6 grid items-start gap-5 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <form className="sheet grid gap-4 p-5" onSubmit={(e) => e.preventDefault()} aria-label="Market">
          {input("Trading volume, SOL", volume, setVolume, "In the period being simulated.")}
          {input("Creator fee, % of volume", fee, setFee, "An assumption unless you read it from the venue. The 80/20 split applies to this fee only, not to the volume.")}
          {input("Pool depth, SOL", depth, setDepth, "The SOL side of the token's pool.", noPool)}
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={noPool} onChange={(e) => setNoPool(e.target.checked)} className="size-5 accent-[#192E27]" />
            The token has no pool yet
          </label>
          {input("Volatility, %", volatility, setVolatility, "Over the measurement window. 5% or more, three times in a row, is extreme.")}
          {input("Trading fee of the pool, %", tradeFee, setTradeFee, "Inside the price of every order.")}
          {input("Network fee per order, SOL", networkFee, setNetworkFee, "Paid on top, once per order.")}
          <label className="grid gap-1.5">
            <span className="text-sm font-semibold">Market condition</span>
            <select value={force} onChange={(e) => setForce(e.target.value as "" | LiquidityRegime)} className={field}>
              <option value="">Measured from the inputs above</option>
              <option value="LOW">Low liquidity (25 / 65 / 10)</option>
              <option value="NORMAL">Normal liquidity (50 / 40 / 10)</option>
              <option value="HIGH">High liquidity (70 / 20 / 10)</option>
              <option value="EXTREME_VOLATILITY">Extreme volatility (15 / 15 / 70)</option>
            </select>
          </label>
        </form>

        <section className="sheet min-w-0 p-5" aria-label="Result" aria-live="polite">
          {problem ? (
            <p className="font-semibold text-bad" role="alert">
              {problem}
            </p>
          ) : !r ? (
            <p className="text-muted">{result.isError ? "The simulation could not be run: the API did not answer." : "Calculating"}</p>
          ) : (
            <>
              <h2 className="text-2xl">From volume to the dam</h2>
              <ol className="ledger mt-3 grid text-sm">
                {(
                  [
                    ["Trading volume", fmtQuote(v!.toString(), SOL, 4), "What was traded."],
                    [`Creator fees, ${fee}% of volume`, fmtQuote(r.creatorFees, SOL, 6), "The only amount the split applies to."],
                    ["To the token's own dam, 80%", fmtQuote(r.own, SOL, 6), "Divided again below."],
                    ["To The Big DAM, 20%", fmtQuote(r.bigDam, SOL, 6), "Booked on The Big DAM's own books, never on this token's."],
                  ] as Array<[string, string, string]>
                ).map(([label, value, note]) => (
                  <li key={label} className="grid gap-x-4 py-2 sm:grid-cols-[1fr_auto]">
                    <span>
                      <b>{label}</b>
                      <span className="block text-muted">{note}</span>
                    </span>
                    <span className="tabular text-base font-bold sm:text-right">{value}</span>
                  </li>
                ))}
              </ol>

              <h3 className="mt-5 text-xl">Market condition: {r.regime ? regimeLabel(r.regime as LiquidityRegime) : "waiting"}</h3>
              <p className="mt-1 text-sm">
                {r.regimeReason} {r.referenceImpactPpm !== null && <span className="tabular">A 4 SOL reference order moves this pool {fmtPpmPct(r.referenceImpactPpm)}.</span>}
              </p>
              <dl className="mt-3 grid grid-cols-3 gap-3 border-y-2 border-pine py-3">
                {(
                  [
                    ["Buyback budget", r.buyback],
                    ["Liquidity budget", r.liquidity],
                    ["Reservoir", r.reservoir],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-xs font-semibold text-muted">{label}</dt>
                    <dd className="tabular text-lg font-bold">{fmtQuote(value, SOL, 4)}</dd>
                  </div>
                ))}
              </dl>
              <p className="tabular mt-2 text-sm text-muted">
                {r.reconciles ? "Checked: the three budgets add up to the dam's share, and the dam's share and The Big DAM's add up to the creator fees, to the last unit." : "The figures do not add up. That is a fault in the simulator."}
              </p>

              <h3 className="mt-5 text-xl">What the buyback budget would do</h3>
              <p className="mt-1">
                <b>{r.plan.decision === "SINGLE" ? "Buy in one order." : r.plan.decision === "SPLIT" ? `Buy in ${r.plan.orders.length} orders.` : "Wait."}</b> {r.plan.reason}
              </p>
              {r.plan.decision !== "WAIT" && (
                <dl className="ledger mt-2 grid text-sm">
                  {(
                    [
                      ["Each order", fmtQuote(r.plan.orders[0] ?? "0", SOL, 4)],
                      ["Tokens expected", fmtTokens(r.plan.tokens, 6)],
                      ["Trading fees, inside the price", fmtQuote(r.plan.tradeFees, SOL, 6)],
                      ["Network fees, on top", fmtQuote(r.plan.networkFees, SOL, 6)],
                      ["Budget left unused", fmtQuote(r.plan.unused, SOL, 9)],
                    ] as Array<[string, string]>
                  ).map(([label, value]) => (
                    <div key={label} className="flex items-baseline justify-between gap-3 py-1.5">
                      <dt className="text-muted">{label}</dt>
                      <dd className="tabular font-semibold">{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <p className="mt-3 text-sm">
                <b>Liquidity budget: </b>
                {r.liquidityStatus === "WAITING_FOR_POOL" ? "waits for a verified pool. Nothing is deposited anywhere else." : r.liquidityStatus === "READY" ? "would be exchanged and deposited in the token's own pool, from what the pool looks like at that moment, and then locked." : "there is none."}
              </p>
              <p className="mt-3 text-xs text-muted">{r.note}</p>
            </>
          )}
        </section>
      </div>

      <section className="pt-12" aria-labelledby="h-replay">
        <h2 id="h-replay" className="text-3xl">
          Replay a whole cycle
        </h2>
        <p className="mt-2 mb-6 max-w-[70ch] text-muted">100 SOL of creator fees through each market condition, on fixed test data, with every receipt. The replay runs in a world of its own: pressing it again books nothing anywhere and shows the same events.</p>
        <ReplayBuild />
      </section>
    </div>
  );
}
