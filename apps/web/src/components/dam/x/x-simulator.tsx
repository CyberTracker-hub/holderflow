"use client";

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { fmtQuote } from "@/lib/dam";
import { toUnits } from "@/lib/v2";
import { OKB, type XTaxSim } from "@/lib/xv2";

const field = "tabular h-11 w-full rounded-md border-2 border-pine bg-surface px-3";

/** Tax calculator: from trading volume to the tax, Flap's fee, and the three parts of the DAM split. It reads no balance and places no order. */
export function XSimulator() {
  const params = useSearchParams();
  const start = Number(params.get("tax"));
  const [volume, setVolume] = useState("1000");
  const [tax, setTax] = useState(Number.isFinite(start) && start > 0 && start <= 10 ? String(start) : "5");
  const [flap, setFlap] = useState("0");
  const v = toUnits(volume, 18);
  const taxBps = Math.round(Number(tax) * 100);
  const flapBps = Math.round(Number(flap) * 100);
  const problem = v === null ? "Volume must be an amount in OKB." : !Number.isFinite(taxBps) || taxBps < 0 || taxBps > 1_000 ? "The tax must be between 0% and 10%." : !Number.isFinite(flapBps) || flapBps < 0 || flapBps > 10_000 ? "Flap's fee must be between 0% and 100% of the tax." : null;
  const body = problem ? null : { volume: v!.toString(), taxBps, flapFeeBps: flapBps };
  const result = useQuery({ queryKey: ["x", "v2", "simulate", body], queryFn: () => api<XTaxSim>("/v1/x/simulate", { method: "POST", body }), enabled: body !== null, placeholderData: (previous) => previous });
  const r = result.data;
  const input = (label: string, value: string, set: (v: string) => void, hint: string) => (
    <label className="grid gap-1.5">
      <span className="text-sm font-semibold">{label}</span>
      <input value={value} onChange={(e) => set(e.target.value)} inputMode="decimal" autoComplete="off" className={field} />
      <span className="text-xs text-muted">{hint}</span>
    </label>
  );
  const left = r ? BigInt(r.tax) - BigInt(r.flapFee) : 0n;
  const share = (part: string) => (left > 0n ? Number((BigInt(part) * 1_000n) / left) / 10 : 0);
  const parts: Array<[string, string, string, string]> = r
    ? [
        ["Burned", r.burn, "bg-timber", "That share of the tax is burned."],
        ["Liquidity, for good", r.liquidity, "bg-river", "Added to the token's pool. The LP tokens go to the dead address."],
        ["The Big DAM", r.bigDam, "bg-signal", "Paid to The Big DAM, a vault. Half buys DAM.FUN's main token and burns it; half is set aside for that token's liquidity."],
      ]
    : [];
  return (
    <div className="container-page pt-10">
      <h1 className="text-5xl">Tax calculator</h1>
      <p className="mt-3 max-w-[68ch] text-lg">Follow a token&apos;s tax from trading volume to the three places it ends up. A calculation only: it reads no balance and places no order.</p>
      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <section className="sheet grid gap-4 p-5" aria-label="Inputs">
          {input("Trading volume, in OKB", volume, setVolume, "Buys and sells together, over any period you like.")}
          {input("The token's tax, in percent", tax, setTax, "Set at launch: 1%, 3%, 5% or 10% on a DAM launch.")}
          {input("Flap's own fee, in percent of the tax", flap, setFlap, "Flap sets this and can change it. A token's page shows the figure in force for that token.")}
          {problem && <p className="font-semibold text-bad" role="alert">{problem}</p>}
        </section>
        <section className="sheet p-5" aria-label="Result" aria-live="polite">
          <h2 className="text-2xl">Where it goes</h2>
          {!r ? (
            <p className="mt-2 text-muted">{problem ? "Correct the input to see a result." : result.isError ? "The calculation could not be made: the API did not answer." : "Calculating"}</p>
          ) : (
            <>
              <dl className="mt-3 grid gap-3 border-y-2 border-pine py-3 sm:grid-cols-3">
                <div>
                  <dt className="text-xs font-semibold text-muted">Tax collected</dt>
                  <dd className="tabular text-lg font-bold">{fmtQuote(r.tax, OKB, 6)}</dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold text-muted">Flap&apos;s fee, taken first</dt>
                  <dd className="tabular text-lg font-bold">{fmtQuote(r.flapFee, OKB, 6)}</dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold text-muted">Left for the split</dt>
                  <dd className="tabular text-lg font-bold">{fmtQuote(left.toString(), OKB, 6)}</dd>
                </div>
              </dl>
              {left > 0n && (
                <div className="mt-4 flex h-8 overflow-hidden rounded-md border-2 border-pine" role="img" aria-label={parts.map(([label, amount]) => `${label} ${fmtQuote(amount, OKB, 6)}`).join(", ")}>
                  {parts.map(([label, amount, tone]) => (
                    <div key={label} className={tone} style={{ width: `${share(amount)}%` }} />
                  ))}
                </div>
              )}
              <ul className="ledger mt-3 grid">
                {parts.map(([label, amount, tone, text]) => (
                  <li key={label} className="flex flex-wrap items-baseline justify-between gap-x-6 py-2">
                    <span className="flex items-center gap-2 font-semibold">
                      <span aria-hidden className={`inline-block size-3 rounded-sm border border-pine ${tone}`} />
                      {label}
                    </span>
                    <span className="tabular font-bold">{fmtQuote(amount, OKB, 6)}</span>
                    <span className="w-full text-sm text-muted">{text}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-sm font-semibold">{r.reconciles ? "The three parts and Flap's fee add up to the tax exactly." : "The parts do not add up to the tax. That is an error in the calculation."}</p>
              <p className="mt-1 text-sm text-muted">{r.note} The split itself is carried out by Flap&apos;s contracts on their own schedule; this page only does the arithmetic.</p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
