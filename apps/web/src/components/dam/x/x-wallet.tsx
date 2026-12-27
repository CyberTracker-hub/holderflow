"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { SimStamp } from "@/components/dam/bits";
import { fmtQuote, fmtTokens } from "@/lib/dam";
import { shortAddr } from "@/lib/v2";
import { useXConfig } from "@/lib/xlayer";
import { OKB, useXDemoWallet } from "@/lib/xv2";

/** My wallet on X Layer. In the demo: the simulated wallet's OKB, tokens, launches and rewards. On a real deployment the visitor's own wallet shows its holdings; this page does not read them. */
export function XWallet() {
  const config = useXConfig();
  const demo = config.data?.simulated === true;
  const wallet = useXDemoWallet(demo);
  if (config.isLoading || (demo && wallet.isLoading)) return <div className="container-page pt-10"><div className="h-64 animate-pulse rounded-lg bg-paper-2" aria-busy /></div>;
  if (!demo || !wallet.data) {
    return (
      <div className="container-page pt-10">
        <h1 className="text-5xl">My wallet</h1>
        <p className="mt-3 max-w-[66ch] text-lg">{config.isError ? "The API did not answer, so nothing could be read." : "This page does not read a connected wallet's holdings: that needs an index of token transfers on X Layer, which is not built. Your wallet shows your OKB and tokens itself."}</p>
        <p className="mt-3 max-w-[66ch]">Trading works without it: open a token, go to its Terminal and connect your wallet there.</p>
        <Link href="/" className={`${buttonStyles({ variant: "secondary" })} mt-5`}>
          See the tokens
        </Link>
      </div>
    );
  }
  const w = wallet.data;
  const total = w.holdings.reduce((sum, h) => sum + BigInt(h.valueQuote ?? "0"), BigInt(w.sol));
  return (
    <div className="container-page pt-10">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-5xl">My wallet</h1>
        <SimStamp />
      </div>
      <p className="tabular mt-3 max-w-[70ch] text-lg">
        {w.label} {shortAddr(w.address)}. {w.note}
      </p>
      <dl className="mt-5 grid grid-cols-2 gap-4 border-y-2 border-pine py-3 sm:grid-cols-3">
        <div>
          <dt className="text-xs font-semibold text-muted">OKB</dt>
          <dd className="tabular text-xl font-bold">{fmtQuote(w.sol, OKB)}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-muted">Tokens held</dt>
          <dd className="tabular text-xl font-bold">{w.holdings.length}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-muted">Worth in all, at curve prices</dt>
          <dd className="tabular text-xl font-bold">{fmtQuote(total.toString(), OKB)}</dd>
        </div>
      </dl>

      <section className="pt-8" aria-label="Holdings">
        <h2 className="text-2xl">Holdings</h2>
        {w.holdings.length === 0 ? (
          <div className="sheet mt-3 p-6">
            <p>This wallet holds no tokens yet. Open a token&apos;s Terminal and preview a buy.</p>
            <Link href="/" className={`${buttonStyles({ variant: "secondary" })} mt-3`}>
              Find a token
            </Link>
          </div>
        ) : (
          <ul className="sheet ledger mt-3 grid">
            {w.holdings.map((h) => (
              <li key={h.mint}>
                <Link href={`/x/${h.mint}?view=terminal`} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3 hover:bg-paper-2">
                  <span className="font-semibold">
                    {h.name ?? shortAddr(h.mint)} {h.symbol && <span className="tabular font-normal text-muted">${h.symbol}</span>}
                  </span>
                  <span className="tabular text-sm">
                    {fmtTokens(h.balance, h.decimals)} tokens, {h.valueQuote === null ? "no price" : `worth ${fmtQuote(h.valueQuote, OKB)} before tax`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pt-8" aria-label="Tokens launched in this demo">
        <h2 className="text-2xl">Tokens launched in this demo</h2>
        {w.created.length === 0 ? (
          <p className="mt-2 text-muted">None yet.</p>
        ) : (
          <ul className="sheet ledger mt-3 grid">
            {w.created.map((c) => (
              <li key={c.mint}>
                <Link href={`/x/${c.mint}`} className="flex flex-wrap items-baseline justify-between gap-x-6 px-4 py-3 hover:bg-paper-2">
                  <span className="font-semibold">
                    {c.name} {c.symbol && <span className="tabular font-normal text-muted">${c.symbol}</span>}
                  </span>
                  <span className="tabular text-sm text-muted">{shortAddr(c.mint)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pt-8" aria-label="Rewards">
        <h2 className="text-2xl">Rewards</h2>
        {w.rewards.length === 0 ? (
          <p className="mt-2 max-w-[60ch] text-muted">No token here has a reward pot. Rewards are optional and off unless a pot is funded separately.</p>
        ) : (
          <ul className="sheet ledger mt-3 grid">
            {w.rewards.map((r) => (
              <li key={r.mint}>
                <Link href={`/x/${r.mint}?view=rewards`} className="flex flex-wrap items-baseline justify-between gap-x-6 px-4 py-3 hover:bg-paper-2">
                  <span className="font-semibold">{r.symbol ? `$${r.symbol}` : shortAddr(r.mint)}</span>
                  <span className="tabular text-sm">
                    Earned {fmtQuote(r.earned, OKB, 6)}, available {fmtQuote(r.available, OKB, 6)}, paid {fmtQuote(r.paid, OKB, 6)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
