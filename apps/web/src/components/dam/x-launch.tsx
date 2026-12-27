"use client";

import { DAM_SPLIT, LaunchError, TAX_RATES, buildLaunchParams, explorerTx, launchTransaction, saltSeed, searchSalt, type LaunchParams } from "@holderflow/xlayer";
import { buttonStyles } from "@holderflow/ui/variants";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Beaver } from "@/components/dam/art";
import { SimStamp } from "@/components/dam/bits";
import { api } from "@/lib/api";
import { connectXLayer, percent, reportLaunch, sendFromWallet, shortAddress, simulateOnChain, uploadMeta, useXConfig, walletMessage, type XToken } from "@/lib/xlayer";

const OKB = 10n ** 18n;
/** "0.25" → wei. Null when it is not an amount. */
function parseOkb(text: string): bigint | null {
  const t = text.trim();
  if (t === "") return 0n;
  if (!/^\d{1,9}(\.\d{1,18})?$/.test(t)) return null;
  const [whole, fraction = ""] = t.split(".");
  return BigInt(whole!) * OKB + BigInt(fraction.padEnd(18, "0"));
}

/** Finds the salt in slices, so the page keeps answering while it searches. */
async function findSalt(creator: string, symbol: string, onProgress: (tried: number) => void): Promise<{ salt: `0x${string}`; address: string }> {
  let from = saltSeed(creator, symbol, Date.now());
  for (let tried = 0; ; ) {
    const step = searchSalt(from, 2_000);
    tried += step.iterations;
    if (step.address) return { salt: step.salt, address: step.address };
    from = step.salt;
    onProgress(tried);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

type Stage = { at: "form" } | { at: "working"; label: string } | { at: "review"; account: string; params: LaunchParams; address: string; gas: bigint } | { at: "sent"; hash: string } | { at: "done"; token: XToken };

export function XLaunch() {
  const config = useXConfig();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: "", symbol: "", description: "", website: "", twitter: "", telegram: "", taxRate: 300, firstBuy: "" });
  const [image, setImage] = useState<File | null>(null);
  const [stage, setStage] = useState<Stage>({ at: "form" });
  const [error, setError] = useState<string | null>(null);
  const [understood, setUnderstood] = useState(false);
  const busy = useRef(false);

  const cfg = config.data;
  const simulated = cfg?.simulated ?? false;
  const firstBuy = parseOkb(form.firstBuy);
  const missing = !form.name.trim() ? "Enter a name." : !form.symbol ? "Enter a ticker." : firstBuy === null ? "The first buy must be an amount in OKB, or empty." : !simulated && !image ? "Choose an image." : null;
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));
  const working = (label: string) => setStage({ at: "working", label });

  async function run(task: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(e instanceof LaunchError ? e.message : walletMessage(e));
      setStage((s) => (s.at === "working" ? { at: "form" } : s));
    } finally {
      busy.current = false;
    }
  }

  /** Everything up to the wallet's question: connect, store the image, find the address, try the launch against the chain. */
  const prepare = () =>
    run(async () => {
      if (!cfg?.bigDam) throw new LaunchError("Launching on X Layer is not set up on this site yet.");
      working("Connecting your wallet");
      const account = await connectXLayer();
      working("Storing the image");
      const meta = await uploadMeta({ image: image!, description: form.description, website: form.website, twitter: form.twitter, telegram: form.telegram });
      const found = await findSalt(account, form.symbol, (tried) => working(`Finding the token's address (${tried.toLocaleString("en-US")} tried)`));
      const params = buildLaunchParams({ name: form.name, symbol: form.symbol, meta, taxRate: form.taxRate, firstBuy: firstBuy ?? 0n, bigDam: cfg.bigDam, salt: found.salt });
      working("Trying the launch against X Layer, without sending it");
      const gas = await simulateOnChain(account, launchTransaction(params));
      setUnderstood(false);
      setStage({ at: "review", account, params, address: found.address, gas });
    });

  const send = (review: Extract<Stage, { at: "review" }>) =>
    run(async () => {
      const hash = await sendFromWallet(review.account, launchTransaction(review.params), review.gas);
      setStage({ at: "sent", hash });
      const token = await reportLaunch(hash);
      await queryClient.invalidateQueries({ queryKey: ["x"] });
      setStage({ at: "done", token });
    });

  const simulate = () =>
    run(async () => {
      const creator = "0x000000000000000000000000000000000051A7ED";
      const found = await findSalt(creator, form.symbol, (tried) => working(`Finding the token's address (${tried.toLocaleString("en-US")} tried)`));
      const token = await api<XToken>("/v1/x/demo/launch", { method: "POST", body: { name: form.name, symbol: form.symbol, taxRate: form.taxRate, creator, salt: found.salt } });
      await queryClient.invalidateQueries({ queryKey: ["x"] });
      router.push(`/x/${token.address}`);
    });

  const field = "h-11 w-full rounded-md border-2 border-pine bg-surface px-3";
  return (
    <div className="container-page pt-10">
      <header className="grid items-end gap-8 lg:grid-cols-[1fr_auto]">
        <div>
          <h1 className="text-5xl md:text-6xl">Launch on X Layer</h1>
          <p className="mt-3 max-w-[62ch] text-lg">
            The token is created on Flap, in one transaction from your own wallet. A tax on each trade builds its dam. Flap takes its own fee from the tax first; of the rest, {percent(DAM_SPLIT.burnBps)} is burned, {percent(DAM_SPLIT.liquidityBps)} is added as liquidity that nobody can take out, and {percent(DAM_SPLIT.bigDamBps)} goes to The Big DAM.
          </p>
          {simulated && <SimStamp className="mt-3" />}
        </div>
        <Beaver pose="place" className="hidden h-40 w-auto lg:block" />
      </header>

      {config.isError ? (
        <p className="sheet mt-8 p-6">The site could not read its X Layer settings: the API did not answer.</p>
      ) : cfg && !cfg.enabled ? (
        <p className="sheet mt-8 p-6">Launching on X Layer is not set up on this site yet: The Big DAM has no address there.</p>
      ) : stage.at === "done" ? (
        <section className="sheet mt-8 p-6" aria-live="polite">
          <h2 className="text-2xl">
            {stage.token.name} is launched
          </h2>
          <p className="mt-2">The chain shows the token with the DAM split. It is listed now.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link href={`/x/${stage.token.address}`} className={buttonStyles({})}>
              Open its page
            </Link>
            <a href={explorerTx(stage.token.txHash)} target="_blank" rel="noreferrer" className={buttonStyles({ variant: "secondary" })}>
              See the transaction
            </a>
          </div>
        </section>
      ) : stage.at === "sent" ? (
        <section className="sheet mt-8 p-6" aria-live="polite">
          <h2 className="text-2xl">Sent. Waiting for X Layer</h2>
          <p className="mt-2">
            Your wallet sent the transaction. The token is listed as soon as the chain shows it.{" "}
            <a href={explorerTx(stage.hash)} target="_blank" rel="noreferrer" className="font-semibold text-river-deep underline">
              Follow it on the explorer
            </a>
            .
          </p>
          {error && <p className="mt-3 font-semibold text-bad" role="alert">{error} The transaction itself is not affected: check it on the explorer.</p>}
        </section>
      ) : stage.at === "review" ? (
        <section className="sheet mt-8 grid gap-5 p-6" aria-label="Review before signing">
          <h2 className="text-2xl">Review before you sign</h2>
          <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-[auto_1fr]">
            {[
              ["Token", `${stage.params.name} ($${stage.params.symbol})`],
              ["Its address will be", stage.address],
              ["Created by", `your wallet ${shortAddress(stage.account)}, on Flap's contract ${shortAddress(cfg?.portal ?? "")}`],
              ["Tax on each buy and sell", percent(stage.params.buyTaxRate)],
              ["Of that tax, after Flap's fee", `${percent(stage.params.deflationBps)} burned, ${percent(stage.params.lpBps)} to liquidity (LP tokens to the dead address), ${percent(stage.params.mktBps)} to The Big DAM ${shortAddress(stage.params.beneficiary)}`],
              ["Your first buy", stage.params.quoteAmt === 0n ? "none" : `${form.firstBuy} OKB, in the same transaction`],
              ["Network fee", `about ${stage.gas.toLocaleString("en-US")} gas, paid in OKB; your wallet shows the price`],
            ].map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="font-semibold">{label}</dt>
                <dd className="tabular break-all">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="max-w-[70ch]">
            This cannot be undone. The token, the tax and the split are written in when the token is created, and neither you nor DAM.FUN can change them afterwards. Flap&apos;s contracts carry it out: Flap takes its own fee from the tax before the split, and Flap&apos;s administrators can change the address that receives The Big DAM&apos;s share. DAM.FUN holds no key and cannot step in. The launch was tried against X Layer a moment ago and would have gone through.
          </p>
          <label className="flex items-start gap-3">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1 size-5 accent-[#192E27]" />
            <span>I understand that the launch and its split are permanent.</span>
          </label>
          {error && <p className="font-semibold text-bad" role="alert">{error}</p>}
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={!understood} onClick={() => void send(stage)} className={buttonStyles({ size: "lg" })}>
              Sign and launch
            </button>
            <button type="button" onClick={() => setStage({ at: "form" })} className={buttonStyles({ variant: "secondary", size: "lg" })}>
              Back
            </button>
          </div>
        </section>
      ) : (
        <form className="sheet mt-8 grid gap-5 p-6" onSubmit={(e) => e.preventDefault()} aria-label="New token">
          <div className="grid gap-5 sm:grid-cols-2">
            <label className="grid gap-1.5">
              <span className="font-semibold">Name</span>
              <input value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={32} autoComplete="off" className={field} />
            </label>
            <label className="grid gap-1.5">
              <span className="font-semibold">Ticker</span>
              <input value={form.symbol} onChange={(e) => set("symbol", e.target.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase())} maxLength={10} autoComplete="off" className={`tabular ${field}`} />
            </label>
          </div>
          <label className="grid gap-1.5">
            <span className="font-semibold">Description</span>
            <textarea value={form.description} onChange={(e) => set("description", e.target.value)} maxLength={500} rows={3} className="w-full rounded-md border-2 border-pine bg-surface px-3 py-2" />
          </label>
          <label className="grid gap-1.5">
            <span className="font-semibold">Image</span>
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => setImage(e.target.files?.[0] ?? null)} className="block w-full text-sm file:mr-3 file:h-10 file:rounded-md file:border-2 file:border-pine file:bg-surface file:px-3 file:font-semibold" />
            <span className="text-sm text-muted">PNG, JPEG, GIF or WebP, at most 4 MB. It is stored with Flap, where the token will be traded.</span>
          </label>
          <div className="grid gap-5 sm:grid-cols-3">
            {([["website", "Website"], ["twitter", "X"], ["telegram", "Telegram"]] as const).map(([key, label]) => (
              <label key={key} className="grid gap-1.5">
                <span className="font-semibold">{label} link</span>
                <input value={form[key]} onChange={(e) => set(key, e.target.value)} maxLength={200} placeholder="https://" inputMode="url" autoComplete="off" className={field} />
              </label>
            ))}
          </div>
          <fieldset className="grid gap-2">
            <legend className="font-semibold">Tax on each buy and sell</legend>
            <div className="flex flex-wrap gap-2">
              {TAX_RATES.map((rate) => (
                <button key={rate} type="button" aria-pressed={form.taxRate === rate} onClick={() => set("taxRate", rate)} className={buttonStyles({ variant: form.taxRate === rate ? "primary" : "secondary", size: "sm" })}>
                  {percent(rate)}
                </button>
              ))}
            </div>
            <p className="text-sm text-muted">
              Of every {percent(form.taxRate)}, Flap takes its own fee first. Of the rest: {percent(DAM_SPLIT.burnBps)} is burned, {percent(DAM_SPLIT.liquidityBps)} becomes permanent liquidity, {percent(DAM_SPLIT.bigDamBps)} goes to The Big DAM. Nothing of it is paid to you.
            </p>
          </fieldset>
          <label className="grid gap-1.5 sm:max-w-xs">
            <span className="font-semibold">Your first buy, in OKB (optional)</span>
            <input value={form.firstBuy} onChange={(e) => set("firstBuy", e.target.value)} inputMode="decimal" placeholder="0" autoComplete="off" className={`tabular ${field}`} />
          </label>
          {stage.at === "working" && <p role="status" className="font-semibold">{stage.label}…</p>}
          {error && <p className="font-semibold text-bad" role="alert">{error}</p>}
          <div className="flex flex-wrap items-center gap-3">
            {simulated ? (
              <button type="button" disabled={!!missing || stage.at === "working"} onClick={() => void simulate()} className={buttonStyles({ size: "lg" })}>
                Simulate launch
              </button>
            ) : (
              <button type="button" disabled={!!missing || stage.at === "working"} onClick={() => void prepare()} className={buttonStyles({ size: "lg" })}>
                Review before signing
              </button>
            )}
            {missing && <span className="text-sm text-muted">{missing}</span>}
          </div>
          <p className="text-sm text-muted">{simulated ? "This is the simulation: no wallet is asked, nothing is sent, and the token exists only in the local test data." : "Nothing is sent before you have seen the review and signed in your wallet."}</p>
        </form>
      )}
    </div>
  );
}
