"use client";

import { explorerTx } from "@holderflow/xlayer";
import { buttonStyles, cn } from "@holderflow/ui/variants";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { fmtPct, utcStamp } from "@/lib/dam";
import { shortAddr } from "@/lib/v2";
import { useXTokens } from "@/lib/xlayer";
import type { XShieldDto } from "@/lib/xv2";

function Check({ ok, title, text }: { ok: boolean | null; title: string; text: string }) {
  return (
    <li className={cn("border-l-4 pl-3", ok === true ? "border-river-deep" : ok === false ? "border-bad" : "border-line")}>
      <p className="font-semibold">
        <span className={cn("tabular mr-2 inline-block min-w-16 rounded-sm border-2 px-1.5 text-center text-sm font-extrabold", ok === true ? "border-river-deep text-river-deep" : ok === false ? "border-bad text-bad" : "border-line text-muted")}>{ok === true ? "Yes" : ok === false ? "No" : "Unknown"}</span>
        {title}
      </p>
      <p className="mt-1 text-sm text-muted">{text}</p>
    </li>
  );
}
const ROLE: Record<string, string> = { BIG_DAM: "The Big DAM", BURN: "Burned", LIQUIDITY: "Liquidity, for good" };

/** Verify a launch on X Layer: does the token's own setup still say the DAM split, and were these the terms DAM signed? Separate answers. */
export function XVerify() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const q = params.get("q") ?? "";
  const tamper = params.get("tamper");
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const tokens = useXTokens();
  const result = useQuery({ queryKey: ["x", "v2", "shield", q, tamper], queryFn: () => api<XShieldDto>(`/v1/x/shield/${encodeURIComponent(q)}${tamper ? `?tamper=${tamper}` : ""}`), enabled: q.length > 0, retry: false });
  const go = (next: { q?: string; tamper?: string | null }) => {
    const query = new URLSearchParams();
    const nq = next.q ?? q;
    if (nq) query.set("q", nq);
    const nt = next.tamper === undefined ? tamper : next.tamper;
    if (nt) query.set("tamper", nt);
    router.replace(`${pathname}${query.toString() ? `?${query.toString()}` : ""}`, { scroll: false });
  };
  const s = result.data;
  const example = tokens.data?.items[0];
  const status = (result.error as { status?: number } | null)?.status;
  return (
    <div className="container-page pt-10">
      <h1 className="text-5xl">Verify launch</h1>
      <p className="mt-3 max-w-[68ch] text-lg">Paste a token address or its launch transaction. You get two things: whether the token&apos;s own contracts still report the DAM split, and whether the terms DAM signed for the launch are intact.</p>
      <form
        className="mt-6 flex flex-wrap gap-2"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: text.trim(), tamper: null });
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Token address or launch transaction" placeholder="0x address or launch transaction" className="tabular h-11 min-w-0 flex-1 rounded-md border-2 border-pine bg-surface px-3" autoComplete="off" spellCheck={false} />
        <button type="submit" className={buttonStyles({ size: "md" })}>
          Verify
        </button>
      </form>
      {!q && example && (
        <p className="mt-3 text-sm">
          Try it with{" "}
          <button type="button" onClick={() => go({ q: example.address, tamper: null })} className="font-semibold text-river-deep underline underline-offset-4">
            ${example.symbol}, the newest launch
          </button>
          .
        </p>
      )}

      {q && result.isLoading && <div className="mt-6 h-64 animate-pulse rounded-lg bg-paper-2" aria-busy />}
      {q && result.isError && <p className="sheet mt-6 p-6">{status === 404 ? "No DAM launch was found for this address or transaction." : status === 400 ? "That is not a token address or a transaction. Paste the whole thing, starting with 0x." : "The check could not be made: the API did not answer."}</p>}
      {s && (
        <>
          <section className="sheet mt-6 p-6" aria-label="Result">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl">
                {s.name} <span className="tabular text-muted">${s.symbol}</span>
              </h2>
              <div className="flex flex-wrap gap-2">
                <span className="rounded-sm border-2 border-pine px-2 text-sm font-bold">{s.enforcementLabel}</span>
                {s.key?.test && <span className="rounded-sm border-2 border-signal px-2 text-sm font-extrabold text-[#b8410f]">{s.key.label}</span>}
              </div>
            </div>
            {s.tampered && (
              <p className="mt-3 border-l-4 border-warn pl-3 font-semibold" role="status">
                This is a copy of the signed terms with one thing changed after signing ({s.tampered === "recipient" ? "the receiver" : s.tampered === "split" ? "the split" : "the network"}), to show what changed terms look like.
              </p>
            )}
            <ul className="mt-4 grid gap-4">
              <Check
                ok={s.chain.matches}
                title="The token's contracts report the DAM split, with The Big DAM as receiver"
                text={s.chain.matches === null ? (s.simulated ? "A simulated token has no contracts to ask. In the simulation the split is the one it was launched with." : "X Layer did not answer for the split or the receiver, so this could not be compared. That is not a yes.") : s.chain.matches ? "Asked from the token and its tax processor just now: 40% burned, 40% to liquidity, 20% to The Big DAM." : s.chain.differences.join(" ")}
              />
              {s.available && s.checks ? (
                <>
                  <Check ok={s.checks.signatureValid && s.checks.keyValidAtIssue} title="DAM's signature on the launch terms is valid" text={s.checks.signatureValid ? `Signed with ${s.key?.algorithm} (${s.key?.standard}) by key ${s.key?.keyId}.` : "The signature does not match these terms. They were changed after signing, or signed by another key."} />
                  <Check ok={s.checks.setupMatches} title="The signed terms are the DAM split for this token" text={s.checks.setupMatches ? "The receiver and the three shares that were signed are the ones a DAM launch has." : (s.differences ?? []).join(" ")} />
                </>
              ) : (
                <Check ok={null} title="DAM's signature on the launch terms" text={s.reason ?? "Nothing was signed."} />
              )}
              <Check ok={false} title="The signature is enforced on the chain" text={s.enforcementNote} />
            </ul>
            {s.note && <p className="mt-4 max-w-[70ch] text-sm text-muted">{s.note} The signature covers DAM&apos;s approval of these terms only. It says nothing about any wallet, token or network being protected against anything.</p>}
            <p className="mt-3 max-w-[70ch] text-sm">Flap&apos;s administrators can change a token&apos;s receiver after launch. The first answer above is asked again each time this page is opened, so a change shows here.</p>
            <div className="mt-4 flex flex-wrap gap-3">
              <Link href={`/x/${s.mint}`} className={buttonStyles({ variant: "secondary", size: "sm" })}>
                Open the token
              </Link>
              {s.launchTx && (
                <a href={explorerTx(s.launchTx)} target="_blank" rel="noreferrer noopener" className={buttonStyles({ variant: "secondary", size: "sm" })}>
                  The launch transaction
                </a>
              )}
            </div>
            {s.available && s.simulated && (
              <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Show a changed copy">
                {(
                  [
                    [null, "The terms as signed"],
                    ["recipient", "With a changed receiver"],
                    ["split", "With 60% to the receiver"],
                    ["network", "With another network"],
                  ] as const
                ).map(([id, label]) => (
                  <button key={label} type="button" aria-pressed={(tamper ?? null) === id} onClick={() => go({ tamper: id })} className={cn("h-9 rounded-md border-2 border-pine px-3 text-sm font-semibold", (tamper ?? null) === id ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2")}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </section>

          {s.available && s.attestation && (
            <section className="sheet mt-5 p-6" aria-label="Signed terms">
              <h2 className="text-xl">The terms that were signed</h2>
              <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
                {(
                  [
                    ["Network", s.attestation.terms.network],
                    ["Flap's Portal", s.attestation.terms.programId],
                    ["Token", s.attestation.terms.mint],
                    ["Creator", s.attestation.terms.creator],
                    ...s.attestation.terms.recipients.map((r) => [ROLE[r.role] ?? r.role, `${fmtPct(r.shareBps)} of the tax, to ${shortAddr(r.address)}`] as [string, string]),
                    ["Rules", s.attestation.terms.ruleVersion],
                    ["Issued", utcStamp(s.attestation.terms.issuedAt)],
                    ["Used once", s.attestation.terms.nonce],
                  ] as Array<[string, string]>
                ).map(([label, value], index) => (
                  <div key={`${label}${index}`} className="contents">
                    <dt className="font-semibold">{label}</dt>
                    <dd className="tabular break-all">{value}</dd>
                  </div>
                ))}
              </dl>
              <details className="mt-4">
                <summary className="cursor-pointer font-semibold">The exact text, the signature and the public key</summary>
                <p className="mt-2 text-sm text-muted">Anyone can check this without DAM: verify the signature over the text with the public key, using any ML-DSA-65 implementation.</p>
                <pre className="tabular mt-2 max-h-48 overflow-auto rounded-md border-2 border-line bg-paper-2 p-3 text-xs break-all whitespace-pre-wrap">{s.signedText ?? "The terms are malformed and have no signable text."}</pre>
                <pre className="tabular mt-2 max-h-24 overflow-auto rounded-md border-2 border-line bg-paper-2 p-3 text-xs break-all whitespace-pre-wrap">{s.attestation.signature}</pre>
                <pre className="tabular mt-2 max-h-24 overflow-auto rounded-md border-2 border-line bg-paper-2 p-3 text-xs break-all whitespace-pre-wrap">{s.key?.publicKey}</pre>
              </details>
            </section>
          )}
        </>
      )}
    </div>
  );
}
