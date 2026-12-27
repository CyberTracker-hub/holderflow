"use client";

import { buttonStyles, cn } from "@holderflow/ui/variants";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { fmtPct } from "@/lib/dam";
import { useXConfig, type XToken } from "@/lib/xlayer";
import type { XConnectDto } from "@/lib/xv2";

const TONE: Record<XConnectDto["status"], string> = { LISTED: "border-river-deep text-river-deep", ELIGIBLE: "border-river-deep text-river-deep", READ_ONLY: "border-pine", UNSUPPORTED: "border-line text-muted" };

/** Connect: what DAM.FUN can and cannot do for a token that already exists on X Layer. Looking needs no wallet and changes nothing. */
export function XConnect() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const q = params.get("q") ?? "";
  const [text, setText] = useState(q);
  const [hash, setHash] = useState("");
  useEffect(() => setText(q), [q]);
  const config = useXConfig();
  const examples = useQuery({ queryKey: ["x", "v2", "connect-examples"], queryFn: () => api<{ items: Array<{ id: string; label: string; address: string }> }>("/v1/x/connect/examples"), staleTime: 300_000 });
  const valid = /^0x[0-9a-fA-F]{40}$/.test(q);
  const result = useQuery({ queryKey: ["x", "v2", "connect", q.toLowerCase()], queryFn: () => api<XConnectDto>(`/v1/x/connect/${q}`), enabled: valid, retry: false });
  const list = useMutation({
    mutationFn: () => api<XToken>("/v1/x/tokens", { method: "POST", body: { hash: hash.trim() } }),
    onSuccess: (token) => router.push(`/x/${token.address}`),
  });
  const go = (next: string) => router.replace(next ? `${pathname}?q=${encodeURIComponent(next)}` : pathname, { scroll: false });
  const r = result.data;
  const hashValid = /^0x[0-9a-fA-F]{64}$/.test(hash.trim());
  return (
    <div className="container-page pt-10">
      <h1 className="text-5xl">Connect an existing token</h1>
      <p className="mt-3 max-w-[68ch] text-lg">Paste the address of a token on X Layer to see what DAM.FUN can do for it. Looking asks for no wallet and changes nothing.</p>
      <form
        className="mt-6 flex flex-wrap gap-2"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go(text.trim());
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Token address" placeholder="0x token address" className="tabular h-11 min-w-0 flex-1 rounded-md border-2 border-pine bg-surface px-3" autoComplete="off" spellCheck={false} />
        <button type="submit" className={buttonStyles({ size: "md" })}>
          Check
        </button>
      </form>
      {q && !valid && <p className="mt-3 font-semibold text-bad" role="alert">That is not an X Layer address. It starts with 0x and has 40 more characters.</p>}
      {(examples.data?.items.length ?? 0) > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Simulated examples:</span>
          {examples.data!.items.map((e) => (
            <button key={e.id} type="button" onClick={() => go(e.address)} className="rounded-md border-2 border-pine bg-surface px-2.5 py-1 font-semibold hover:bg-paper-2">
              {e.label}
            </button>
          ))}
        </div>
      )}

      {valid && result.isLoading && <div className="mt-6 h-56 animate-pulse rounded-lg bg-paper-2" aria-busy />}
      {valid && result.isError && <p className="sheet mt-6 p-6">The address could not be checked: the API did not answer.</p>}
      {r && (
        <section className="sheet mt-6 p-6" aria-label="Result">
          <div className="flex flex-wrap items-center gap-3">
            <span className={cn("rounded-sm border-2 px-2 text-sm font-extrabold", TONE[r.status])}>{r.label}</span>
            <h2 className="tabular text-xl break-all">{r.token.name ? `${r.token.name} $${r.token.symbol}` : r.mint}</h2>
          </div>
          <ul className="mt-3 grid max-w-[72ch] gap-1.5">
            {r.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          {(r.token.receiver || r.token.split || r.token.taxBuyBps !== null) && (
            <dl className="mt-4 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              {r.token.taxBuyBps !== null && (
                <div className="contents">
                  <dt className="font-semibold">Tax</dt>
                  <dd className="tabular">
                    {fmtPct(r.token.taxBuyBps)} on buys, {fmtPct(r.token.taxSellBps)} on sells
                  </dd>
                </div>
              )}
              {r.token.split && (
                <div className="contents">
                  <dt className="font-semibold">Split its contracts report</dt>
                  <dd className="tabular">
                    {fmtPct(r.token.split.burnBps)} burned, {fmtPct(r.token.split.liquidityBps)} to liquidity, {fmtPct(r.token.split.bigDamBps)} to the receiver
                  </dd>
                </div>
              )}
              {r.token.receiver && (
                <div className="contents">
                  <dt className="font-semibold">Receiver</dt>
                  <dd className="tabular break-all">{r.token.receiver}</dd>
                </div>
              )}
            </dl>
          )}
          {r.status === "LISTED" && (
            <Link href={`/x/${r.mint}`} className={`${buttonStyles({ size: "md" })} mt-4`}>
              Open the token
            </Link>
          )}
          {r.status === "ELIGIBLE" && (
            <div className="mt-5 border-t-2 border-pine pt-4">
              <h3 className="text-lg">List it</h3>
              <p className="mt-1 max-w-[66ch] text-sm">{r.next}</p>
              {config.data?.simulated ? (
                <p className="mt-2 max-w-[66ch] text-sm text-muted">The demo cannot read X Layer, so a transaction cannot be listed here.</p>
              ) : (
                <form
                  className="mt-3 flex flex-wrap gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (hashValid) list.mutate();
                  }}
                >
                  <input value={hash} onChange={(e) => setHash(e.target.value)} aria-label="Launch transaction" placeholder="0x launch transaction" className="tabular h-11 min-w-0 flex-1 rounded-md border-2 border-pine bg-surface px-3" autoComplete="off" spellCheck={false} />
                  <button type="submit" disabled={!hashValid || list.isPending} className={buttonStyles({ size: "md" })}>
                    {list.isPending ? "Reading X Layer" : "List this token"}
                  </button>
                </form>
              )}
              {list.isError && <p className="mt-2 font-semibold text-bad" role="alert">{list.error instanceof ApiError ? list.error.message : "The transaction could not be read."}</p>}
            </div>
          )}
          <ul className="mt-5 grid max-w-[72ch] list-disc gap-1 pl-5 text-sm text-muted">
            {r.consequences.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
