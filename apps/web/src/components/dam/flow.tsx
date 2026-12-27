"use client";

import { fullAllocation } from "@holderflow/dam/split";
import { flatHalves } from "@holderflow/dam/liquidity";
import { useState } from "react";
import { INK, PAPER, RIVER, SIGNAL, TIMBER, WATER } from "./art";

const SOL = 1_000_000_000n;
const sol = (v: bigint) => `${Number(v / 10_000_000n) / 100} SOL`;

type Node = "fees" | "big" | "own" | "buyback" | "liquidity" | "reservoir";

/**
 * 100 SOL of creator fees, followed down the trail: 100 becomes 80 and 20, and the 80 is divided
 * again. Every station can be pressed. The figures come from the same functions the engine uses.
 */
export function FlowDiagram() {
  const [regime, setRegime] = useState<"LOW" | "NORMAL" | "HIGH" | "EXTREME_VOLATILITY">("NORMAL");
  const [open, setOpen] = useState<Node>("fees");
  const a = fullAllocation(100n * SOL, regime);
  const halves = flatHalves(a.liquidity);
  const pct = (part: bigint) => `${Number((part * 100n) / a.own)}%`;

  const text: Record<Node, { title: string; body: string }> = {
    fees: { title: "100 SOL of creator fees", body: "Creator fees a new DAM launch covers. This is a share of creator fees only: not of trading volume and not of the whole trading fee. Pump pays each receiver directly, so no job here divides the money a second time." },
    big: { title: `${sol(a.bigDam)} to The Big DAM`, body: "20% (2,000 basis points) goes to The Big DAM, the main token's own dam. It is used there the way any dam's fees are, and its page shows what it received from each token." },
    own: { title: `${sol(a.own)} to the token's own dam`, body: "80% (8,000 basis points) stays with the token. Only this part is divided further. The three budgets below always add up to it; a unit left over by rounding goes to the Reservoir." },
    buyback: { title: `${sol(a.buyback)} buyback budget (${pct(a.buyback)} of the dam's share)`, body: "Buys the token: in one order, in several smaller ones, or not yet, depending on what each fresh quote costs. What it buys is burned or stays locked by the seal-or-fracture rule. Budgets are before execution costs, and costs stay in the books." },
    liquidity: { title: `${sol(a.liquidity)} liquidity budget (${pct(a.liquidity)} of the dam's share)`, body: `Becomes liquidity in the token's own pool. In the simplified, fee-free example ${sol(halves.keepQuote)} is kept and ${sol(halves.swapQuote)} is exchanged for the token, then both are deposited. Only after separate proof that the LP tokens are locked for good does the dam get a new section. Until a pool exists, this budget waits.` },
    reservoir: { title: `${sol(a.reservoir)} to the Reservoir (${pct(a.reservoir)} of the dam's share)`, body: "The reserve. It raises the water level on the dam's drawing. Nothing spends it automatically." },
  };

  const Station = ({ id, x, y, w, label, amount, fill = PAPER }: { id: Node; x: number; y: number; w: number; label: string; amount: string; fill?: string }) => (
    <g role="button" tabIndex={0} aria-pressed={open === id} aria-label={`${label}: ${amount}. Show what it means.`} onClick={() => setOpen(id)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(id))} className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-[var(--color-signal)] [&:focus-visible>rect]:stroke-[5px]">
      <rect x={x} y={y} width={w} height="70" rx="4" fill={open === id ? SIGNAL : fill} stroke={INK} strokeWidth="3" />
      <text x={x + w / 2} y={y + 30} textAnchor="middle" fontSize="23" fontWeight="800" fill={INK} fontFamily="var(--font-display)" className="tabular">
        {amount}
      </text>
      <text x={x + w / 2} y={y + 54} textAnchor="middle" fontSize="14.500" fontWeight="600" fill={INK}>
        {label}
      </text>
    </g>
  );
  const trail = { fill: "none", stroke: INK, strokeWidth: 3.5, className: "trail" } as const;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Liquidity level">
        <span className="font-semibold">Market condition</span>
        {(
          [
            ["NORMAL", "Normal liquidity"],
            ["LOW", "Low liquidity"],
            ["HIGH", "High liquidity"],
            ["EXTREME_VOLATILITY", "Extreme volatility"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} onClick={() => setRegime(id)} aria-pressed={regime === id} className={`h-10 rounded-md border-2 border-pine px-3.5 text-sm font-semibold ${regime === id ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2"}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <svg viewBox="0 0 760 330" className="h-auto w-full min-w-[40rem]" role="group" aria-label="How 100 SOL of creator fees is divided">
          {/* the trail */}
          <path d="M380 76v28M380 104H190v24M380 104h190v24" {...trail} />
          <path d="M190 198v28M190 226H110v22M190 226h170v22M190 226h420v0M610 226v22" {...trail} />
          <Station id="fees" x={270} y={6} w={220} label="Creator fees covered" amount="100 SOL" />
          <Station id="own" x={60} y={128} w={260} label="The token's own dam, 80%" amount={sol(a.own)} fill="#ECE6D4" />
          <Station id="big" x={460} y={128} w={220} label="The Big DAM, 20%" amount={sol(a.bigDam)} fill={WATER} />
          <Station id="buyback" x={10} y={248} w={200} label={`Buybacks, ${pct(a.buyback)}`} amount={sol(a.buyback)} fill="#EAD9C6" />
          <Station id="liquidity" x={260} y={248} w={200} label={`Liquidity, ${pct(a.liquidity)}`} amount={sol(a.liquidity)} fill="#ECE6D4" />
          <Station id="reservoir" x={510} y={248} w={200} label={`Reservoir, ${pct(a.reservoir)}`} amount={sol(a.reservoir)} fill={WATER} />
          <circle cx="380" cy="104" r="5" fill={TIMBER} stroke={INK} strokeWidth="2" />
          <circle cx="190" cy="226" r="5" fill={RIVER} stroke={INK} strokeWidth="2" />
        </svg>
      </div>
      <p className="tabular mt-2 text-sm font-semibold">
        {sol(a.buyback)} + {sol(a.liquidity)} + {sol(a.reservoir)} = {sol(a.own)}, and {sol(a.own)} + {sol(a.bigDam)} = 100 SOL.
      </p>
      <div className="sheet mt-4 p-5" aria-live="polite">
        <h3 className="text-xl">{text[open].title}</h3>
        <p className="mt-2 max-w-[70ch]">{text[open].body}</p>
      </div>
    </div>
  );
}
