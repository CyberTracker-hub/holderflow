"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { Beaver } from "@/components/dam/art";
import { CopyMint, SimStamp, SplitBadge } from "@/components/dam/bits";
import { ResponsiveDam } from "@/components/dam/dam-scene";
import { Books } from "@/components/dam/ledger-table";
import { waterLevel } from "@/lib/dam-layout";
import { fmtLp, fmtQuote, fmtTokens, shortMint, ticker, useBigDam } from "@/lib/dam";

export function BigDam() {
  const query = useBigDam();
  const data = query.data;
  const dam = data?.dam ?? null;
  if (query.isLoading) return <div className="container-page py-10"><div className="h-[30rem] animate-pulse rounded-lg bg-paper-2" aria-busy /></div>;
  if (query.isError || !data) {
    return (
      <div className="container-page py-14">
        <p className="sheet p-6">The Big DAM could not be read: the API did not answer. Try again in a moment.</p>
      </div>
    );
  }
  if (!dam) {
    return (
      <div className="container-page py-14">
        <div className="sheet flex flex-wrap items-center gap-6 p-8">
          <Beaver pose="survey" className="h-32 w-auto" />
          <div>
            <h1 className="text-4xl">The Big DAM is not set up here</h1>
            <p className="mt-2 max-w-[56ch]">{data.note} Until it exists, no token's 20% has anywhere to go, so no fee split can be locked in this environment.</p>
          </div>
        </div>
      </div>
    );
  }
  const q = (v: string) => fmtQuote(v, dam.quote);
  const sections = dam.sectionList.map((s, i) => ({ id: s.id, label: `Section ${i + 1} of The Big DAM`, href: `/dam/${dam.mint}/receipt/${s.id}` }));
  const total = data.contributors.reduce((sum, c) => sum + BigInt(c.amount), 0n);
  const legacy = dam.engine === "IGLOO_LEGACY";
  const l = dam.ledger;
  return (
    <div className="container-page pt-10">
      <header>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-5xl md:text-6xl">The Big DAM</h1>
          {dam.simulated && <SimStamp className="h-8 px-3 text-sm" />}
        </div>
        <p className="mt-3 max-w-[66ch] text-lg">The main dam. A share of every other token's creator fees is paid to it, and it uses them the way any dam does. This page shows what it received from each token and what it did with it.</p>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold">
            It is the dam of {dam.name ?? ticker(dam)} {dam.symbol && <span className="tabular text-muted">${dam.symbol}</span>}
          </span>
          <CopyMint mint={dam.mint} short />
        </p>
      </header>
      <div className="sheet mt-6 overflow-hidden bg-paper">
        <ResponsiveDam wide sections={sections} legacyBlocks={dam.legacyBlocks} stage={dam.stage} ghosts={dam.engine === "DAM"} water={waterLevel(BigInt(dam.reservoir), 10n ** BigInt(dam.quote.decimals))} beaver="wave" title={`The Big DAM: ${dam.sections} permanent ${dam.sections === 1 ? "section" : "sections"}`} caption={`${dam.sections} ${dam.sections === 1 ? "section" : "sections"}`} />
      </div>
      <div className="grid gap-x-12 gap-y-10 pt-10 lg:grid-cols-2">
        <section aria-label="Received from each token">
          <h2 className="text-2xl">Received from each token</h2>
          <p className="mt-1 text-sm text-muted">Each token's share, as it arrived. Tokens from before DAM pay what their own locked split says.</p>
          {data.contributors.length === 0 ? (
            <p className="mt-3 border-y-2 border-pine py-6 text-muted">No token has paid a share yet.</p>
          ) : (
            <ul className="ledger mt-3 border-y-2 border-pine">
              {data.contributors.map((c) => (
                <li key={c.mint}>
                  <Link href={`/dam/${c.mint}`} className="group flex items-center gap-3 py-2.5 hover:bg-paper-2">
                    <span className="min-w-0 flex-1">
                      <span className="display block truncate text-lg group-hover:underline">
                        {c.name ?? c.symbol ?? shortMint(c.mint)} {c.symbol && <span className="tabular font-sans text-sm font-semibold text-muted">${c.symbol}</span>}
                      </span>
                      <span className="tabular block text-xs text-muted">{shortMint(c.mint)}</span>
                    </span>
                    <SplitBadge dam={{ split: c.split, isBigDam: false }} />
                    <span className="tabular w-28 text-right font-semibold">{q(c.amount)}</span>
                  </Link>
                </li>
              ))}
              <li className="flex justify-between py-2.5 font-bold">
                <span>From other tokens, in all</span>
                <span className="tabular display text-lg">{q(total.toString())}</span>
              </li>
            </ul>
          )}
        </section>
        <div className="grid content-start gap-8">
          <Books
            title="What it did with what it received"
            caption={legacy ? "The Big DAM's vault is still run by the Igloo round runner: it buys the main token and burns it." : "From The Big DAM's own books: buybacks of the main token, its liquidity and its Reservoir."}
            lines={
              legacy
                ? [
                    { label: "Received in all", value: q(l.received), strong: true, note: "Its own creator fees and the shares from other tokens" },
                    { label: "Spent on buying the main token", value: q(l.legacy.spent) },
                    { label: "Network fees and rent", value: q(l.legacy.costs), indent: true },
                    { label: "Held, not spent", value: q(l.unallocated) },
                    { label: "Main token bought", value: fmtTokens(l.legacy.tokens, dam.decimals) },
                    { label: "Burned", value: fmtTokens(l.legacy.burned, dam.decimals), indent: true },
                  ]
                : [
                    { label: "Received in all", value: q(l.received), strong: true, note: "Its own creator fees and the shares from other tokens" },
                    { label: "Not yet in a cycle", value: q(l.unallocated) },
                    { label: "Spent on buybacks of the main token", value: q(l.buyback.spent) },
                    { label: "Buyback budget not spent yet", value: q((BigInt(l.buyback.available) + BigInt(l.buyback.reserved)).toString()), indent: true },
                    { label: "Exchanged and deposited as liquidity", value: q(l.liquidity.spent) },
                    { label: "Liquidity budget not used yet", value: q((BigInt(l.liquidity.available) + BigInt(l.liquidity.reserved)).toString()), indent: true },
                    { label: "Network fees and rent", value: q((BigInt(l.buyback.costs) + BigInt(l.liquidity.costs)).toString()) },
                    { label: "Reservoir", value: q(l.reservoir) },
                    { label: "LP locked for good", value: fmtLp(l.lp.lockedPermanent), note: `${dam.sections} permanent ${dam.sections === 1 ? "section" : "sections"}` },
                  ]
            }
          />
          <p>
            <Link href={`/dam/${dam.mint}?tab=receipts`} className={buttonStyles({ variant: "secondary" })}>
              Open The Big DAM's receipts
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
