"use client";

import { buttonStyles, cn } from "@holderflow/ui/variants";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { MINT_RE } from "@/lib/dam";
import { shortAddr, type ConnectDto } from "@/lib/v2";

const TONE: Record<ConnectDto["status"], string> = { ELIGIBLE: "border-river-deep text-river-deep", READ_ONLY: "border-pine text-pine", UNSUPPORTED: "border-warn text-warn" };

/** Connect existing token: what DAM could do for a token that is already launched, found out before any wallet is connected. */
export function ConnectToken() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const mint = params.get("mint") ?? "";
  const [text, setText] = useState(mint);
  useEffect(() => setText(mint), [mint]);
  const valid = MINT_RE.test(mint);
  const result = useQuery({ queryKey: ["dam", "v2", "connect", mint], queryFn: () => api<ConnectDto>(`/v1/dam/connect/${mint}`), enabled: valid, retry: false });
  const examples = useQuery({ queryKey: ["dam", "v2", "connect", "examples"], queryFn: () => api<{ items: Array<{ id: string; label: string; mint: string }> }>("/v1/dam/connect/examples") });
  const go = (next: string) => router.replace(next ? `${pathname}?mint=${next}` : pathname, { scroll: false });
  const r = result.data;
  return (
    <div className="container-page pt-10">
      <h1 className="text-5xl">Connect existing token</h1>
      <p className="mt-3 max-w-[68ch] text-lg">Paste the mint of a token that is already launched. You will see what DAM can do for it and why, before you connect anything. Looking changes nothing.</p>
      <form
        className="mt-6 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          go(text.trim());
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Solana mint" placeholder="Solana mint address" className="tabular h-11 min-w-0 flex-1 rounded-md border-2 border-pine bg-surface px-3" autoComplete="off" spellCheck={false} />
        <button type="submit" className={buttonStyles({ size: "md" })}>
          Check
        </button>
      </form>
      {mint && !valid && <p className="mt-3 font-semibold text-bad" role="alert">That is not a Solana mint address. Paste the whole address.</p>}
      {(examples.data?.items.length ?? 0) > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">Examples from the test data:</span>
          {examples.data!.items.map((x) => (
            <button key={x.id} type="button" onClick={() => go(x.mint)} className="font-semibold text-river-deep underline underline-offset-4">
              {x.label}
            </button>
          ))}
        </div>
      )}

      {valid && result.isLoading && <div className="mt-6 h-64 animate-pulse rounded-lg bg-paper-2" aria-busy />}
      {valid && result.isError && <p className="sheet mt-6 p-6">The token could not be checked: the API did not answer.</p>}
      {r && (
        <>
          <section className="sheet mt-6 p-6" aria-label="Result">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl">
                {r.token.name ?? "Unknown token"} {r.token.symbol && <span className="tabular text-muted">${r.token.symbol}</span>}
              </h2>
              <span className={cn("rounded-sm border-2 px-2.5 py-0.5 text-lg font-extrabold", TONE[r.status])}>{r.label}</span>
            </div>
            <ul className="mt-3 grid max-w-[72ch] list-disc gap-1.5 pl-5">
              {r.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
            <dl className="mt-4 grid gap-x-8 gap-y-1.5 text-sm sm:grid-cols-[auto_1fr]">
              {(
                [
                  ["Network", r.token.network ?? "Not found"],
                  ["Token program", r.token.tokenProgram ?? "Not read"],
                  ["Pool", r.token.pool ? shortAddr(r.token.pool) : "None found"],
                  ["Fee source", r.token.feeSource === "PUMP_CREATOR_FEES" ? "Pump creator fees" : "None DAM can read"],
                  ["Who may still change the fee receivers", r.token.feeAuthority ? shortAddr(r.token.feeAuthority) : "Nobody, or not read"],
                ] as Array<[string, string]>
              ).map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="font-semibold">{label}</dt>
                  <dd className="tabular">{value}</dd>
                </div>
              ))}
            </dl>
            {r.token.knownHere && (
              <Link href={`/dam/${r.mint}`} className={`${buttonStyles({ variant: "secondary" })} mt-4`}>
                Open its dam
              </Link>
            )}
          </section>

          {r.features.length > 0 && (
            <section className="sheet mt-5 p-6" aria-label="What can be turned on">
              <h2 className="text-xl">What can be turned on</h2>
              <ul className="ledger mt-2 grid">
                {r.features.map((f) => (
                  <li key={f.name} className="grid gap-x-4 py-2 sm:grid-cols-[14rem_5rem_1fr]">
                    <span className="font-semibold">{f.name}</span>
                    <span className={cn("font-bold", f.available ? "text-river-deep" : "text-muted")}>{f.available ? "Yes" : "No"}</span>
                    <span className="text-sm text-muted">{f.reason}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="sheet mt-5 p-6" aria-label="What it would change">
            <h2 className="text-xl">What turning it on would change</h2>
            <ul className="mt-2 grid max-w-[72ch] list-disc gap-1.5 pl-5">
              {r.consequences.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            {r.proofNeeded && (
              <p className="mt-4 max-w-[72ch] border-l-4 border-pine pl-3">
                <b>Proof of control needed:</b> {r.proofNeeded}
              </p>
            )}
            <p className="mt-4 max-w-[72ch] text-sm text-muted">This page only reads. It asks for no wallet, takes over no fees, changes no earlier agreement and creates no new mint. Making a change goes through the Launch and Register pages, signed by the authority named above.</p>
          </section>
        </>
      )}

      <section className="mt-10 border-t-2 border-pine pt-5" aria-label="For developers">
        <h2 className="text-2xl">For developers: the read API</h2>
        <p className="mt-2 max-w-[70ch]">Everything on a dam&apos;s page is available as JSON under <code className="tabular">/v1/dam</code>: tokens, events and receipts, the fee split, market figures, the liquidity score, signed launch terms and this check. It is read-only and needs no key. Amounts are integer strings in base units, times are UTC, and every answer says which network it is from and whether it is simulated.</p>
        <p className="mt-2 max-w-[70ch] text-sm text-muted">The full list with example answers, paging, limits and errors is in the repository: docs/API-V2.md.</p>
      </section>
    </div>
  );
}
