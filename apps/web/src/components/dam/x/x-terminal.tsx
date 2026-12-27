"use client";

import { explorerAddress, explorerTx, flapTokenUrl } from "@holderflow/xlayer";
import { buttonStyles, cn } from "@holderflow/ui/variants";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Tabs } from "@/components/dam/bits";
import { Chart, Stat, useParam } from "@/components/dam/v2/terminal";
import { ApiError, api } from "@/lib/api";
import { ago, fmtPct, fmtPpmPct, fmtQuote, fmtTokens, utcStamp } from "@/lib/dam";
import { useNow } from "@/lib/hooks";
import { fmtChange, fmtPrice, shortAddr, toUnits } from "@/lib/v2";
import { connectXLayer, evmWallet, sendFromWallet, simulateOnChain, waitForReceipt, walletMessage, type XToken } from "@/lib/xlayer";
import { useXHolders, useXMarket, useXTrades, type XFillDto, type XMarket, type XQuoteDto, type XWalletTx } from "@/lib/xv2";

const INTERVALS = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
/** A token amount written out in full for an order: whole tokens with separators and up to four decimals. An order is not the place for "1.2M". */
function exact(units: string): string {
  const value = BigInt(units);
  const whole = value / 10n ** 18n;
  const fraction = ((value % 10n ** 18n) / 10n ** 14n).toString().padStart(4, "0").replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}`;
}
type Sent = { hash: string; landed: boolean | null; received: string };

/**
 * Buy and sell on Flap's curve. In the demo the order is filled in a simulated wallet. On a
 * real deployment the order is quoted by Flap's Portal, shown in full, and then signed by the
 * visitor in their own wallet: this site holds no key and sends nothing itself.
 */
function TradePanel({ market, token, account, setAccount }: { market: XMarket; token: XToken; account: string | null; setAccount: (a: string) => void }) {
  const client = useQueryClient();
  const live = !market.simulated;
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState(100);
  const [quote, setQuote] = useState<XQuoteDto | null>(null);
  const [fill, setFill] = useState<XFillDto | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(1_000);
  const symbol = `$${token.symbol}`;
  const units = toUnits(amount, 18);
  const invalid = amount.trim() !== "" && (units === null || units === 0n);
  const reset = () => {
    setQuote(null);
    setFill(null);
    setSent(null);
    setError(null);
    setStep(null);
  };
  const refresh = () => client.invalidateQueries({ queryKey: ["x"] });
  const connect = useMutation({
    mutationFn: connectXLayer,
    onSuccess: (a) => {
      setAccount(a);
      setError(null);
    },
    onError: (e) => setError(walletMessage(e)),
  });
  const preview = useMutation({
    mutationFn: () => api<XQuoteDto>(`/v1/x/tokens/${token.address}/quote`, { method: "POST", body: { side, amount: units!.toString(), slippageBps: slippage, ...(live ? { from: account } : {}) } }),
    onSuccess: (q) => {
      setQuote(q);
      setFill(null);
      setSent(null);
      setError(null);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : "The quote could not be fetched."),
  });
  const confirm = useMutation({
    mutationFn: async (): Promise<{ fill?: XFillDto; sent?: Sent }> => {
      const q = quote!;
      if (!q.wallet) return { fill: await api<XFillDto>("/v1/x/demo/trade", { method: "POST", body: { quoteId: q.quoteId } }) };
      const from = account!;
      const tx = (t: XWalletTx) => ({ to: t.to, data: t.data, value: BigInt(t.value) });
      if (q.wallet.approve) {
        // Selling: the Portal may only move the tokens once the wallet has allowed exactly this amount.
        setStep(`Allow Flap's Portal to move ${exact(q.input)} ${symbol}, in your wallet`);
        const approve = tx(q.wallet.approve);
        const gas = await simulateOnChain(from, approve);
        const hash = await sendFromWallet(from, approve, gas);
        setStep("Waiting for the allowance to land on X Layer");
        if (!(await waitForReceipt(hash))) throw new Error("The allowance failed on X Layer. Nothing was sold.");
      }
      // The order is run against the chain as it is now before the wallet is asked: one that would fail, fails here, for free.
      setStep("Checking the order against X Layer");
      const swap = tx(q.wallet.swap);
      const gas = await simulateOnChain(from, swap);
      setStep("Confirm the order in your wallet");
      const hash = await sendFromWallet(from, swap, gas);
      setSent({ hash, landed: null, received: q.expectedOut });
      setStep("Sent. Waiting for it to land on X Layer");
      const landed = await waitForReceipt(hash);
      return { sent: { hash, landed, received: q.expectedOut } };
    },
    onSuccess: async (result) => {
      if (result.fill) setFill(result.fill);
      if (result.sent) setSent(result.sent);
      setQuote(null);
      setStep(null);
      await refresh();
    },
    onError: (e) => {
      setError(e instanceof ApiError ? e.message : live ? walletMessage(e) : "The order could not be placed. Nothing was traded.");
      setStep(null);
      // A transaction that is already out keeps its link: the visitor must be able to look it up.
      setQuote(null);
    },
  });
  const secondsLeft = quote ? Math.max(0, Math.ceil((Date.parse(quote.expiresAt) - now) / 1_000)) : 0;
  const expired = quote !== null && secondsLeft === 0 && !confirm.isPending;
  const out = (v: string) => (side === "BUY" ? `${exact(v)} ${symbol}` : fmtQuote(v, market.quote, 6));
  const rows: Array<[string, string]> = quote
    ? [
        ["You pay", side === "BUY" ? fmtQuote(quote.input, market.quote, 6) : `${exact(quote.input)} ${symbol}`],
        ["You receive, expected", out(quote.expectedOut)],
        ["Minimum received", out(quote.minOut)],
        ["Price impact", quote.impactPpm === null ? "Not measured" : fmtPpmPct(quote.impactPpm)],
        ["Slippage allowed", fmtPct(quote.slippageBps)],
        [`The token's tax, ${fmtPct(quote.taxBps)}`, quote.tradeFee === null ? "Inside the quote" : `${fmtQuote(quote.tradeFee, market.quote, 6)}, inside the quote`],
        ["Network fee", live ? "Shown by your wallet, in OKB" : "None: nothing is sent"],
        ["Route", live ? "Flap's Portal, on the bonding curve" : "Flap's bonding curve (simulated)"],
        ...(quote.wallet?.approve ? ([["Before the sale", `Your wallet is asked to allow the Portal exactly ${exact(quote.input)} ${symbol}`]] as Array<[string, string]>) : []),
      ]
    : [];
  const needsWallet = live && !account;
  return (
    <section className="sheet p-4" aria-label="Trade">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xl">Trade</h2>
        {live ? (
          <span className="tabular rounded-sm border-2 border-pine px-2 text-xs font-bold">{account ? shortAddr(account) : "Your own wallet"}</span>
        ) : (
          <span className="rounded-sm border-2 border-signal px-2 text-xs font-extrabold text-[#b8410f]">Simulated wallet</span>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-1 rounded-md border-2 border-pine p-1" role="group" aria-label="Side">
        {(["BUY", "SELL"] as const).map((s) => (
          <button key={s} type="button" aria-pressed={side === s} onClick={() => { setSide(s); setAmount(""); reset(); }} className={cn("h-10 rounded-sm text-sm font-bold", side === s ? "bg-pine text-paper" : "hover:bg-paper-2")}>
            {s === "BUY" ? "Buy" : "Sell"}
          </button>
        ))}
      </div>
      <label className="mt-3 grid gap-1.5">
        <span className="text-sm font-semibold">{side === "BUY" ? "Amount to spend, in OKB" : `Amount to sell, in ${symbol}`}</span>
        <input value={amount} onChange={(e) => { setAmount(e.target.value); reset(); }} inputMode="decimal" placeholder="0" autoComplete="off" aria-invalid={invalid} className="tabular h-11 w-full rounded-md border-2 border-pine bg-surface px-3" />
      </label>
      {invalid && <p className="mt-1 text-sm font-semibold text-bad">Enter an amount as a number, for example 0.5.</p>}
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
      <p className="mt-3 text-sm text-muted">
        This token takes {market.tax.buyBps === market.tax.sellBps ? `${fmtPct(market.tax.buyBps)} of every buy and sell` : `${fmtPct(market.tax.buyBps)} of every buy and ${fmtPct(market.tax.sellBps)} of every sell`} as tax. Every quote here is what you get after it.
      </p>
      {needsWallet && (
        <button type="button" onClick={() => connect.mutate()} disabled={connect.isPending} className={cn(buttonStyles({ size: "md" }), "mt-3 w-full")}>
          {connect.isPending ? "Waiting for the wallet" : evmWallet() ? "Connect a wallet" : "Connect a wallet (none found)"}
        </button>
      )}
      {!needsWallet && !quote && (
        <button type="button" disabled={!units || units === 0n || preview.isPending} onClick={() => preview.mutate()} className={cn(buttonStyles({ size: "md" }), "mt-3 w-full")}>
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
            {step ?? (expired ? "This quote has expired. Preview again for a fresh price." : `Quote fetched ${utcStamp(quote.fetchedAt).slice(11)}. Expires in ${secondsLeft} s.`)}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" disabled={expired || confirm.isPending} onClick={() => confirm.mutate()} className={buttonStyles({ size: "md" })}>
              {confirm.isPending ? "Working" : `Confirm ${side === "BUY" ? "buy" : "sell"}`}
            </button>
            <button type="button" disabled={confirm.isPending} onClick={() => (expired ? preview.mutate() : reset())} className={buttonStyles({ variant: "secondary", size: "md" })}>
              {expired ? "Preview again" : "Cancel"}
            </button>
          </div>
          <p className="mt-2 text-xs text-muted">{live ? "You sign in your own wallet. If the price moves past your minimum before the order lands, X Layer rejects it and only the network fee is spent." : "Nothing is signed: the order is filled in a simulated wallet that exists only in this demo."}</p>
        </div>
      )}
      {error && <p className="mt-3 text-sm font-semibold break-words text-bad" role="alert">{error}</p>}
      {fill && (
        <div className="mt-4 border-l-4 border-river pl-3" role="status">
          <p className="font-semibold">Simulated fill: received {out(fill.received)}.</p>
          <p className="mt-1 text-sm text-muted">
            {fmtQuote(fill.tax, market.quote, 6)} was taken as tax and divided: 40% burned, 40% to liquidity, 20% to The Big DAM. {fill.note}
          </p>
          <Link href="/x/wallet" className="mt-1 inline-block text-sm font-semibold text-river-deep underline underline-offset-4">
            See it in My wallet
          </Link>
        </div>
      )}
      {sent && (
        <div className={cn("mt-4 border-l-4 pl-3", sent.landed === false ? "border-bad" : "border-river")} role="status">
          <p className="font-semibold">{sent.landed === null ? "The order is sent and has not landed yet." : sent.landed ? `The order landed. The quote was ${out(sent.received)}; the transaction shows the exact amount.` : "X Layer rejected the order. Nothing was traded; the network fee was spent."}</p>
          <a href={explorerTx(sent.hash)} target="_blank" rel="noreferrer noopener" className="tabular mt-1 inline-block text-sm font-semibold break-all text-river-deep underline underline-offset-4">
            Transaction {shortAddr(sent.hash)} on the explorer
          </a>
        </div>
      )}
    </section>
  );
}

function Unavailable({ reason, token }: { reason: string; token: XToken }) {
  return (
    <section className="sheet mt-6 p-6" aria-label="Terminal">
      <h2 className="text-2xl">The terminal has no market data for this token</h2>
      <p className="mt-2 max-w-[66ch]">{reason}</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Link href={`/x/${token.address}`} className={buttonStyles({ variant: "secondary" })}>
          Open the token
        </Link>
        {!token.simulated && (
          <a href={flapTokenUrl(token.address)} target="_blank" rel="noreferrer noopener" className={buttonStyles({ variant: "secondary" })}>
            Trade it on Flap
          </a>
        )}
      </div>
    </section>
  );
}

export function XTerminal({ token }: { token: XToken }) {
  const [interval, setStep] = useParam("interval", INTERVALS, "5m");
  const [kind, setKind] = useParam("chart", ["line", "candles"] as const, "candles");
  const [tab, setTab] = useParam("panel", ["trades", "holders"] as const, "trades");
  const [account, setAccount] = useState<string | null>(null);
  const market = useXMarket(token.address, interval);
  const trades = useXTrades(token.address, account);
  const holders = useXHolders(token.address);
  const now = useNow(30_000);
  if (market.isLoading) return <div className="mt-6 h-96 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  if (!market.data) return <p className="sheet mt-6 p-6">The market could not be read: the API did not answer.</p>;
  if (!market.data.available) return <Unavailable reason={market.data.reason} token={token} />;
  const m = market.data;
  const tone = (ppm: number | null) => (ppm === null || ppm === 0 ? undefined : ppm > 0 ? ("up" as const) : ("down" as const));
  const onCurve = m.venue === "CURVE";
  return (
    <div className="pt-5">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-y-2 border-pine py-3 sm:grid-cols-4 lg:grid-cols-[1.7fr_repeat(7,minmax(0,1fr))]">
        <Stat label="Price" value={fmtPrice(m.priceE12, m.decimals, m.quote)} className="col-span-2 sm:col-span-1" />
        <Stat label="5 min" value={fmtChange(m.changePpm.m5)} tone={tone(m.changePpm.m5)} />
        <Stat label="1 hour" value={fmtChange(m.changePpm.h1)} tone={tone(m.changePpm.h1)} />
        <Stat label="4 hours" value={fmtChange(m.changePpm.h4)} tone={tone(m.changePpm.h4)} />
        <Stat label="24 hours" value={fmtChange(m.changePpm.h24)} tone={tone(m.changePpm.h24)} />
        <Stat label="Volume, 24 h" value={fmtQuote(m.volume24h, m.quote, 2)} />
        <Stat label="OKB on the curve" value={m.liquidity === null ? "On the exchange" : fmtQuote(m.liquidity, m.quote, 2)} />
        <Stat label={onCurve ? "Curve sold" : "Trading"} value={onCurve ? fmtPct(m.migration.progressBps) : "On the exchange"} />
      </dl>
      <p className="tabular mt-2 text-sm text-muted">
        Market cap {fmtQuote(m.marketCap, m.quote, 2)} (price times the tokens that have left the curve). Fully diluted {fmtQuote(m.fullyDiluted, m.quote, 2)} (price times the whole supply left after burns). A dash means there is no price that far back. Data as of {utcStamp(m.asOf)}.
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
        {onCurve ? (
          <TradePanel market={m} token={token} account={account} setAccount={setAccount} />
        ) : (
          <section className="sheet p-4" aria-label="Trade">
            <h2 className="text-xl">Trade</h2>
            <p className="mt-2 text-sm">This token has left Flap&apos;s curve for the exchange, and Flap&apos;s Portal no longer trades it. Trade it on Flap.</p>
            <a href={flapTokenUrl(token.address)} target="_blank" rel="noreferrer noopener" className={cn(buttonStyles({ size: "md" }), "mt-3 w-full")}>
              Open on Flap
            </a>
          </section>
        )}
      </div>

      <div className="mt-6">
        <Tabs tabs={[["trades", "Trades"], ["holders", "Holders"]] as const} value={tab} onChange={setTab} label="Market detail" />
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="sheet rounded-t-none border-t-0 p-4">
          {tab === "trades" &&
            (trades.data?.items.length ? (
              <div className="overflow-x-auto">
                <table className="tabular w-full text-sm sm:min-w-[34rem]">
                  <caption className="sr-only">The most recent trades, newest first. On a narrow screen the price and trader columns are left out.</caption>
                  <thead>
                    <tr className="text-left text-muted">
                      <th className="py-1.5 font-semibold">Time</th>
                      <th className="font-semibold">Side</th>
                      <th className="text-right font-semibold">OKB</th>
                      <th className="text-right font-semibold">Tokens</th>
                      <th className="hidden text-right font-semibold sm:table-cell">Price</th>
                      <th className="hidden pl-4 font-semibold sm:table-cell">Trader</th>
                    </tr>
                  </thead>
                  <tbody className="ledger">
                    {trades.data.items.map((t) => (
                      <tr key={t.id}>
                        <td className="py-1.5 pr-3 whitespace-nowrap">{ago(t.at, now)}</td>
                        <td className={cn("pr-3 font-bold whitespace-nowrap", t.side === "BUY" ? "text-river-deep" : "text-bad")}>
                          {t.side === "BUY" ? "Buy" : "Sell"}
                          {t.mine && <span className="ml-1 font-semibold text-pine sm:hidden">(you)</span>}
                        </td>
                        <td className="text-right">{fmtQuote(t.quote, m.quote, 4).replace(" OKB", "")}</td>
                        <td className="pl-3 text-right">{fmtTokens(t.base, m.decimals)}</td>
                        <td className="hidden text-right sm:table-cell">{fmtPrice(t.priceE12, m.decimals, m.quote).replace(" OKB", "")}</td>
                        <td className="hidden pl-4 sm:table-cell">
                          {t.mine ? <b>{m.simulated ? "You (simulated)" : "You"}</b> : m.simulated ? shortAddr(t.trader) : <a href={explorerAddress(t.trader)} target="_blank" rel="noreferrer noopener" className="text-river-deep underline">{shortAddr(t.trader)}</a>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-muted">{trades.isLoading ? "Reading trades" : (trades.data?.reason ?? (m.simulated ? "No trades in the last six hours." : "No trade of this token in the blocks that are read."))}</p>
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
                        <tr key={h.address + String(i)}>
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
              <div>
                <p className="max-w-[70ch] text-muted">{holders.isLoading ? "Reading holders" : (holders.data?.reason ?? "The holders could not be read.")}</p>
                {!token.simulated && !holders.isLoading && (
                  <a href={explorerAddress(token.address)} target="_blank" rel="noreferrer noopener" className={`${buttonStyles({ variant: "secondary", size: "sm" })} mt-3`}>
                    The token on the explorer
                  </a>
                )}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
