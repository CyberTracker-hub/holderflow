"use client";

import { buttonStyles, cn } from "@holderflow/ui/variants";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { INK, RIVER, SIGNAL, TIMBER, WATER } from "@/components/dam/art";
import { Tabs } from "@/components/dam/bits";
import { ApiError, api } from "@/lib/api";
import { ago, fmtPct, fmtPpmPct, fmtQuote, fmtSummary, fmtTokens, useActivity, useDam, utcStamp } from "@/lib/dam";
import { useNow } from "@/lib/hooks";
import { fmtChange, fmtPrice, priceNumber, shortAddr, toUnits, useHolders, useMarket, useTrades, type FillDto, type MarketDto, type QuoteDto } from "@/lib/v2";

const INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
type Available = Extract<MarketDto, { available: true }>;

/** The address carries the interval, the chart type and the tab, so a link or a reload shows the same thing. */
export function useParam<T extends string>(key: string, allowed: readonly T[], fallback: T): [T, (value: T) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = params.get(key);
  const value = allowed.includes(raw as T) ? (raw as T) : fallback;
  const set = (next: T) => {
    const query = new URLSearchParams(params.toString());
    if (next === fallback) query.delete(key);
    else query.set(key, next);
    router.replace(`${pathname}?${query.toString()}`, { scroll: false });
  };
  return [value, set];
}

/** One drawing for wide screens and one for a phone: fewer periods and the same text size, so the figures stay readable. */
export function Chart({ market, kind, compact = false, className }: { market: Available; kind: "line" | "candles"; compact?: boolean; className?: string }) {
  const W = compact ? 420 : 960, H = compact ? 300 : 360, PAD = { l: 6, r: compact ? 92 : 104, t: 14, b: 62 };
  /** The price of a token with a large supply has many digits. The axis is given the room its longest figure needs. */
  const roomFor = (labels: string[]) => Math.max(PAD.r, 14 + Math.max(...labels.map((l) => l.length)) * 7.4);
  /** Four significant digits, written out: never in exponent form. */
  const axis = (n: number) => (n <= 0 ? "0" : n >= 1 ? n.toLocaleString("en-US", { maximumFractionDigits: 3 }) : n.toFixed(Math.min(12, 3 - Math.floor(Math.log10(n)))));
  const candles = compact ? market.candles.slice(-72) : market.candles;
  const num = (v: string) => priceNumber(v, market.decimals, market.quote.decimals);
  const view = useMemo(() => {
    const highs = candles.map((c) => num(c.h));
    const lows = candles.map((c) => num(c.l));
    const max = Math.max(...highs), min = Math.min(...lows);
    const span = max - min || max || 1;
    const volumes = candles.map((c) => Number(BigInt(c.v)));
    return { max: max + span * 0.06, min: min - span * 0.06, maxVolume: Math.max(...volumes, 1), volumes };
  }, [candles]);
  if (candles.length < 2) return <p className={cn("p-8 text-center text-muted", className)}>Not enough history for this interval yet.</p>;
  const fractions = compact ? [0.1, 0.5, 0.9] : [0, 0.25, 0.5, 0.75, 1];
  PAD.r = roomFor(fractions.map((f) => axis(view.min + (view.max - view.min) * f)));
  const plotW = W - PAD.l - PAD.r, plotH = H - PAD.t - PAD.b;
  const step = plotW / candles.length;
  const x = (i: number) => PAD.l + step * (i + 0.5);
  const y = (price: number) => PAD.t + plotH * (1 - (price - view.min) / (view.max - view.min));
  const last = candles.at(-1)!;
  const up = num(last.c) >= num(candles[0]!.o);
  const migratedAt = market.migration.migratedAt;
  const crossing = migratedAt ? candles.findIndex((c) => c.t >= migratedAt) : -1;
  const ticks = fractions.map((f) => view.min + (view.max - view.min) * f);
  const labelEvery = Math.ceil(candles.length / (compact ? 3 : 6));
  const timeLabel = (iso: string) => (market.interval === "1d" || market.interval === "4h" ? iso.slice(5, 10) : iso.slice(11, 16));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={cn("h-auto w-full", className)} role="img" aria-label={`Price of ${market.symbol ? `$${market.symbol}` : "the token"} in ${market.quote.symbol}, ${market.interval} ${kind === "line" ? "line" : "candles"}, ${candles.length} periods. Last ${fmtPrice(last.c, market.decimals, market.quote)}.`}>
      {ticks.map((price) => (
        <g key={price}>
          <path d={`M${PAD.l} ${y(price)}H${W - PAD.r}`} stroke={INK} strokeWidth="1" opacity=".12" />
          <text x={W - PAD.r + 8} y={y(price) + 4} fontSize="12" fill={INK} opacity=".75" className="tabular">
            {axis(price)}
          </text>
        </g>
      ))}
      {/* volume, drawn under the price */}
      {candles.map((c, i) => {
        const h = (view.volumes[i]! / view.maxVolume) * 34;
        return <rect key={`v${c.t}`} x={x(i) - Math.max(step * 0.32, 0.6)} y={H - PAD.b + 40 - h} width={Math.max(step * 0.64, 1.2)} height={h} fill={WATER} stroke={RIVER} strokeWidth=".5" />;
      })}
      {crossing > 0 && (
        <g>
          <path d={`M${x(crossing) - step / 2} ${PAD.t}V${H - PAD.b + 40}`} stroke={SIGNAL} strokeWidth="2" strokeDasharray="6 5" />
          <text x={x(crossing) - step / 2 + 6} y={PAD.t + 12} fontSize="12" fontWeight="650" fill={INK}>
            Migrated to {market.migration.venueAfter}
          </text>
        </g>
      )}
      {kind === "line" ? (
        <path d={candles.map((c, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(num(c.c)).toFixed(1)}`).join("")} fill="none" stroke={up ? RIVER : TIMBER} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
      ) : (
        candles.map((c, i) => {
          const rising = num(c.c) >= num(c.o);
          const top = y(Math.max(num(c.o), num(c.c))), bottom = y(Math.min(num(c.o), num(c.c)));
          return (
            <g key={c.t}>
              <path d={`M${x(i)} ${y(num(c.h))}V${y(num(c.l))}`} stroke={INK} strokeWidth="1" />
              <rect x={x(i) - Math.max(step * 0.32, 0.6)} y={top} width={Math.max(step * 0.64, 1.2)} height={Math.max(bottom - top, 1)} fill={rising ? RIVER : TIMBER} stroke={INK} strokeWidth=".6" />
            </g>
          );
        })
      )}
      {candles.map((c, i) => (i % labelEvery === 0 ? <text key={`t${c.t}`} x={x(i)} y={H - 6} fontSize="12" textAnchor="middle" fill={INK} opacity=".75" className="tabular">{timeLabel(c.t)}</text> : null))}
    </svg>
  );
}

export function Stat({ label, value, tone, className }: { label: string; value: string; tone?: "up" | "down"; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="truncate text-xs font-semibold text-muted">{label}</dt>
      <dd className={cn("tabular truncate text-base font-bold", tone === "up" && "text-river-deep", tone === "down" && "text-bad")}>{value}</dd>
    </div>
  );
}

function TradePanel({ market }: { market: Available }) {
  const client = useQueryClient();
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState(100);
  const [quote, setQuote] = useState<QuoteDto | null>(null);
  const [fill, setFill] = useState<FillDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(1_000);
  const symbol = market.symbol ? `$${market.symbol}` : "tokens";
  const inDecimals = side === "BUY" ? market.quote.decimals : market.decimals;
  const units = toUnits(amount, inDecimals);
  const invalid = amount.trim() !== "" && (units === null || units === 0n);
  const reset = () => {
    setQuote(null);
    setFill(null);
    setError(null);
  };
  const preview = useMutation({
    mutationFn: () => api<QuoteDto>(`/v1/dam/tokens/${market.mint}/quote`, { method: "POST", body: { side, amount: units!.toString(), slippageBps: slippage } }),
    onSuccess: (q) => {
      setQuote(q);
      setFill(null);
      setError(null);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : "The quote could not be fetched."),
  });
  const confirm = useMutation({
    mutationFn: () => api<FillDto>("/v1/dam/demo/trade", { method: "POST", body: { quoteId: quote!.quoteId } }),
    onSuccess: async (f) => {
      setFill(f);
      setQuote(null);
      await client.invalidateQueries({ queryKey: ["dam", "v2"] });
    },
    onError: (e) => {
      setError(e instanceof ApiError ? e.message : "The order could not be placed. Nothing was traded.");
      setQuote(null);
    },
  });
  const secondsLeft = quote ? Math.max(0, Math.ceil((Date.parse(quote.expiresAt) - now) / 1_000)) : 0;
  const expired = quote !== null && secondsLeft === 0;
  const out = (v: string) => (side === "BUY" ? `${fmtTokens(v, market.decimals)} ${symbol}` : fmtQuote(v, market.quote));
  const rows: Array<[string, string]> = quote
    ? [
        ["You pay", side === "BUY" ? fmtQuote(quote.input, market.quote) : `${fmtTokens(quote.input, market.decimals)} ${symbol}`],
        ["You receive, expected", out(quote.expectedOut)],
        ["Minimum received", out(quote.minOut)],
        ["Price impact", fmtPpmPct(quote.impactPpm)],
        ["Slippage allowed", fmtPct(quote.slippageBps)],
        ["Trading fee, inside the price", fmtQuote(quote.tradeFee, market.quote, 6)],
        ["Network fee", fmtQuote(quote.networkFee, market.quote, 6)],
        ["Route", quote.venue === "POOL" ? "The token's own pool (simulated)" : "The bonding curve (simulated)"],
      ]
    : [];
  return (
    <section className="sheet p-4" aria-label="Trade">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xl">Trade</h2>
        <span className="rounded-sm border-2 border-signal px-2 text-xs font-extrabold text-[#b8410f]">Simulated wallet</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-1 rounded-md border-2 border-pine p-1" role="group" aria-label="Side">
        {(["BUY", "SELL"] as const).map((s) => (
          <button key={s} type="button" aria-pressed={side === s} onClick={() => { setSide(s); setAmount(""); reset(); }} className={cn("h-10 rounded-sm text-sm font-bold", side === s ? "bg-pine text-paper" : "hover:bg-paper-2")}>
            {s === "BUY" ? "Buy" : "Sell"}
          </button>
        ))}
      </div>
      <label className="mt-3 grid gap-1.5">
        <span className="text-sm font-semibold">{side === "BUY" ? `Amount to spend, in ${market.quote.symbol}` : `Amount to sell, in ${symbol}`}</span>
        <input value={amount} onChange={(e) => { setAmount(e.target.value); reset(); }} inputMode="decimal" placeholder="0" autoComplete="off" aria-invalid={invalid} className="tabular h-11 w-full rounded-md border-2 border-pine bg-surface px-3" />
      </label>
      {invalid && <p className="mt-1 text-sm font-semibold text-bad">Enter an amount as a number, for example 1.5.</p>}
      <fieldset className="mt-3">
        <legend className="text-sm font-semibold">Slippage allowed</legend>
        <div className="mt-1.5 flex gap-2">
          {[50, 100, 300].map((bps) => (
            <button key={bps} type="button" aria-pressed={slippage === bps} onClick={() => { setSlippage(bps); reset(); }} className={cn("tabular h-9 rounded-md border-2 border-pine px-3 text-sm font-semibold", slippage === bps ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2")}>
              {fmtPct(bps)}
            </button>
          ))}
        </div>
      </fieldset>
      {!quote && (
        <button type="button" disabled={!units || units === 0n || preview.isPending} onClick={() => preview.mutate()} className={cn(buttonStyles({ size: "md" }), "mt-4 w-full")}>
          {preview.isPending ? "Fetching a quote" : "Preview the order"}
        </button>
      )}
      {quote && (
        <div className="mt-4" aria-live="polite">
          <dl className="ledger grid text-sm">
            {rows.map(([label, value]) => (
              <div key={label} className="flex items-baseline justify-between gap-3 py-1.5">
                <dt className="text-muted">{label}</dt>
                <dd className="tabular text-right font-semibold">{value}</dd>
              </div>
            ))}
          </dl>
          <p className={cn("tabular mt-2 text-sm font-semibold", expired && "text-bad")} role="status">
            {expired ? "This quote has expired. Preview again for a fresh price." : `Quote fetched ${utcStamp(quote.fetchedAt).slice(11)}. Expires in ${secondsLeft} s.`}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" disabled={expired || confirm.isPending} onClick={() => confirm.mutate()} className={buttonStyles({ size: "md" })}>
              {confirm.isPending ? "Placing" : `Confirm ${side === "BUY" ? "buy" : "sell"}`}
            </button>
            <button type="button" onClick={() => (expired ? preview.mutate() : reset())} className={buttonStyles({ variant: "secondary", size: "md" })}>
              {expired ? "Preview again" : "Cancel"}
            </button>
          </div>
          <p className="mt-2 text-xs text-muted">Nothing is signed: the order is filled in a simulated wallet that exists only in this demo.</p>
        </div>
      )}
      {error && <p className="mt-3 text-sm font-semibold text-bad" role="alert">{error}</p>}
      {fill && (
        <div className="mt-4 border-l-4 border-river pl-3" role="status">
          <p className="font-semibold">Simulated fill: received {out(fill.received)}.</p>
          <p className="mt-1 text-sm text-muted">{fill.note}</p>
          <Link href="/wallet" className="mt-1 inline-block text-sm font-semibold text-river-deep underline underline-offset-4">
            See it in My wallet
          </Link>
        </div>
      )}
    </section>
  );
}

function Unavailable({ reason, mint, live }: { reason: string; mint: string; live: boolean }) {
  return (
    <section className="sheet mt-6 p-6" aria-label="Terminal">
      <h2 className="text-2xl">The terminal has no market data here</h2>
      <p className="mt-2 max-w-[66ch]">{reason}</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Link href={`/dam/${mint}`} className={buttonStyles({ variant: "secondary" })}>
          Open the dam
        </Link>
        {live && (
          <a href={`https://pump.fun/coin/${mint}`} target="_blank" rel="noreferrer noopener" className={buttonStyles({ variant: "secondary" })}>
            Trade on Pump
          </a>
        )}
      </div>
    </section>
  );
}

export function Terminal({ mint }: { mint: string }) {
  const [interval, setStep] = useParam("interval", INTERVALS, "5m");
  const [kind, setKind] = useParam("chart", ["line", "candles"] as const, "candles");
  const [tab, setTab] = useParam("panel", ["trades", "holders", "activity"] as const, "trades");
  const market = useMarket(mint, interval);
  const trades = useTrades(mint);
  const holders = useHolders(mint);
  const dam = useDam(mint);
  const activity = useActivity(mint);
  const now = useNow(30_000);
  if (market.isLoading) return <div className="mt-6 h-96 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  if (!market.data) return <p className="sheet mt-6 p-6">{(market.error as { status?: number } | null)?.status === 404 ? "There is no dam at this address." : "The market could not be read: the API did not answer."}</p>;
  if (!market.data.available) return <Unavailable reason={market.data.reason} mint={mint} live={!market.data.simulated} />;
  const m = market.data;
  const tone = (ppm: number | null) => (ppm === null || ppm === 0 ? undefined : ppm > 0 ? ("up" as const) : ("down" as const));
  return (
    <div className="pt-5">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-y-2 border-pine py-3 sm:grid-cols-4 lg:grid-cols-[1.7fr_repeat(7,minmax(0,1fr))]">
        <Stat label="Price" value={fmtPrice(m.priceE12, m.decimals, m.quote)} />
        <Stat label="5 min" value={fmtChange(m.changePpm.m5)} tone={tone(m.changePpm.m5)} />
        <Stat label="1 hour" value={fmtChange(m.changePpm.h1)} tone={tone(m.changePpm.h1)} />
        <Stat label="4 hours" value={fmtChange(m.changePpm.h4)} tone={tone(m.changePpm.h4)} />
        <Stat label="24 hours" value={fmtChange(m.changePpm.h24)} tone={tone(m.changePpm.h24)} />
        <Stat label="Volume, 24 h" value={fmtQuote(m.volume24h, m.quote, 2)} />
        <Stat label="Liquidity" value={m.liquidity === null ? "On the curve" : fmtQuote(m.liquidity, m.quote, 2)} />
        <Stat label={m.migration.migratedAt ? "Migrated" : "To migration"} value={m.migration.migratedAt ? m.migration.migratedAt.slice(0, 10) : fmtPct(m.migration.progressBps)} />
      </dl>
      <p className="tabular mt-2 text-sm text-muted">
        Market cap {fmtQuote(m.marketCap, m.quote, 2)} (price times the supply that can trade). Fully diluted {fmtQuote(m.fullyDiluted, m.quote, 2)} (price times the whole supply left after burns). {m.changePpm.h24 === null ? "A dash means the token is younger than that period. " : ""}Data as of {utcStamp(m.asOf)}.
      </p>

      <div className="mt-4 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_21rem]">
        <section className="sheet min-w-0 p-3" aria-label="Price chart">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2">
            <div className="flex gap-1" role="group" aria-label="Interval">
              {INTERVALS.map((id) => (
                <button key={id} type="button" aria-pressed={interval === id} onClick={() => setStep(id)} className={cn("tabular h-9 min-w-10 rounded-md px-2 text-sm font-semibold", interval === id ? "bg-pine text-paper" : "hover:bg-paper-2")}>
                  {id}
                </button>
              ))}
            </div>
            <div className="flex gap-1" role="group" aria-label="Chart type">
              {(["candles", "line"] as const).map((id) => (
                <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)} className={cn("h-9 rounded-md px-3 text-sm font-semibold", kind === id ? "bg-pine text-paper" : "hover:bg-paper-2")}>
                  {id === "candles" ? "Candles" : "Line"}
                </button>
              ))}
            </div>
          </div>
          <Chart market={m} kind={kind} compact className="block sm:hidden" />
          <Chart market={m} kind={kind} className="hidden sm:block" />
          <p className="px-1 pt-1 text-xs text-muted">{m.note}</p>
        </section>
        <TradePanel market={m} />
      </div>

      <div className="mt-6">
        <Tabs tabs={[["trades", "Trades"], ["holders", "Holders"], ["activity", "DAM activity"]] as const} value={tab} onChange={setTab} label="Market detail" />
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="sheet rounded-t-none border-t-0 p-4">
          {tab === "trades" &&
            (trades.data?.items.length ? (
              <div className="overflow-x-auto">
                <table className="tabular w-full text-sm sm:min-w-[34rem]">
                  <caption className="sr-only">The 50 most recent trades, newest first</caption>
                  <thead>
                    <tr className="text-left text-muted">
                      <th className="py-1.5 font-semibold">Time</th>
                      <th className="font-semibold">Side</th>
                      <th className="text-right font-semibold">{m.quote.symbol}</th>
                      <th className="text-right font-semibold">Tokens</th>
                      <th className="text-right font-semibold">Price</th>
                      <th className="hidden pl-4 font-semibold sm:table-cell">Trader</th>
                    </tr>
                  </thead>
                  <tbody className="ledger">
                    {trades.data.items.map((t) => (
                      <tr key={t.id}>
                        <td className="py-1.5">{ago(t.at, now)}</td>
                        <td className={cn("font-bold", t.side === "BUY" ? "text-river-deep" : "text-bad")}>
                          {t.side === "BUY" ? "Buy" : "Sell"}
                          {t.mine && <span className="ml-1 font-semibold text-pine sm:hidden">(you)</span>}
                        </td>
                        <td className="text-right">{fmtQuote(t.quote, m.quote, 3).replace(` ${m.quote.symbol}`, "")}</td>
                        <td className="text-right">{fmtTokens(t.base, m.decimals)}</td>
                        <td className="text-right">{fmtPrice(t.priceE12, m.decimals, m.quote).replace(` ${m.quote.symbol}`, "")}</td>
                        <td className="hidden pl-4 sm:table-cell">{t.mine ? <b>You (simulated)</b> : shortAddr(t.trader)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-muted">{trades.isLoading ? "Reading trades" : "No trades in the last six hours."}</p>
            ))}
          {tab === "holders" &&
            (holders.data?.available ? (
              <div>
                <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-3">
                  <Stat label="Top 10 holders together" value={fmtPct(holders.data.top10ShareBps)} />
                  <Stat label="Creator holds" value={holders.data.creator ? `${fmtPct(holders.data.creator.shareBps)} (${fmtTokens(holders.data.creator.balance, m.decimals)})` : "Unknown"} />
                  <Stat label="Addresses" value={String(holders.data.holders)} />
                </dl>
                <p className="mt-3 max-w-[80ch] text-sm text-muted">{holders.data.rule}</p>
                <ul className="mt-1 max-w-[80ch] list-disc pl-5 text-sm text-muted">
                  {holders.data.excluded.map((e) => (
                    <li key={e.label}>
                      <b>{e.label}:</b> {e.reason}
                    </li>
                  ))}
                </ul>
                <div className="mt-3 overflow-x-auto">
                  <table className="tabular w-full text-sm">
                    <caption className="sr-only">The 20 largest holders</caption>
                    <thead>
                      <tr className="text-left text-muted">
                        <th className="py-1.5 font-semibold">#</th>
                        <th className="font-semibold">Address</th>
                        <th className="text-right font-semibold">Tokens</th>
                        <th className="text-right font-semibold">Share</th>
                      </tr>
                    </thead>
                    <tbody className="ledger">
                      {holders.data.items.map((h, i) => (
                        <tr key={h.address}>
                          <td className="py-1.5">{i + 1}</td>
                          <td>
                            {shortAddr(h.address)} {h.label && <span className="ml-1 rounded-sm border border-line px-1.5 text-xs font-semibold text-muted">{h.label}</span>}
                            {h.you && <b className="ml-1">You (simulated)</b>}
                          </td>
                          <td className="text-right">{fmtTokens(h.balance, m.decimals)}</td>
                          <td className="text-right">{h.shareBps === null ? "left out" : fmtPct(h.shareBps)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-xs text-muted">{holders.data.note}</p>
              </div>
            ) : (
              <p className="text-muted">{holders.isLoading ? "Reading holders" : (holders.data?.reason ?? "The holders could not be read.")}</p>
            ))}
          {tab === "activity" &&
            (activity.data?.items.length && dam.data ? (
              <ul className="ledger grid">
                {activity.data.items.slice(0, 20).map((e) => (
                  <li key={e.id}>
                    <Link href={`/dam/${mint}/receipt/${e.id}`} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 hover:bg-paper-2">
                      <span className="font-semibold">{e.title}</span>
                      <span className="tabular text-sm text-muted">
                        {fmtSummary(e.summary, dam.data!)}, {utcStamp(e.at)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted">{activity.isLoading ? "Reading the dam's events" : "The dam has no events yet."}</p>
            ))}
        </div>
      </div>
    </div>
  );
}
