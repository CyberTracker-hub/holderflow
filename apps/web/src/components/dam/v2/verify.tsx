"use client";

import { buttonStyles, cn } from "@holderflow/ui/variants";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { fmtPct, ticker, useDamStatus, useRiver, utcStamp } from "@/lib/dam";
import { shortAddr, type ShieldDto } from "@/lib/v2";

function Check({ ok, title, text }: { ok: boolean | null; title: string; text: string }) {
  const tone = ok === true ? "border-river-deep" : ok === false ? "border-bad" : "border-line";
  return (
    <li className={cn("border-l-4 pl-3", tone)}>
      <p className="font-semibold">
        <span className={cn("tabular mr-2 inline-block min-w-16 rounded-sm border-2 px-1.5 text-center text-sm font-extrabold", ok === true ? "border-river-deep text-river-deep" : ok === false ? "border-bad text-bad" : "border-line text-muted")}>{ok === true ? "Yes" : ok === false ? "No" : "Unknown"}</span>
        {title}
      </p>
      <p className="mt-1 text-sm text-muted">{text}</p>
    </li>
  );
}

/** Verify launch: were these the terms DAM approved, and does the token's setup still match them? Three separate answers. */
export function VerifyLaunch() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const q = params.get("q") ?? "";
  const tamper = params.get("tamper");
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const status = useDamStatus();
  const river = useRiver("");
  const result = useQuery({ queryKey: ["dam", "v2", "shield", q, tamper], queryFn: () => api<ShieldDto>(`/v1/dam/shield/${encodeURIComponent(q)}${tamper ? `?tamper=${tamper}` : ""}`), enabled: q.length > 0, retry: false });
  const go = (next: { q?: string; tamper?: string | null }) => {
    const query = new URLSearchParams();
    const nq = next.q ?? q;
    if (nq) query.set("q", nq);
    const nt = next.tamper === undefined ? tamper : next.tamper;
    if (nt) query.set("tamper", nt);
    router.replace(`${pathname}${query.toString() ? `?${query.toString()}` : ""}`, { scroll: false });
  };
  const s = result.data;
  const demo = status.data?.simulated === true;
  const example = (river.data?.items ?? []).find((d) => d.split.status === "LOCKED_80_20");
  return (
    <div className="container-page pt-10">
      <h1 className="text-5xl">Verify launch</h1>
      <p className="mt-3 max-w-[68ch] text-lg">When a token is launched through DAM, the terms DAM approved are signed. Paste a mint or a transaction to check that signature, and to see whether the token&apos;s setup still matches what was signed.</p>
      <form
        className="mt-6 flex flex-wrap gap-2"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: text.trim(), tamper: null });
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Mint or transaction" placeholder="Mint or transaction" className="tabular h-11 min-w-0 flex-1 rounded-md border-2 border-pine bg-surface px-3" autoComplete="off" spellCheck={false} />
        <button type="submit" className={buttonStyles({ size: "md" })}>
          Verify
        </button>
      </form>
      {!q && example && demo && (
        <p className="mt-3 text-sm">
          Try it with{" "}
          <button type="button" onClick={() => go({ q: example.mint, tamper: null })} className="font-semibold text-river-deep underline underline-offset-4">
            {ticker(example)} from the test data
          </button>
          .
        </p>
      )}

      {q && result.isLoading && <div className="mt-6 h-64 animate-pulse rounded-lg bg-paper-2" aria-busy />}
      {q && result.isError && <p className="sheet mt-6 p-6">{(result.error as { status?: number }).status === 404 ? "No launch was found for this mint or transaction. Paste the whole mint or the whole signature." : "The check could not be made: the API did not answer."}</p>}
      {s && !s.available && (
        <section className="sheet mt-6 p-6" aria-label="Result">
          <h2 className="text-2xl">No signed terms for this token</h2>
          <p className="mt-2 max-w-[66ch]">{s.reason}</p>
          <Link href={`/dam/${s.mint}`} className={`${buttonStyles({ variant: "secondary" })} mt-4`}>
            Open the dam
          </Link>
        </section>
      )}
      {s && s.available && s.checks && s.attestation && (
        <>
          <section className="sheet mt-6 p-6" aria-label="Result">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl">
                {s.name ?? "Token"} {s.symbol && <span className="tabular text-muted">${s.symbol}</span>}
              </h2>
              <div className="flex flex-wrap gap-2">
                <span className="rounded-sm border-2 border-pine px-2 text-sm font-bold">{s.enforcementLabel}</span>
                {s.key?.test && <span className="rounded-sm border-2 border-signal px-2 text-sm font-extrabold text-[#b8410f]">{s.key.label}</span>}
              </div>
            </div>
            {s.tampered && (
              <p className="mt-3 border-l-4 border-warn pl-3 font-semibold" role="status">
                This is a copy of the receipt with one thing changed after signing ({s.tampered === "recipient" ? "a receiver" : s.tampered === "split" ? "the 80/20 split" : "the network"}), to show what a changed receipt looks like.
              </p>
            )}
            <ul className="mt-4 grid gap-4">
              <Check ok={s.checks.signatureValid && s.checks.keyValidAtIssue} title="The signature is valid" text={s.checks.signatureValid ? `Signed with ${s.key?.algorithm} (${s.key?.standard}) by key ${s.key?.keyId}, which was DAM's key when the terms were issued.` : "The signature does not match these terms. They were changed after signing, or signed by another key."} />
              <Check ok={s.checks.setupMatches} title="The token's registered setup matches the signed terms" text={s.checks.setupMatches === null ? "The registered setup could not be read, so it could not be compared." : s.checks.setupMatches ? "The receivers and their shares registered for this token are the ones that were signed." : (s.differences ?? []).join(" ")} />
              <Check ok={s.checks.enforcedOnChain} title="The approval was enforced on the chain" text="No. Nothing on the chain checks this signature. It is an attestation kept off the chain: it shows what DAM approved, and does not stop a transaction that differs." />
            </ul>
            <p className="mt-4 max-w-[70ch] text-sm">
              {s.checks.validAsRecord ? "As a record of what was approved, this stays checkable for good. " : ""}
              {s.expired ? "The approval itself expired shortly after it was issued and can never be used for a new launch." : s.usableForNewLaunch ? "The approval has not been used yet." : ""}
            </p>
            <p className="mt-2 max-w-[70ch] text-sm text-muted">{s.note} The signature covers DAM&apos;s approval only. It says nothing about any wallet, token, vault or network being protected against anything.</p>
            {demo && (
              <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Show a changed copy">
                {(
                  [
                    [null, "The receipt as signed"],
                    ["recipient", "With a changed receiver"],
                    ["split", "With 70/30 instead of 80/20"],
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

          <section className="sheet mt-5 p-6" aria-label="Signed terms">
            <h2 className="text-xl">The terms that were signed</h2>
            <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              {(
                [
                  ["Network", s.attestation.terms.network],
                  ["Program", s.attestation.terms.programId],
                  ["Mint", s.attestation.terms.mint],
                  ["Creator", s.attestation.terms.creator],
                  ...s.attestation.terms.recipients.map((r) => [r.role === "OWN_DAM" ? "The token's own dam" : "The Big DAM", `${fmtPct(r.shareBps)} to ${shortAddr(r.address)}`] as [string, string]),
                  ["Rules", s.attestation.terms.ruleVersion],
                  ["Issued", utcStamp(s.attestation.terms.issuedAt)],
                  ["Expired", utcStamp(s.attestation.terms.expiresAt)],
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
              <summary className="cursor-pointer font-semibold">The exact text and the signature</summary>
              <p className="mt-2 text-sm text-muted">Anyone can check this without DAM: verify the signature over the text below with the public key from the API (GET /v1/dam/shield/keys), using any ML-DSA-65 implementation.</p>
              <pre className="tabular mt-2 max-h-48 overflow-auto rounded-md border-2 border-line bg-paper-2 p-3 text-xs break-all whitespace-pre-wrap">{s.signedText ?? "The terms are malformed and have no signable text."}</pre>
              <pre className="tabular mt-2 max-h-24 overflow-auto rounded-md border-2 border-line bg-paper-2 p-3 text-xs break-all whitespace-pre-wrap">{s.attestation.signature}</pre>
            </details>
          </section>
        </>
      )}
    </div>
  );
}
