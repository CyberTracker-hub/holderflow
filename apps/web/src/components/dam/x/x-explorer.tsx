"use client";

import { explorerAddress, explorerTx } from "@holderflow/xlayer";
import { buttonStyles } from "@holderflow/ui/variants";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { SimStamp } from "@/components/dam/bits";
import { api } from "@/lib/api";
import { fmtPct, fmtQuote, utcStamp } from "@/lib/dam";
import { shortAddr } from "@/lib/v2";
import { OKB, type XExplorerDto } from "@/lib/xv2";

const MATCH: Record<string, string> = { TOKEN: "A token address", TRANSACTION: "A launch transaction", CREATOR: "A creator's address", NAME: "A name or ticker" };

/** Every launch with the DAM split, newest first. Search by token address, launch transaction, creator or name. */
export function XExplorer() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const q = params.get("q") ?? "";
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const result = useQuery({ queryKey: ["x", "v2", "explorer", q], queryFn: () => api<XExplorerDto>(`/v1/x/explorer${q ? `?q=${encodeURIComponent(q)}` : ""}`), refetchInterval: 30_000, placeholderData: (previous) => previous });
  const go = (next: string) => router.replace(next ? `${pathname}?q=${encodeURIComponent(next)}` : pathname, { scroll: false });
  const r = result.data;
  return (
    <div className="container-page pt-10">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-5xl">Explorer</h1>
        {r?.simulated && <SimStamp />}
      </div>
      <p className="mt-3 max-w-[68ch] text-lg">Every token launched here with the DAM split, with the transaction that created it. Search by token address, launch transaction, creator or name.</p>
      <form
        className="mt-6 flex flex-wrap gap-2"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go(text.trim());
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Search launches" placeholder="0x address, transaction, or a name" className="tabular h-11 min-w-0 flex-1 rounded-md border-2 border-pine bg-surface px-3" autoComplete="off" spellCheck={false} />
        <button type="submit" className={buttonStyles({ size: "md" })}>
          Search
        </button>
        {q && (
          <button type="button" onClick={() => go("")} className={buttonStyles({ variant: "secondary", size: "md" })}>
            Clear
          </button>
        )}
      </form>

      {result.isLoading && <div className="mt-6 h-64 animate-pulse rounded-lg bg-paper-2" aria-busy />}
      {result.isError && <p className="sheet mt-6 p-6">The register could not be read: the API did not answer.</p>}
      {r && (
        <>
          <p className="tabular mt-5 text-sm text-muted" role="status">
            {q ? (r.match === "NONE" ? `Nothing here matches "${q}".` : `${MATCH[r.match ?? "NAME"]}: ${r.total} ${r.total === 1 ? "launch" : "launches"}.`) : `${r.total} ${r.total === 1 ? "launch" : "launches"}. As of ${utcStamp(r.asOf)}.`}
          </p>
          {r.items.length === 0 ? (
            <div className="sheet mt-3 p-6">
              <h2 className="text-2xl">{q ? "No launch found" : "No token has been launched here yet"}</h2>
              <p className="mt-2 max-w-[62ch]">{q ? "Only tokens launched with the DAM split are listed. To look at any other X Layer token, use Connect." : "The first launch will be the first entry."}</p>
              <div className="mt-4 flex flex-wrap gap-3">
                {q && /^0x[0-9a-fA-F]{40}$/.test(q) && (
                  <Link href={`/x/connect?q=${q}`} className={buttonStyles({ variant: "secondary" })}>
                    Check this address in Connect
                  </Link>
                )}
                <Link href="/x/launch" className={buttonStyles({ variant: q ? "secondary" : "primary" })}>
                  Launch a token
                </Link>
              </div>
            </div>
          ) : (
            <ol className="sheet ledger mt-3 grid" aria-label="Launches">
              {r.items.map((t) => (
                <li key={t.address} className="grid gap-x-6 gap-y-1 px-4 py-3 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] md:items-center">
                  <div className="min-w-0">
                    <Link href={`/x/${t.address}`} className="font-semibold underline-offset-4 hover:underline">
                      {t.name} <span className="tabular font-normal text-muted">${t.symbol}</span>
                    </Link>
                    <p className="tabular truncate text-sm text-muted">{t.address}</p>
                  </div>
                  <p className="tabular text-sm">
                    Tax {t.taxBuyBps === t.taxSellBps ? fmtPct(t.taxBuyBps) : `${fmtPct(t.taxBuyBps)} / ${fmtPct(t.taxSellBps)}`}
                    {BigInt(t.firstBuyWei) > 0n && `, creator's first buy ${fmtQuote(t.firstBuyWei, OKB, 4)}`}. By {t.simulated ? shortAddr(t.creator) : <a href={explorerAddress(t.creator)} target="_blank" rel="noreferrer noopener" className="text-river-deep underline">{shortAddr(t.creator)}</a>}, {utcStamp(t.at)}.
                  </p>
                  <p className="flex flex-wrap gap-x-4 text-sm font-semibold">
                    {t.txHash ? (
                      <a href={explorerTx(t.txHash)} target="_blank" rel="noreferrer noopener" className="text-river-deep underline underline-offset-4">
                        Launch transaction
                      </a>
                    ) : (
                      <span className="font-normal text-muted">Simulated: no transaction</span>
                    )}
                    <Link href={`/x/verify?q=${t.address}`} className="text-river-deep underline underline-offset-4">
                      Verify
                    </Link>
                  </p>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}
