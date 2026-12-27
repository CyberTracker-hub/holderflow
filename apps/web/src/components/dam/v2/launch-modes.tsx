"use client";

import { simulateFairLaunch } from "@holderflow/dam/fairLaunch";
import { cn } from "@holderflow/ui/variants";
import { useState } from "react";
import { fmtQuote, fmtTokens } from "@/lib/dam";
import { toUnits } from "@/lib/v2";

export type LaunchMode = "STANDARD" | "REWARDS" | "FAIR";
const MODES: Array<[LaunchMode, string, string]> = [
  ["STANDARD", "Standard", "Today's launch on Pump with the DAM split: 80% of creator fees to the token's own dam, 20% to The Big DAM."],
  ["REWARDS", "Rewards", "The same launch and the same split, plus a reward pot that is funded separately and can be turned on afterwards."],
  ["FAIR", "Fair Launch", "A fixed price, a limit per address and nothing set aside beforehand. A model only: see below."],
];
const SOL = { symbol: "SOL", decimals: 9 };
const DECIMALS = 6;
const SUPPLY = 1_000_000_000n * 10n ** BigInt(DECIMALS);
/** The reference price of the simulation: 1 SOL buys 1,000,000 tokens. */
const TOKENS_PER_SOL = 1_000_000n;

export function ModePicker({ mode, onChange }: { mode: LaunchMode; onChange: (mode: LaunchMode) => void }) {
  return (
    <fieldset className="mt-6">
      <legend className="font-semibold">Kind of launch</legend>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        {MODES.map(([id, label, text]) => (
          <label key={id} className={cn("cursor-pointer rounded-md border-2 border-pine p-3", mode === id ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2")}>
            <input type="radio" name="launch-mode" value={id} checked={mode === id} onChange={() => onChange(id)} className="sr-only" />
            <span className="block font-bold">{label}</span>
            <span className={cn("mt-1 block text-sm", mode === id ? "text-paper" : "text-muted")}>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** What the chosen kind of launch means, worked out as the fields change. Nothing here is sent anywhere. */
export function ModePreview({ mode, firstBuy, onFirstBuy }: { mode: LaunchMode; firstBuy: string; onFirstBuy: (value: string) => void }) {
  const [forSale, setForSale] = useState("800000000");
  const [price, setPrice] = useState("0.000001");
  const [cap, setCap] = useState("4000000");
  const buy = toUnits(firstBuy || "0", 9);
  const tokens = buy === null ? null : (buy * TOKENS_PER_SOL * 10n ** BigInt(DECIMALS)) / 1_000_000_000n;
  const share = tokens === null ? null : Number((tokens * 1_000_000n) / SUPPLY) / 10_000;
  const input = "tabular h-10 w-full rounded-md border-2 border-pine bg-surface px-3";
  const rows: Array<[string, React.ReactNode]> = [
    ["Your first buy", buy === null ? <span className="font-semibold text-bad">Enter an amount in SOL, or leave it empty.</span> : buy === 0n ? "None." : `${firstBuy} SOL, in the same transaction as the launch on a real launch. The simulation does not place it.`],
    ["Your expected holding", tokens === null || tokens === 0n ? "No tokens: nothing is set aside for the creator." : `About ${fmtTokens(tokens.toString(), DECIMALS)} tokens, ${share}% of the supply, at the starting price and before price impact.`],
    ["Migration", "The token starts on Pump's bonding curve. When the curve completes it moves to PumpSwap; until then the liquidity budget waits and nothing is deposited anywhere else."],
    ["Chosen for good", "The token itself, and the fee split once it is made final. Nothing else in this form is permanent."],
  ];
  if (mode === "REWARDS") rows.push(["Reward pot", "Off at launch. It is funded from a source of its own, never from the dam, The Big DAM or creator fees, and adds no fee to any trade. Turn it on from the token's Rewards view."]);

  const fs = toUnits(forSale, DECIMALS), pr = toUnits(price, 9), cp = toUnits(cap, DECIMALS);
  let fair: ReturnType<typeof simulateFairLaunch> | null = null;
  let fairProblem: string | null = null;
  if (mode === "FAIR") {
    if (!fs || !pr || !cp) fairProblem = "The amount for sale, the price and the limit must each be a number above zero.";
    else if (fs > SUPPLY) fairProblem = "More is for sale than the supply of 1,000,000,000 tokens.";
    else {
      // A full book: enough addresses, each asking for twice the limit.
      const needed = Number((fs + cp - 1n) / cp);
      fair = simulateFairLaunch({ forSale: fs, pricePerToken: pr, decimals: DECIMALS, capPerAddress: cp, orders: Array.from({ length: Math.min(needed + 2, 5_000) }, (_, i) => ({ buyer: `buyer-${i}`, tokens: cp * 2n })) });
    }
  }
  return (
    <div className="mt-4">
      <label className="grid max-w-xs gap-1">
        <span className="font-semibold">Your first buy, in SOL (optional)</span>
        <input value={firstBuy} onChange={(e) => onFirstBuy(e.target.value)} inputMode="decimal" placeholder="0" autoComplete="off" className={input} />
      </label>
      <dl className="ledger mt-4 border-y-2 border-pine">
        {rows.map(([k, v]) => (
          <div key={k} className="grid gap-x-6 gap-y-0.5 py-2.5 sm:grid-cols-[13rem_1fr]">
            <dt className="font-bold">{k}</dt>
            <dd className="text-sm">{v}</dd>
          </div>
        ))}
      </dl>
      {mode === "FAIR" && (
        <section className="sheet mt-4 p-4" aria-label="Fair Launch model">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xl">Fair Launch model</h3>
            <span className="rounded-sm border-2 border-signal px-2 text-xs font-extrabold text-[#b8410f]">Simulator, not enforced</span>
          </div>
          <p className="mt-2 text-sm">
            Pump&apos;s programs have no fixed-price sale and no limit per address, so this kind of launch <b>cannot be made today</b>. The launch button below still makes a Standard launch. A limit checked only in a browser is not an enforced limit: anyone can send a transaction without the browser. Real support would need a sale program that holds the tokens and checks every buyer on the chain.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            {(
              [
                ["Tokens for sale", forSale, setForSale],
                ["Price per token, SOL", price, setPrice],
                ["Limit per address, tokens", cap, setCap],
              ] as Array<[string, string, (v: string) => void]>
            ).map(([label, value, set]) => (
              <label key={label} className="grid gap-1">
                <span className="text-sm font-semibold">{label}</span>
                <input value={value} onChange={(e) => set(e.target.value)} inputMode="decimal" autoComplete="off" className={input} />
              </label>
            ))}
          </div>
          {fairProblem ? (
            <p className="mt-3 text-sm font-semibold text-bad" role="alert">{fairProblem}</p>
          ) : (
            fair && (
              <dl className="ledger mt-3 grid text-sm" aria-live="polite">
                {(
                  [
                    ["Set aside for anyone before the sale", "0 tokens"],
                    ["Fewest addresses that can buy it all", fair.minBuyersToSellOut.toLocaleString("en-US")],
                    ["Raised if it sells out", fmtQuote(fair.raised.toString(), SOL)],
                    ["The most one address can spend", fmtQuote(((cp! * pr!) / 10n ** BigInt(DECIMALS)).toString(), SOL)],
                    ["With a full book", `${fair.buyers.toLocaleString("en-US")} addresses filled, ${fmtTokens(fair.unsold.toString(), DECIMALS)} tokens unsold`],
                  ] as Array<[string, string]>
                ).map(([label, value]) => (
                  <div key={label} className="flex items-baseline justify-between gap-3 py-1.5">
                    <dt className="text-muted">{label}</dt>
                    <dd className="tabular text-right font-semibold">{value}</dd>
                  </div>
                ))}
              </dl>
            )
          )}
        </section>
      )}
    </div>
  );
}
