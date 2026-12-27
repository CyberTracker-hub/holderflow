"use client";

import { Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { TokenMark } from "@/components/campaigns";
import { blockReason, fmtUsdShort, isPumpCoin, type PairOption, type PairsResponse } from "@/lib/pairs";

/** A token's logo from the market-data service, or its first letters when there is none or it does not load. */
function PairLogo({ symbol, imageUrl, size }: { symbol: string; imageUrl: string | null; size: number }) {
  const [failed, setFailed] = useState(false);
  if (!imageUrl || failed || !imageUrl.startsWith("https://")) return <TokenMark symbol={symbol.replace(/^\$/, "")} size={size} />;
  return <img src={imageUrl} alt="" width={size} height={size} onError={() => setFailed(true)} className="shrink-0 rounded-full border border-line object-cover" style={{ width: size, height: size }} loading="lazy" referrerPolicy="no-referrer" />;
}

type Tab = "all" | "pump" | "other";
const TABS: Array<[Tab, string]> = [
  ["all", "All"],
  ["pump", "Pump.fun coins"],
  ["other", "Other tokens"],
];

/** The pair a coin is launched with, as the form shows it: SOL, or a token from the checked list. */
export function PairButton({ pair, onOpen }: { pair: PairOption | null; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} aria-haspopup="dialog" className="flex h-14 w-full items-center gap-3 rounded-[16px] border-2 border-[var(--color-ice-edge)] bg-[#f6fafd] px-4 text-left hover:border-flow focus-visible:border-flow">
      <PairLogo symbol={pair ? pair.symbol : "SOL"} imageUrl={pair?.imageUrl ?? null} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-bold">{pair ? pair.name : "Solana"}</span>
        <span className="tabular block truncate text-xs text-muted">{pair ? `${pair.symbol} · ${pair.mint.slice(0, 4)}…${pair.mint.slice(-4)}` : "SOL · the standard pair"}</span>
      </span>
      <span className="shrink-0 rounded-full bg-sky-dim px-3 py-1 text-sm font-bold text-sky">Change</span>
    </button>
  );
}

/**
 * The pair picker: search by name, symbol or address across the pairs that passed the checks.
 * Pairs that did not pass are found by the same search and shown with the reason, never selectable.
 */
export function PairPicker({ open, onClose, data, selected, onSelect }: { open: boolean; onClose: () => void; data: PairsResponse; selected: string; onSelect: (mint: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<Tab>("all");

  // A native dialog: the browser keeps focus inside it and closes it on Escape.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  const q = query.trim().toLowerCase();
  const matches = (p: { mint: string; symbol: string; name?: string }) => !q || p.symbol.toLowerCase().includes(q) || (p.name ?? "").toLowerCase().includes(q) || p.mint.toLowerCase() === q || (q.length >= 4 && p.mint.toLowerCase().startsWith(q));
  const offered = useMemo(
    () =>
      data.pairs
        .filter((p) => (tab === "all" ? true : tab === "pump" ? isPumpCoin(p.mint) : !isPumpCoin(p.mint)))
        // Most liquid first; pairs without a figure keep the order Pump.fun lists them in, after the rest.
        .map((p, index) => ({ p, index }))
        .sort((a, b) => (b.p.liquidityUsd ?? -1) - (a.p.liquidityUsd ?? -1) || a.index - b.index)
        .map(({ p }) => p),
    [data.pairs, tab],
  );
  const shown = offered.filter(matches);
  // Only a search brings up what is not offered, so that the answer to "where is X?" is on the screen.
  const refused = q ? data.notOffered.filter(matches).slice(0, 8) : [];
  const looksLikeAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(query.trim());
  const pick = (mint: string) => {
    onSelect(mint);
    onClose();
  };

  return (
    <dialog ref={dialog} onClose={onClose} onClick={(e) => e.target === dialog.current && onClose()} aria-labelledby="pair-picker-title" className="m-auto w-[min(92vw,34rem)] rounded-[26px] border-2 border-line bg-surface p-0 text-text backdrop:bg-[#0f2a3a]/45">
      <div className="flex max-h-[min(86vh,44rem)] flex-col">
        <div className="flex items-center justify-between gap-3 px-6 pt-5">
          <h2 id="pair-picker-title" className="display text-2xl">
            Select pair
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid size-9 place-items-center rounded-full text-muted hover:bg-sky-dim hover:text-sky">
            <X className="size-5" />
          </button>
        </div>
        <div className="px-6 pt-4">
          <label className="relative block">
            <span className="sr-only">Search for a pair</span>
            <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted" aria-hidden />
            <input autoFocus type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, symbol or address" className="h-12 w-full rounded-[16px] border-2 border-[var(--color-ice-edge)] bg-[#f6fafd] pr-4 pl-12 text-base placeholder:text-muted/70 focus:border-flow" />
          </label>
          <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Kind of pair">
            {TABS.map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={`rounded-full px-4 py-1.5 text-sm font-bold ${tab === key ? "bg-flow text-white" : "bg-sky-dim text-sky hover:bg-flow-dim"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <ul className="mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-3" aria-label="Pairs">
          {tab !== "pump" && (!q || "solana sol".includes(q)) && <Row name="Solana" symbol="SOL" note="The standard pair" selected={selected === ""} onPick={() => pick("")} />}
          {shown.map((p) => (
            <Row key={p.mint} name={p.name} symbol={p.symbol} mint={p.mint} imageUrl={p.imageUrl ?? null} marketCapUsd={p.marketCapUsd ?? null} liquidityUsd={p.liquidityUsd ?? null} selected={selected === p.mint} onPick={() => pick(p.mint)} />
          ))}
          {refused.map((p) => (
            <li key={p.mint} className="flex items-center gap-3 rounded-[16px] px-3 py-2.5 opacity-70">
              <TokenMark symbol={p.symbol} size={40} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-bold">{p.symbol}</span>
                <span className="block text-xs text-muted">Not offered here: {blockReason(p.reason)}.</span>
              </span>
            </li>
          ))}
          {shown.length === 0 && refused.length === 0 && q && !"solana sol".includes(q) && (
            <li className="px-3 py-6 text-sm text-muted">
              {looksLikeAddress ? "This token is not on Pump.fun's list of pairs. Only pairs from that list can be chosen here for now." : `No pair matches “${query.trim()}”.`}
            </li>
          )}
        </ul>
        <p className="border-t border-line-soft px-6 py-3 text-xs text-muted">
          {data.pairs.length} pairs passed the checks{data.notOffered.length > 0 ? `, ${data.notOffered.length} did not` : ""}.{data.marketSource ? ` Logos, market cap and liquidity (largest pool) are from ${data.marketSource} and can be hours old.` : ""} A coin&apos;s pair is set at creation and cannot be changed.
        </p>
      </div>
    </dialog>
  );
}

function Row({ name, symbol, mint, note, imageUrl = null, marketCapUsd, liquidityUsd, selected, onPick }: { name: string; symbol: string; mint?: string; note?: string; imageUrl?: string | null; marketCapUsd?: number | null; liquidityUsd?: number | null; selected: boolean; onPick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onPick} aria-pressed={selected} className={`flex w-full items-center gap-3 rounded-[16px] px-3 py-2.5 text-left hover:bg-sky-dim focus-visible:bg-sky-dim ${selected ? "bg-sky-dim" : ""}`}>
        <PairLogo symbol={symbol} imageUrl={imageUrl} size={40} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-bold">{name === symbol ? symbol : name}</span>
          <span className="tabular block truncate text-xs text-muted">
            {symbol}
            {mint ? ` · ${mint.slice(0, 4)}…${mint.slice(-4)}` : ""}
            {note ? ` · ${note}` : ""}
          </span>
        </span>
        {mint && (
          <span className="shrink-0 text-right">
            <span className="tabular block font-bold">{fmtUsdShort(marketCapUsd)}</span>
            <span className="tabular block text-xs text-muted">Liquidity · {fmtUsdShort(liquidityUsd)}</span>
          </span>
        )}
      </button>
    </li>
  );
}
