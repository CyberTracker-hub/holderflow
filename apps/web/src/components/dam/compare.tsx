"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { fmtQuote, fmtTokens, type StrategyComparisonDto } from "@/lib/dam";
import { SimStamp } from "./bits";

const QUOTE = { symbol: "SOL", decimals: 9 };

/** Today's Igloo strategy and the cost-aware one, on identical fixed data. Figures only; no promise about any other data. */
export function StrategyCompare() {
  const query = useQuery({ queryKey: ["dam", "compare"], queryFn: () => api<{ items: StrategyComparisonDto[] }>("/v1/dam/compare"), staleTime: Infinity });
  if (query.isError) return <p className="sheet p-5">The comparison could not be loaded: the API did not answer.</p>;
  if (!query.data) return <div className="h-64 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  return (
    <div className="grid gap-10">
      {query.data.items.map((c) => (
        <section key={c.id} aria-label={c.title}>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="text-xl">{c.title}</h3>
            <SimStamp />
          </div>
          <p className="mt-1 text-sm text-muted">{c.description}</p>
          <div className="mt-3 overflow-x-auto">
            <table className="tabular w-full min-w-[46rem] border-y-2 border-pine text-sm">
              <thead>
                <tr className="border-b border-pine text-left">
                  {["Strategy", "Decision", "Orders", "Spent", "Network costs", "Tokens received", "Waited", "Budget unused"].map((h, i) => (
                    <th key={h} scope="col" className={`py-2 font-semibold ${i > 1 ? "text-right" : ""} ${i ? "pl-4" : ""}`}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="ledger">
                {c.runs.map((r) => (
                  <tr key={r.strategy} className={r.strategy === "SPLIT_FOR_COMPARISON" ? "text-muted" : ""}>
                    <th scope="row" className="py-2 text-left font-semibold">
                      {r.label}
                    </th>
                    <td className="py-2 pl-4">{r.decision === "SINGLE" ? "One order" : r.decision === "SPLIT" ? "Split" : "Wait"}</td>
                    <td className="py-2 pl-4 text-right">{r.orders}</td>
                    <td className="py-2 pl-4 text-right">{fmtQuote(r.spent, QUOTE, 4)}</td>
                    <td className="py-2 pl-4 text-right">{fmtQuote(r.fixedCosts, QUOTE, 6)}</td>
                    <td className="py-2 pl-4 text-right font-semibold">{fmtTokens(r.tokens, 6)}</td>
                    <td className="py-2 pl-4 text-right">{r.orders === 0 ? "Still waiting" : `${Math.round(r.waitedMs / 60_000)} min`}</td>
                    <td className="py-2 pl-4 text-right">{fmtQuote(r.unused, QUOTE, 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 max-w-[78ch]">{c.finding}</p>
        </section>
      ))}
    </div>
  );
}
