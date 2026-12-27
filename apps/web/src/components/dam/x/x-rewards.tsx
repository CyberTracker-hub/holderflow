"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api } from "@/lib/api";
import { fmtQuote, utcStamp } from "@/lib/dam";
import { shortAddr, type RewardsDto } from "@/lib/v2";
import type { XToken } from "@/lib/xlayer";
import { OKB, useXRewards } from "@/lib/xv2";

/** A token's optional reward pot on X Layer: off unless it is funded from a source of its own. The tax never pays into it. */
export function XRewards({ token }: { token: XToken }) {
  const client = useQueryClient();
  const rewards = useXRewards(token.address);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: ["x", "v2"] });
  const fund = useMutation({
    mutationFn: () => api<RewardsDto>(`/v1/x/demo/tokens/${token.address}/rewards/fund`, { method: "POST", body: { okb: 1 } }),
    onSuccess: async () => {
      setMessage(null);
      await refresh();
    },
    onError: (e) => setMessage({ tone: "bad", text: e instanceof ApiError ? e.message : "The pot could not be funded." }),
  });
  const claim = useMutation({
    mutationFn: (periodId: string) => api<{ receipt: { id: string; amount: string; repeated: boolean; at: string } }>(`/v1/x/demo/tokens/${token.address}/rewards/claim`, { method: "POST", body: { periodId } }),
    onSuccess: async ({ receipt }) => {
      setMessage({ tone: "ok", text: receipt.repeated ? `Already paid: this claim was settled at ${utcStamp(receipt.at)}. Nothing was paid a second time. Receipt ${receipt.id}.` : `Paid ${fmtQuote(receipt.amount, OKB, 6)} to the simulated wallet. Receipt ${receipt.id}. No transaction exists.` });
      await refresh();
    },
    onError: (e) => setMessage({ tone: "bad", text: e instanceof ApiError ? e.message : "The claim could not be made. Nothing was paid." }),
  });
  if (rewards.isLoading) return <div className="mt-6 h-64 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  if (!rewards.data) return <p className="sheet mt-6 p-6">Rewards could not be read: the API did not answer.</p>;
  const r = rewards.data;
  return (
    <div className="grid gap-5 pt-5">
      <section className="sheet p-5" aria-label="Reward pot">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl">Rewards</h2>
          <span className={`rounded-sm border-2 px-2 text-sm font-bold ${r.enabled ? "border-river-deep text-river-deep" : "border-line text-muted"}`}>{r.enabled ? "On" : "Off"}</span>
        </div>
        {!r.available ? (
          <p className="mt-2 max-w-[66ch]">{r.reason}</p>
        ) : (
          <>
            <p className="mt-2 max-w-[70ch]">Rewards are optional and off by default. A pot is paid for separately: it takes nothing from the token&apos;s tax, from the burn, from the liquidity or from The Big DAM, and turning it on adds no fee to any trade.</p>
            <p className="mt-1 max-w-[70ch] text-sm text-muted">{r.source}</p>
            <dl className="mt-4 grid gap-3 border-y-2 border-pine py-3 sm:grid-cols-3">
              {(
                [
                  ["Funded", r.funded],
                  ["Paid out", r.paid],
                  ["Left in the pot", r.balance],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs font-semibold text-muted">{label}</dt>
                  <dd className="tabular text-lg font-bold">{fmtQuote(value, OKB, 6)}</dd>
                </div>
              ))}
            </dl>
            {r.simulated && (
              <button type="button" onClick={() => fund.mutate()} disabled={fund.isPending} className={`${buttonStyles({ variant: r.enabled ? "secondary" : "primary" })} mt-4 h-auto min-h-11 max-w-full py-2 text-left whitespace-normal`}>
                {fund.isPending ? "Funding" : r.enabled ? "Fund another 1 OKB period" : "Turn on with a simulated pot of 1 OKB"}
              </button>
            )}
          </>
        )}
        {message && (
          <p className={`mt-3 max-w-[70ch] border-l-4 pl-3 font-semibold ${message.tone === "ok" ? "border-river" : "border-bad text-bad"}`} role={message.tone === "ok" ? "status" : "alert"}>
            {message.text}
          </p>
        )}
      </section>

      {r.available && r.enabled && (
        <>
          <section className="sheet p-5" aria-label="Your rewards">
            <h2 className="text-2xl">Your share</h2>
            <p className="tabular mt-1 text-sm text-muted">Simulated wallet {shortAddr(r.you.address)}. Buy the token in the Terminal before a period is settled to hold a counted balance.</p>
            <dl className="mt-3 grid gap-4 sm:grid-cols-3">
              {(
                [
                  ["Earned", r.you.earned],
                  ["Available to claim", r.you.available],
                  ["Paid to you", r.you.paid],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs font-semibold text-muted">{label}</dt>
                  <dd className="tabular text-lg font-bold">{fmtQuote(value, OKB, 6)}</dd>
                </div>
              ))}
            </dl>
          </section>
          {r.periods.map((p) => {
            const paid = r.claims.some((c) => c.periodId === p.id && c.holder === r.you.address);
            return (
              <section key={p.id} className="sheet p-5" aria-label={`Reward ${p.id}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <h2 className="text-xl">
                    {p.id}: {fmtQuote(p.pot, OKB)}
                  </h2>
                  <p className="tabular text-sm text-muted">
                    {p.start.slice(0, 10)} to {p.end.slice(0, 10)}. Balances read {utcStamp(p.snapshotAt)}.
                  </p>
                </div>
                <p className="mt-2 max-w-[72ch] text-sm">{p.rule}</p>
                <p className="mt-1 max-w-[72ch] text-sm text-muted">
                  {p.holders} addresses counted. Left out: {p.excluded.map((e) => e.reason).join(", ") || "none"}. Left over by rounding and kept in the pot: {fmtQuote(p.remainder, OKB, 18)}.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <p className="tabular min-w-0 font-semibold break-words">Your share of this period: {p.yours === null ? "none (no counted balance when it was settled)" : fmtQuote(p.yours, OKB, 6)}</p>
                  {p.yours !== null && BigInt(p.yours) > 0n && (
                    <button type="button" onClick={() => claim.mutate(p.id)} disabled={claim.isPending} className={`${buttonStyles({ size: "sm", variant: paid ? "secondary" : "primary" })} h-auto min-h-9 py-1.5 whitespace-normal`}>
                      {paid ? "Claim again (pays nothing)" : "Claim"}
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
