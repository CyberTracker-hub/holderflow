"use client";

import { ModePicker, ModePreview, type LaunchMode } from "./v2/launch-modes";
import { buttonStyles } from "@holderflow/ui/variants";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Launch } from "@/app/launch/launch";
import { ApiError, api } from "@/lib/api";
import { MINT_RE, NETWORK_NAME, STAGE_TEXT, fmtPct, shortMint, useBigDam, useDam, useDamStatus } from "@/lib/dam";
import { Beaver } from "./art";
import { CopyMint, SimStamp } from "./bits";
import { ResponsiveDam } from "./dam-scene";

const KEY = "dam.sim-launch.v1";

interface Saved {
  launchKey: string;
  name: string;
  symbol: string;
}

/** What a creator is about to set up, in full, before anything is signed. */
function Preview({ symbol, simulated }: { symbol: string; simulated: boolean }) {
  const status = useDamStatus();
  const big = useBigDam();
  const split = status.data?.newLaunchSplit ?? null;
  const standard = split ? split.ownBps === 8_000 && split.bigDamBps === 2_000 : true;
  const bigDam = big.data?.dam ?? null;
  const rows: Array<[string, React.ReactNode]> = [
    ["The token's own dam", simulated ? "A simulated dam account, made when the token is." : "A new dam account, created when you register the token in the next step. You see its address before you sign the split."],
    ["The Big DAM", bigDam ? <span className="tabular break-all">{bigDam.vault ?? "Address not set"}{bigDam.symbol ? `, the dam of $${bigDam.symbol}` : ""}</span> : big.isLoading ? "Reading" : "Not set up in this environment. Without it no split can be locked, because a lock is permanent."],
    ["Fee split", split ? `${fmtPct(split.ownBps)} of creator fees to the token's own dam, ${fmtPct(split.bigDamBps)} to The Big DAM${standard ? "" : ". This is not DAM's standard 80/20: this deployment is configured differently"}` : "Could not be read"],
    ["What the dam does with its share", "Buybacks, liquidity and the Reservoir, by the liquidity level measured in the token's own market. See How it works."],
    ["Costs", simulated ? "None. Nothing in the simulation costs anything." : "Token creation: about 0.004 SOL in rent and network fees, shown exactly before you sign. The fee split: one more transaction and a small starter amount for the dam, both shown before you sign."],
    ["Rights you keep", "The token is yours as on any Pump launch. You can pause your dam's buybacks."],
    ["What cannot be undone", "Creating the token. The fee split: once made final, neither you nor DAM.FUN can change who receives the creator fees. What reaches the dam stays with the token; it is not paid back to the creator."],
  ];
  return (
    <div>
      <div className="sheet overflow-hidden bg-paper">
        <ResponsiveDam sections={[]} stage="TOKEN_CREATED" water={0.06} beaver="survey" title={`Preview: the dam of ${symbol ? `$${symbol}` : "your token"}, staked out and not built yet`} caption={symbol ? `$${symbol.toUpperCase()}: staked out` : "Your dam: staked out"} />
      </div>
      <dl className="ledger mt-4 border-y-2 border-pine">
        {rows.map(([k, v]) => (
          <div key={k} className="grid gap-x-6 gap-y-0.5 py-2.5 sm:grid-cols-[13rem_1fr]">
            <dt className="font-bold">{k}</dt>
            <dd className="text-sm">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-sm text-muted">Locked liquidity does not guarantee any pool value or any price. Buybacks do not guarantee a price or a return.</p>
    </div>
  );
}

function Step({ n, title, state, children }: { n: number; title: string; state: "done" | "now" | "later"; children?: React.ReactNode }) {
  return (
    <li className={`relative flex gap-4 pb-6 last:pb-0 ${state === "later" ? "opacity-45" : ""}`} aria-current={state === "now" ? "step" : undefined}>
      <span className="absolute top-8 bottom-0 left-[0.9375rem] border-l-[3px] border-dotted border-pine last:hidden" aria-hidden />
      <span className={`tabular relative z-10 grid size-8 shrink-0 place-items-center rounded-full border-2 border-pine font-bold ${state === "done" ? "bg-pine text-paper" : state === "now" ? "bg-signal" : "bg-surface"}`}>{state === "done" ? "✓" : n}</span>
      <div className="min-w-0 flex-1">
        <h3 className="text-xl">
          {title}
          {state === "done" && <span className="sr-only"> (done)</span>}
        </h3>
        {children}
      </div>
    </li>
  );
}

/** The demo's launch: the same three states a real launch has, with no wallet and nothing signed. */
function SimulatedLaunch() {
  const router = useRouter();
  const client = useQueryClient();
  const resume = useSearchParams().get("resume");
  const [saved, setSaved] = useState<Saved | null>(null);
  const [ready, setReady] = useState(false);
  const [form, setForm] = useState({ name: "", symbol: "" });
  const [mode, setMode] = useState<LaunchMode>("STANDARD");
  const [firstBuy, setFirstBuy] = useState("");
  const [understood, setUnderstood] = useState(false);

  useEffect(() => {
    try {
      const text = window.localStorage.getItem(KEY);
      if (text) setSaved(JSON.parse(text) as Saved);
    } catch {
      /* no saved launch */
    }
    setReady(true);
  }, []);
  const keep = (next: Saved | null) => {
    setSaved(next);
    try {
      if (next) window.localStorage.setItem(KEY, JSON.stringify(next));
      else window.localStorage.removeItem(KEY);
    } catch {
      /* the launch still works for this visit */
    }
  };

  // Where the launch is, asked from the server every time: the page never trusts its own memory of it.
  const byKey = useQuery({ queryKey: ["dam", "sim-launch", saved?.launchKey], queryFn: () => api<{ mint: string; stage: string; name: string; symbol: string }>(`/v1/dam/demo/launch/${saved!.launchKey}`), enabled: Boolean(saved) && !resume, retry: false });
  const resumed = useDam(resume && MINT_RE.test(resume) ? resume : "");
  const current = resume ? (resumed.data ? { mint: resumed.data.mint, stage: resumed.data.stage, name: resumed.data.name ?? "", symbol: resumed.data.symbol ?? "" } : null) : (byKey.data ?? null);
  const gone = saved && !resume && byKey.error instanceof ApiError && byKey.error.status === 404;
  const stage = current?.stage ?? null;

  const create = useMutation({
    mutationFn: async () => {
      // One key per attempt. Pressing again, reloading or coming back later reuses it, so there is never a second token.
      const launch = saved && !gone ? saved : { launchKey: `launch-${crypto.randomUUID()}`, name: form.name.trim(), symbol: form.symbol.trim().toUpperCase() };
      keep(launch);
      return api<{ mint: string; stage: string; created: boolean }>("/v1/dam/demo/launch", { method: "POST", body: launch });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ["dam"] }),
  });
  const next = useMutation({
    mutationFn: () => api<{ stage: string }>(`/v1/dam/demo/tokens/${current!.mint}/continue`, { method: "POST" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["dam"] }),
  });
  const error = (create.error ?? next.error) as Error | null;
  const nameOk = form.name.trim().length > 0 && form.name.trim().length <= 32;
  const symbolOk = /^[A-Za-z0-9]{1,10}$/.test(form.symbol.trim());
  const symbol = current?.symbol ?? form.symbol;

  if (!ready) return <div className="h-96 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  if (resume && resumed.isError) {
    return (
      <div className="sheet flex flex-wrap items-center gap-6 p-8">
        <Beaver pose="survey" className="h-32 w-auto" />
        <div>
          <h2 className="text-2xl">Nothing to resume at this address</h2>
          <p className="mt-2 max-w-[50ch]">No simulated token with this mint exists. It may have been cleared when the demo was reset.</p>
          <Link href="/launch" className={`${buttonStyles({ variant: "secondary" })} mt-4`}>
            Start a new simulated launch
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_1.05fr]">
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-5xl">Launch a token</h1>
          <SimStamp className="h-8 px-3 text-sm" />
        </div>
        <p className="mt-3 max-w-[52ch] text-lg">This is the simulation: no wallet, nothing signed, nothing created on any chain. The steps and what they mean are the same as on a real launch.</p>

        {!stage && <ModePicker mode={mode} onChange={setMode} />}
        <ol className="mt-8">
          <Step n={1} title="Create the token" state={stage ? "done" : "now"}>
            {stage ? (
              <div className="mt-1">
                <p className="font-semibold">
                  {current!.name} <span className="tabular text-muted">${current!.symbol}</span>
                </p>
                <CopyMint mint={current!.mint} short />
              </div>
            ) : (
              <form className="mt-3 grid max-w-md gap-4" onSubmit={(e) => (e.preventDefault(), nameOk && symbolOk && create.mutate())}>
                <label className="grid gap-1">
                  <span className="font-semibold">Name</span>
                  <input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} maxLength={32} autoComplete="off" className="h-11 rounded-md border-2 border-pine bg-surface px-3" aria-describedby="name-hint" />
                  <span id="name-hint" className="text-sm text-muted">Up to 32 characters.</span>
                </label>
                <label className="grid gap-1">
                  <span className="font-semibold">Ticker</span>
                  <input value={form.symbol} onChange={(e) => setForm((f) => ({ ...f, symbol: e.target.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase() }))} maxLength={10} autoComplete="off" className="tabular h-11 rounded-md border-2 border-pine bg-surface px-3" aria-describedby="ticker-hint" />
                  <span id="ticker-hint" className="text-sm text-muted">Letters and digits, up to 10. Another token may already use it: the mint address is what tells tokens apart.</span>
                </label>
                <button type="submit" disabled={!nameOk || !symbolOk || create.isPending} className={`${buttonStyles({ size: "lg" })} justify-self-start`} title={!nameOk || !symbolOk ? "Enter a name and a ticker first" : undefined}>
                  {create.isPending ? "Creating" : "Simulate launch"}
                </button>
                {(!nameOk || !symbolOk) && <p className="text-sm text-muted">Enter a name and a ticker to simulate the launch.</p>}
              </form>
            )}
          </Step>
          <Step n={2} title="Write the fee split" state={!stage ? "later" : stage === "TOKEN_CREATED" ? "now" : "done"}>
            {stage === "TOKEN_CREATED" && (
              <div className="mt-2">
                <p className="max-w-[52ch]">The token exists. Its creator fees still go to the creator: nothing flows to a dam yet. This step writes 80% to the token's own dam and 20% to The Big DAM. It can still be changed until it is made final.</p>
                <button onClick={() => next.mutate()} disabled={next.isPending} className={`${buttonStyles({ size: "md" })} mt-3`}>
                  {next.isPending ? "Writing" : "Write the 80/20 split"}
                </button>
              </div>
            )}
            {stage && stage !== "TOKEN_CREATED" && <p className="mt-1 text-sm text-muted">80% to the token's own dam, 20% to The Big DAM.</p>}
          </Step>
          <Step n={3} title="Make the split final" state={stage === "FEE_SETUP_INCOMPLETE" ? "now" : stage === "ACTIVE" ? "done" : "later"}>
            {stage === "FEE_SETUP_INCOMPLETE" && (
              <div className="mt-2">
                <p className="max-w-[52ch]">Until this is done the status is <b>Fee setup incomplete</b> and the dam is not active. Making it final cannot be undone: afterwards nobody can change who receives the creator fees.</p>
                <label className="mt-3 flex max-w-[52ch] items-start gap-3">
                  <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1 size-5 accent-[#192E27]" />
                  <span>I understand that the split is permanent once it is final.</span>
                </label>
                <button onClick={() => next.mutate()} disabled={!understood || next.isPending} className={`${buttonStyles({ size: "md" })} mt-3`} title={understood ? undefined : "Tick the box above first"}>
                  {next.isPending ? "Finalizing" : "Make it final"}
                </button>
                {!understood && <p className="mt-1 text-sm text-muted">Tick the box to enable the button.</p>}
              </div>
            )}
            {stage === "ACTIVE" && (
              <div className="mt-2">
                <p className="font-semibold">80/20 locked. The dam is active.</p>
                <div className="mt-3 flex flex-wrap gap-3">
                  <button onClick={() => router.push(`/dam/${current!.mint}`)} className={buttonStyles({ size: "lg" })}>
                    Open the dam
                  </button>
                  <button onClick={() => (keep(null), setForm({ name: "", symbol: "" }), setUnderstood(false), create.reset(), next.reset(), router.replace("/launch"))} className={buttonStyles({ variant: "secondary", size: "lg" })}>
                    Launch another
                  </button>
                </div>
              </div>
            )}
          </Step>
        </ol>
        <p className="mt-4 min-h-6 text-sm font-semibold text-bad" role="alert">
          {error ? `That did not work: ${error.message}` : gone ? "The saved launch no longer exists (the demo was reset). Start again below." : ""}
        </p>
        {stage && stage !== "ACTIVE" && (
          <p className="max-w-[52ch] text-sm text-muted">
            You can leave now. Status: <b>{STAGE_TEXT[stage]}</b>. Coming back to this page, or pressing Resume setup on the dam of {shortMint(current!.mint)}, continues from this step with the same token.
          </p>
        )}
      </div>
      <div>
        <h2 className="mb-3 text-2xl">What you are setting up</h2>
        <Preview symbol={symbol} simulated />
        {!stage && <ModePreview mode={mode} firstBuy={firstBuy} onFirstBuy={setFirstBuy} />}
      </div>
    </div>
  );
}

export function LaunchPage() {
  const status = useDamStatus();
  if (status.isLoading) return <div className="container-page py-10"><div className="h-[32rem] animate-pulse rounded-lg bg-paper-2" aria-busy /></div>;
  if (status.data?.mode === "demo") {
    return (
      <div className="container-page py-10">
        <SimulatedLaunch />
      </div>
    );
  }
  return (
    <div className="container-page grid gap-10 py-10 lg:grid-cols-[1fr_1.05fr]">
      <div>
        <h1 className="text-5xl">Launch a token</h1>
        <p className="mt-3 max-w-[52ch] text-lg">Create a token on Pump from your own wallet and give it a dam. You sign every step yourself, and each one is shown in full before you do.</p>
        {status.isError && <p className="mt-4 border-l-4 border-bad bg-paper-2 px-4 py-2.5 font-semibold">The API is not answering, so the form below cannot prepare anything right now.</p>}
        <p className="mt-2 text-sm text-muted">Network: {NETWORK_NAME[status.data?.network ?? ""] ?? status.data?.network ?? "unknown"}.</p>
        <div className="sheet mt-6 p-5 md:p-7">
          <Launch stacked />
        </div>
        <p className="mt-4 text-muted">
          Already launched on Pump?{" "}
          <Link href="/register" className="font-semibold text-river-deep underline underline-offset-4">
            Register your token
          </Link>{" "}
          to give it a dam, or to finish a setup you started earlier. No new token is created.
        </p>
      </div>
      <div>
        <h2 className="mb-3 text-2xl">What you are setting up</h2>
        <Preview symbol="" simulated={false} />
      </div>
    </div>
  );
}
