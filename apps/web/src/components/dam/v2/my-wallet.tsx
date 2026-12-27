"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { SimStamp } from "@/components/dam/bits";
import { STAGE_TEXT, fmtQuote, fmtTokens, useDamStatus } from "@/lib/dam";
import { shortAddr, useDemoWallet } from "@/lib/v2";

const SOL = { symbol: "SOL", decimals: 9 };

/** My wallet: what one wallet holds, launched and earned. Not My Dams, which is the list of dams a visitor follows. */
export function MyWallet() {
  const status = useDamStatus();
  const demo = status.data?.simulated === true;
  const wallet = useDemoWallet(demo);
  if (status.isLoading || (demo && wallet.isLoading)) return <div className="container-page pt-10"><div className="h-64 animate-pulse rounded-lg bg-paper-2" aria-busy /></div>;
  if (!demo || !wallet.data) {
    return (
      <div className="container-page pt-10">
        <h1 className="text-5xl">My wallet</h1>
        <p className="mt-3 max-w-[66ch] text-lg">{status.isError ? "The API did not answer, so nothing could be read." : "Holdings, launched tokens and rewards for a connected wallet are not available on this deployment: reading them needs the market data and the trading route the Terminal needs, and those are not connected."}</p>
        <p className="mt-3 max-w-[66ch]">
          The dams you follow are on{" "}
          <Link href="/my-dams" className="font-semibold text-river-deep underline underline-offset-4">
            My Dams
          </Link>
          . That list is kept in this browser and needs no wallet.
        </p>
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
          <dt className="text-xs font-semibold text-muted">SOL</dt>
          <dd className="tabular text-xl font-bold">{fmtQuote(w.sol, SOL)}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-muted">Tokens held</dt>
          <dd className="tabular text-xl font-bold">{w.holdings.length}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-muted">Worth in all, at pool prices</dt>
          <dd className="tabular text-xl font-bold">{fmtQuote(total.toString(), SOL)}</dd>
        </div>
      </dl>

      <section className="pt-8" aria-label="Holdings">
        <h2 className="text-2xl">Holdings</h2>
        {w.holdings.length === 0 ? (
          <div className="sheet mt-3 p-6">
            <p>This wallet holds no tokens yet. Open a token&apos;s Terminal and preview a buy.</p>
            <Link href="/river" className={`${buttonStyles({ variant: "secondary" })} mt-3`}>
              Find a token on The River
            </Link>
          </div>
        ) : (
          <ul className="sheet ledger mt-3 grid">
            {w.holdings.map((h) => (
              <li key={h.mint}>
                <Link href={`/dam/${h.mint}?view=terminal`} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-4 py-3 hover:bg-paper-2">
                  <span className="font-semibold">
                    {h.name ?? shortAddr(h.mint)} {h.symbol && <span className="tabular font-normal text-muted">${h.symbol}</span>}
                  </span>
                  <span className="tabular text-sm">
                    {fmtTokens(h.balance, h.decimals)} tokens, {h.valueQuote === null ? "no price" : `worth ${fmtQuote(h.valueQuote, SOL)}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pt-8" aria-label="Tokens you launched">
        <h2 className="text-2xl">Tokens you launched</h2>
        {w.created.length === 0 ? (
          <p className="mt-2 text-muted">None yet.</p>
        ) : (
          <ul className="sheet ledger mt-3 grid">
            {w.created.map((c) => (
              <li key={c.mint}>
                <Link href={`/dam/${c.mint}`} className="flex flex-wrap items-baseline justify-between gap-x-6 px-4 py-3 hover:bg-paper-2">
                  <span className="font-semibold">
                    {c.name} {c.symbol && <span className="tabular font-normal text-muted">${c.symbol}</span>}
                  </span>
                  <span className="text-sm text-muted">{STAGE_TEXT[c.stage] ?? c.stage}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pt-8" aria-label="Rewards">
        <h2 className="text-2xl">Rewards</h2>
        {w.rewards.length === 0 ? (
          <p className="mt-2 max-w-[60ch] text-muted">No token you hold has a reward pot. Rewards are optional and off unless a pot is funded separately.</p>
        ) : (
          <ul className="sheet ledger mt-3 grid">
            {w.rewards.map((r) => (
              <li key={r.mint}>
                <Link href={`/dam/${r.mint}?view=rewards`} className="flex flex-wrap items-baseline justify-between gap-x-6 px-4 py-3 hover:bg-paper-2">
                  <span className="font-semibold">{r.symbol ? `$${r.symbol}` : shortAddr(r.mint)}</span>
                  <span className="tabular text-sm">
                    Earned {fmtQuote(r.earned, SOL, 6)}, available {fmtQuote(r.available, SOL, 6)}, paid {fmtQuote(r.paid, SOL, 6)}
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
