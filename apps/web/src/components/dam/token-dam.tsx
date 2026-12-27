"use client";

import { regimeLabel } from "@holderflow/dam/split";

import { buttonStyles } from "@holderflow/ui/variants";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { api } from "@/lib/api";
import { waterLevel } from "@/lib/dam-layout";
import { LP_STATUS_TEXT, NETWORK_NAME, STAGE_TEXT, ago, explorerAccount, fmtLp, fmtPct, fmtQuote, fmtSummary, fmtTokens, shortMint, ticker, useActivity, useDam, useDamStatus, utcStamp, type DamDetailDto, type EventLineDto } from "@/lib/dam";
import { useNow } from "@/lib/hooks";
import { Beaver } from "./art";
import { Chip, CopyMint, FollowButton, SimStamp, SplitBadge, Tabs, TokenMark } from "./bits";
import { BuildCalendar } from "./calendar";
import { ResponsiveDam, type SceneSection } from "./dam-scene";
import { Books } from "./ledger-table";
import { SearchBox } from "./river-list";

type Tab = "overview" | "buybacks" | "liquidity" | "receipts";
const TABS = [
  ["overview", "Overview"],
  ["buybacks", "Buybacks"],
  ["liquidity", "Liquidity"],
  ["receipts", "Receipts"],
] as const;

const TONE: Record<EventLineDto["tone"], string> = { FEE: "bg-river", CYCLE: "bg-pine", BUY: "bg-timber", WAIT: "bg-paper-3 border border-pine", BURN: "bg-timber-dark", LIQUIDITY: "bg-river-deep", PERMANENT_SECTION: "bg-signal", LOCK_TIMED: "bg-warn", PROBLEM: "bg-bad", LEGACY: "bg-ice border border-pine" };

function EventList({ dam, events, empty }: { dam: DamDetailDto; events: EventLineDto[]; empty: string }) {
  const now = useNow(30_000);
  if (events.length === 0) return <p className="border-y-2 border-pine py-6 text-muted">{empty}</p>;
  return (
    <ul className="ledger border-y-2 border-pine">
      {events.map((e) => (
        <li key={e.id}>
          <Link href={`/dam/${dam.mint}/receipt/${e.id}`} className="group flex min-h-13 items-center gap-3 py-2 hover:bg-paper-2">
            <span className={`size-3 shrink-0 rounded-full ${TONE[e.tone]}`} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold group-hover:underline">{e.title}</span>
              <span className="tabular block text-xs text-muted" title={utcStamp(e.at)}>
                {utcStamp(e.at)} ({ago(e.at, now)})
              </span>
            </span>
            <span className="tabular max-w-[45%] shrink-0 truncate text-right text-sm font-semibold">{fmtSummary(e.summary, dam)}</span>
            {e.simulated && <SimStamp className="hidden sm:inline-flex" />}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The simulation's own controls. They exist only in the local demo; nothing like them is shown for a real token. */
function DemoControls({ dam }: { dam: DamDetailDto }) {
  const client = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const [scenario, setScenario] = useState<"NORMAL" | "LOW" | "HIGH" | "EXTREME" | "WAITING_FOR_POOL" | null>(null);
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ["dam"] });
  };
  const fees = useMutation({
    mutationFn: async () => {
      const before = dam.sectionList.map((s) => s.id);
      await api(`/v1/dam/demo/tokens/${dam.mint}/fees`, { method: "POST", body: { sol: 100 } });
      const after = await api<DamDetailDto>(`/v1/dam/tokens/${dam.mint}`);
      return after.sectionList.find((s) => !before.includes(s.id))?.id ?? null;
    },
    onSuccess: async (built) => {
      await refresh();
      // A new section: show it being pulled into place.
      if (built) router.replace(`${pathname}?built=${built}`, { scroll: false });
    },
  });
  const change = useMutation({
    mutationFn: (next: "NORMAL" | "LOW" | "HIGH" | "EXTREME" | "WAITING_FOR_POOL") => api(`/v1/dam/demo/tokens/${dam.mint}/scenario`, { method: "POST", body: { scenario: next } }),
    onSuccess: async (_data, next) => {
      setScenario(next);
      await refresh();
    },
  });
  const [lock, setLock] = useState<"BURN" | "FAIL" | "TIMED" | "UNVERIFIED" | null>(null);
  const lockAs = useMutation({
    mutationFn: async (behaviour: "BURN" | "FAIL" | "TIMED" | "UNVERIFIED") => {
      const before = dam.sectionList.map((s) => s.id);
      await api(`/v1/dam/demo/tokens/${dam.mint}/lock`, { method: "POST", body: { behaviour } });
      const after = await api<DamDetailDto>(`/v1/dam/tokens/${dam.mint}`);
      return after.sectionList.find((s) => !before.includes(s.id))?.id ?? null;
    },
    onSuccess: async (built, behaviour) => {
      setLock(behaviour);
      await refresh();
      if (built) router.replace(`${pathname}?built=${built}`, { scroll: false });
    },
  });
  if (dam.engine !== "DAM") return null;
  if (dam.stage !== "ACTIVE") {
    return (
      <div className="sheet flex flex-wrap items-center justify-between gap-4 border-dashed p-4">
        <p className="max-w-[60ch]">
          <span className="font-bold">{STAGE_TEXT[dam.stage]}.</span> The token exists; its fee setup is not final, so nothing flows to this dam yet. Pick the setup up where it stopped. No second token is created.
        </p>
        <Link href={`/launch?resume=${dam.mint}`} className={buttonStyles({ size: "md" })}>
          Resume setup
        </Link>
      </div>
    );
  }
  return (
    <div className="sheet border-dashed p-4" aria-label="Simulation controls">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <SimStamp />
        <button onClick={() => fees.mutate()} disabled={fees.isPending} className={buttonStyles({ size: "md" })}>
          {fees.isPending ? "Building" : "Simulate 100 SOL of creator fees"}
        </button>
        <fieldset className="flex flex-wrap items-center gap-2">
          <legend className="sr-only">Market scenario for the next fees</legend>
          <span className="text-sm font-semibold">Market for the next fees</span>
          {(
            [
              ["NORMAL", "Normal liquidity"],
              ["LOW", "Low liquidity"],
              ["HIGH", "High liquidity"],
              ["EXTREME", "Extreme volatility"],
              ["WAITING_FOR_POOL", "Waiting for pool"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} onClick={() => change.mutate(id)} disabled={change.isPending} aria-pressed={scenario === id} className={`h-10 rounded-md border-2 border-pine px-3 text-sm font-semibold ${scenario === id ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2"}`}>
              {label}
            </button>
          ))}
        </fieldset>
        <fieldset className="flex flex-wrap items-center gap-2">
          <legend className="sr-only">How the next LP lock turns out</legend>
          <span className="text-sm font-semibold">The next lock</span>
          {(
            [
              ["BURN", "Is confirmed"],
              ["FAIL", "Fails"],
              ["TIMED", "Has an end date"],
              ["UNVERIFIED", "Cannot be verified"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} onClick={() => lockAs.mutate(id)} disabled={lockAs.isPending} aria-pressed={lock === id} className={`h-10 rounded-md border-2 border-pine px-3 text-sm font-semibold ${lock === id ? "bg-pine text-paper" : "bg-surface hover:bg-paper-2"}`}>
              {label}
            </button>
          ))}
        </fieldset>
      </div>
      <p className="mt-2 text-sm text-muted" role="status">
        {fees.isError ? `That did not work: ${(fees.error as Error).message}` : change.isError ? `That did not work: ${(change.error as Error).message}` : "Choosing a market by hand exists only in this simulation. On a real token the liquidity level comes from measurements."}
      </p>
    </div>
  );
}

function Overview({ dam }: { dam: DamDetailDto }) {
  const q = (v: string) => fmtQuote(v, dam.quote);
  const l = dam.ledger;
  const legacy = dam.engine === "IGLOO_LEGACY";
  const symbol = dam.symbol ? ` $${dam.symbol}` : "";
  return (
    <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
      <div className="grid content-start gap-10">
        <Books
          title="Where the money is"
          caption="Budgets are before execution costs. Costs, unused funds and rounding stay on the line they belong to, so the lines always add up to what was received."
          lines={[
            { label: "Creator fees received by this dam", value: q(l.received), strong: true, note: dam.isBigDam ? "Its own fees and the shares paid to it by other tokens" : undefined },
            ...(BigInt(l.receivedBySource.pumpDistributed) > 0n ? [{ label: "Paid by Pump, already divided", value: q(l.receivedBySource.pumpDistributed), indent: true }] : []),
            ...(BigInt(l.receivedBySource.undivided) > 0n ? [{ label: "Arrived whole, divided here once", value: q(l.receivedBySource.undivided), indent: true }] : []),
            ...(BigInt(l.receivedBySource.direct) > 0n ? [{ label: "Direct deposits, not creator fees", value: q(l.receivedBySource.direct), indent: true }] : []),
            ...(legacy
              ? [
                  { label: "Spent by Igloo rounds on buying the token", value: q(l.legacy.spent) },
                  { label: "Network fees and rent paid by the vault", value: q(l.legacy.costs), indent: true },
                  { label: "Held by the vault, not spent", value: q(l.unallocated), note: "Run by the Igloo round runner, not by a DAM cycle" },
                ]
              : [
                  { label: "Received, not yet in a cycle", value: q(l.unallocated) },
                  { label: "Buyback budget", value: q(l.buyback.allocated) },
                  { label: "Spent on buybacks", value: q(l.buyback.spent), indent: true },
                  { label: "Network fees and rent", value: q(l.buyback.costs), indent: true },
                  { label: "Reserved by orders in flight", value: q(l.buyback.reserved), indent: true },
                  { label: "Available", value: q(l.buyback.available), indent: true },
                  { label: "Liquidity budget", value: q(l.liquidity.allocated) },
                  { label: "Exchanged for the token, for the deposit", value: q(l.liquidity.swappedQuote), indent: true },
                  { label: "Deposited in the pool", value: q(l.liquidity.depositedQuote), indent: true },
                  { label: "Network fees and rent", value: q(l.liquidity.costs), indent: true },
                  { label: dam.lpStatus === "WAITING_FOR_POOL" ? "Waiting for pool" : "Reserved by a deposit in flight", value: q(l.liquidity.reserved), indent: true },
                  { label: "Available", value: q(l.liquidity.available), indent: true },
                  { label: "Reservoir", value: q(l.reservoir), note: "The reserve. Nothing spends it automatically." },
                ]),
          ]}
        />
        <p className={`-mt-6 text-sm font-semibold ${dam.reconciliation.ok ? "text-river-deep" : "text-bad"}`} role="status">
          {dam.reconciliation.ok ? "The books balance: every unit received is on one of the lines above." : `The books do not balance (difference ${q(dam.reconciliation.difference)}${dam.reconciliation.overdrawn.length ? `, overdrawn: ${dam.reconciliation.overdrawn.join(", ").toLowerCase()}` : ""}). New work stops until this is reviewed.`}
        </p>
        <section>
          <h3 className="text-xl">Who receives the fees</h3>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <SplitBadge dam={dam} />
            <span className="tabular font-semibold">{dam.split.ownBps !== null ? `${fmtPct(dam.split.ownBps)} to this dam${dam.isBigDam ? "" : `, ${fmtPct(dam.split.bigDamBps)} to The Big DAM`}${dam.split.otherBps ? `, ${fmtPct(dam.split.otherBps)} elsewhere` : ""}` : "Not known"}</span>
          </div>
          <p className="mt-2 max-w-[60ch] text-sm text-muted">{dam.split.reason} The share is of creator fees, not of trading volume and not of the whole trading fee.</p>
          {!dam.isBigDam && (
            <p className="mt-2 text-sm">
              <Link href="/big-dam" className="font-semibold text-river-deep underline underline-offset-4">
                See what The Big DAM received from {ticker(dam)}
              </Link>
            </p>
          )}
          {legacy && dam.split.status === "LOCKED_80_20" && <p className="mt-2 max-w-[60ch] text-sm font-semibold">Liquidity and the Reservoir are not switched on in this environment yet. This vault buys back and burns; nothing is deposited or locked.</p>}
        </section>
      </div>
      <div className="grid content-start gap-10">
        <Books
          title={legacy ? "Tokens the vault bought" : "Tokens bought by buybacks"}
          caption={legacy ? "From the Igloo blocks. Each block has its own receipt." : "Bought, locked and burned are three separate facts, each with its own receipts. Tokens bought for liquidity are not counted here."}
          lines={
            legacy
              ? [
                  { label: "Bought", value: `${fmtTokens(l.legacy.tokens, dam.decimals)}${symbol}`, strong: true },
                  { label: "Burned", value: `${fmtTokens(l.legacy.burned, dam.decimals)}${symbol}` },
                  { label: "Locked in the vault", value: `${fmtTokens((BigInt(l.legacy.tokens) - BigInt(l.legacy.burned)).toString(), dam.decimals)}${symbol}` },
                ]
              : [
                  { label: "Bought", value: `${fmtTokens(l.tokens.bought, dam.decimals)}${symbol}`, strong: true },
                  { label: "Burned", value: `${fmtTokens(l.tokens.burned, dam.decimals)}${symbol}` },
                  { label: "Locked in the dam until the next seal", value: `${fmtTokens(l.tokens.locked, dam.decimals)}${symbol}` },
                ]
          }
        />
        {!legacy && (
          <Books
            title="Liquidity"
            caption="A lock applies to the LP tokens it names. It does not guarantee any value in the pool or any price for the token."
            lines={[
              { label: "Status", value: LP_STATUS_TEXT[dam.lpStatus] ?? dam.lpStatus, strong: true },
              { label: "LP tokens received from deposits", value: fmtLp(l.lp.received) },
              { label: "Locked for good", value: fmtLp(l.lp.lockedPermanent), indent: true, note: `${dam.sections} permanent ${dam.sections === 1 ? "section" : "sections"}` },
              { label: "Locked until a date", value: fmtLp(l.lp.lockedTimed), indent: true },
              { label: "Not locked", value: fmtLp(l.lp.unlocked), indent: true },
            ]}
          />
        )}
        <BuildCalendar mint={dam.mint} decimals={dam.decimals} symbol={dam.symbol} />
      </div>
    </div>
  );
}

function NextBuyback({ dam }: { dam: DamDetailDto }) {
  const n = dam.nextBuyback;
  const now = useNow(15_000);
  const heading = { IDLE: "No buyback is due", PLANNED: "Next buyback is planned", WAITING: "Next buyback is waiting", CONFIRMING: "A buyback is confirming", PAUSED: "Buybacks are paused", DISABLED: "Buybacks do not run here" }[n.state];
  return (
    <section className="sheet p-5" aria-label="Next buyback">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="text-xl">{heading}</h3>
        <span className="tabular text-sm font-semibold">{fmtQuote(n.available, dam.quote)} available</span>
      </div>
      <p className="mt-2 max-w-[70ch]">{n.reason}</p>
      <p className="mt-1 text-sm text-muted">{n.nextEvaluationAt ? `Looked at again ${new Date(n.nextEvaluationAt).getTime() > now ? `at ${utcStamp(n.nextEvaluationAt)}` : "now"}.` : dam.simulated ? "In the simulation a dam is looked at when fees arrive." : "No next look is scheduled in this environment."}</p>
      {n.orders.length > 0 && (
        <ul className="ledger mt-3 border-t border-line">
          {n.orders.map((o) => (
            <li key={o.id} className="flex flex-wrap items-baseline justify-between gap-3 py-2 text-sm">
              <span className="tabular font-semibold">{fmtQuote(o.size, dam.quote)} order</span>
              <span className="text-muted">{o.waiting ?? { PLANNED: "Planned. Quoted again before it is sent.", BUY_SUBMITTED: "Sent, confirming", BOUGHT: "Bought, burn to follow", BURN_SUBMITTED: "Burn sent, confirming" }[o.state] ?? o.state}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function TokenDam({ mint }: { mint: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const tab = (TABS.find(([id]) => id === params.get("tab"))?.[0] ?? "overview") as Tab;
  const built = params.get("built");
  const [skipped, setSkipped] = useState<string | null>(null);
  const status = useDamStatus();
  const query = useDam(mint);
  const activity = useActivity(mint);
  const [search, setSearch] = useState("");
  const now = useNow(30_000);
  const dam = query.data;
  const events = useMemo(() => activity.data?.items ?? [], [activity.data]);

  // Tabs live in the address, so a tab can be linked to and the back button returns to the one before.
  const setTab = (next: Tab) => router.push(next === "overview" ? pathname : `${pathname}?tab=${next}`, { scroll: false });

  if (query.isLoading) {
    return (
      <div className="container-page py-10" aria-busy>
        <div className="h-10 w-72 animate-pulse rounded-md bg-paper-2" />
        <div className="mt-6 aspect-[720/430] w-full max-w-4xl animate-pulse rounded-lg bg-paper-2" />
      </div>
    );
  }
  if (!dam) {
    const missing = (query.error as { status?: number } | null)?.status === 404;
    return (
      <div className="container-page py-14">
        <div className="sheet flex flex-wrap items-center gap-6 p-8">
          <Beaver pose={missing ? "survey" : "wave"} className="h-36 w-auto" />
          <div>
            <h1 className="text-3xl">{missing ? "No dam at this address" : "This dam could not be read"}</h1>
            <p className="tabular mt-2 text-sm break-all text-muted">{mint}</p>
            <p className="mt-2 max-w-[56ch]">{missing ? "No token with this mint address has a dam here. Check the address: two tokens can share a ticker, but never a mint." : "The API did not answer. The dam itself is unaffected; try again in a moment."}</p>
            <div className="mt-4 flex flex-wrap gap-3">
              {!missing && (
                <button onClick={() => void query.refetch()} className={buttonStyles({ variant: "secondary" })}>
                  Read it again
                </button>
              )}
              <Link href="/river" className={buttonStyles({ variant: "secondary" })}>
                Go to the River
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const name = ticker(dam);
  const sections: SceneSection[] = dam.sectionList.map((s, i) => ({ id: s.id, label: `Section ${i + 1}, locked ${s.at.slice(0, 10)}`, href: `/dam/${dam.mint}/receipt/${s.id}` }));
  const fresh = built && built !== skipped && sections.some((s) => s.id === built) ? built : null;
  const vault = explorerAccount(dam.vault, dam.network, dam.simulated);
  const needle = search.trim().toLowerCase();
  const filtered = needle ? events.filter((e) => e.title.toLowerCase().includes(needle) || e.id.toLowerCase().includes(needle) || fmtSummary(e.summary, dam).toLowerCase().includes(needle)) : events;

  return (
    <div className="container-page pt-8">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-center gap-4">
          <TokenMark dam={dam} size={64} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="text-4xl break-words">{dam.name ?? name}</h1>
              {dam.symbol && <span className="tabular text-xl font-bold text-muted">${dam.symbol}</span>}
              {dam.simulated && <SimStamp />}
            </div>
            <CopyMint mint={dam.mint} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!dam.simulated && (
            <>
              <a href={`https://pump.fun/coin/${dam.mint}`} target="_blank" rel="noreferrer noopener" className="inline-flex h-10 items-center rounded-md border-2 border-pine bg-surface px-3.5 text-sm font-semibold hover:bg-paper-2">
                Trade on Pump
              </a>
              <Link href={`/dam/${dam.mint}/manage`} className="inline-flex h-10 items-center rounded-md border-2 border-pine bg-surface px-3.5 text-sm font-semibold hover:bg-paper-2">
                Creator controls and on-chain check
              </Link>
            </>
          )}
          <FollowButton mint={dam.mint} name={name} variant="button" />
        </div>
      </header>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <SplitBadge dam={dam} />
        <Chip tone={dam.stage === "ACTIVE" ? "plain" : "warn"}>{STAGE_TEXT[dam.stage]}</Chip>
        {dam.engine === "IGLOO_LEGACY" && <Chip title="This vault is from before DAM and is still run by the Igloo round runner.">From before DAM</Chip>}
        {dam.regime && <Chip tone={dam.regime === "EXTREME_VOLATILITY" ? "warn" : "water"}>{regimeLabel(dam.regime)}</Chip>}
        {dam.paused && <Chip tone="warn">Paused</Chip>}
        {!dam.simulated && <Chip>{NETWORK_NAME[dam.network] ?? dam.network}</Chip>}
        <span className="tabular text-sm text-muted">{dam.updatedAt ? `Last event ${ago(dam.updatedAt, now)}` : "No events yet"}</span>
        {vault && (
          <a href={vault} target="_blank" rel="noreferrer noopener" className="text-sm font-semibold text-river-deep underline underline-offset-4">
            Dam account {shortMint(dam.vault!)}
          </a>
        )}
      </div>

      <div className="sheet relative mt-6 overflow-hidden bg-paper">
        <ResponsiveDam
          wide
          sections={sections}
          legacyBlocks={dam.legacyBlocks}
          stage={dam.stage}
          water={waterLevel(BigInt(dam.reservoir), 10n ** BigInt(dam.quote.decimals))}
          fresh={fresh}
          ghosts={dam.engine === "DAM"}
          beaver={dam.stage === "ACTIVE" ? (fresh ? "place" : dam.sections > 0 || dam.legacyBlocks > 0 ? "carry" : "survey") : "survey"}
          title={`The dam of ${name}: ${dam.sections} permanent ${dam.sections === 1 ? "section" : "sections"}${dam.legacyBlocks ? ` and ${dam.legacyBlocks} Igloo ${dam.legacyBlocks === 1 ? "block" : "blocks"} from before DAM` : ""}. Each log opens the receipt that proves it.`}
          caption={dam.stage !== "ACTIVE" ? "Staked out" : `${dam.sections} ${dam.sections === 1 ? "section" : "sections"}`}
        />
        {fresh && (
          <button onClick={() => setSkipped(fresh)} className="absolute top-3 right-3 h-10 rounded-md border-2 border-pine bg-surface px-3 text-sm font-semibold hover:bg-paper-2">
            Skip
          </button>
        )}
        <ul className="flex flex-wrap gap-x-6 gap-y-1 border-t-2 border-pine bg-surface px-4 py-2.5 text-sm">
          <li className="flex items-center gap-2">
            <i className="h-3 w-7 rounded-full border-2 border-pine bg-timber" aria-hidden /> Permanent section: LP locked for good. Press one for its receipt.
          </li>
          <li className="flex items-center gap-2">
            <i className="h-3 w-7 border-b-[3px] border-river bg-water" aria-hidden /> Water level: the Reservoir, {fmtQuote(dam.reservoir, dam.quote, 2)}
          </li>
          {dam.legacyBlocks > 0 && (
            <li className="flex items-center gap-2">
              <i className="h-3 w-7 rounded-sm border-2 border-pine bg-ice" aria-hidden /> Igloo blocks from before DAM ({dam.legacyBlocks}). History, not sections.
            </li>
          )}
          {dam.sections > 39 && <li>One log stands for {Math.ceil(dam.sections / 39)} sections. Every section is on the Receipts tab.</li>}
        </ul>
      </div>

      {status.data?.mode === "demo" && (
        <div className="mt-4">
          <DemoControls dam={dam} />
        </div>
      )}
      {dam.waiting.length > 0 && (
        <ul className="mt-4 grid gap-2" aria-label="Why something is waiting">
          {dam.waiting.map((w, i) => (
            <li key={i} className="flex gap-3 border-l-4 border-warn bg-paper-2 px-4 py-2.5">
              <span className="font-bold">{w.subject === "LIQUIDITY" ? "Liquidity" : w.subject === "BUYBACK" ? "Buyback" : w.subject === "CYCLE" ? "Cycle" : "Execution"}</span>
              <span>{w.reason}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-8">
        <Tabs tabs={TABS} value={tab} onChange={setTab} label={`Sections of ${name}'s books`} />
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="pt-7">
          {tab === "overview" && <Overview dam={dam} />}
          {tab === "buybacks" && (
            <div className="grid gap-8">
              {dam.engine === "DAM" && <NextBuyback dam={dam} />}
              <div>
                <h3 className="mb-3 text-xl">{dam.engine === "DAM" ? "Buybacks, waits and burns" : "Igloo blocks"}</h3>
                <EventList dam={dam} events={events.filter((e) => ["BUYBACK_FILLED", "BUYBACK_WAITED", "TOKENS_BURNED", "LEGACY_BLOCK"].includes(e.kind))} empty="No buyback has happened yet." />
              </div>
            </div>
          )}
          {tab === "liquidity" && (
            <div className="grid gap-8">
              <section className="sheet p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <h3 className="text-xl">{LP_STATUS_TEXT[dam.lpStatus] ?? dam.lpStatus}</h3>
                  <span className="tabular text-sm font-semibold">{dam.sections} permanent {dam.sections === 1 ? "section" : "sections"}</span>
                </div>
                <p className="mt-2 max-w-[72ch]">
                  {dam.liquidityJob?.waiting ??
                    (dam.engine === "IGLOO_LEGACY"
                      ? "This vault is from before DAM. It adds no liquidity; its history is the Igloo blocks on the Buybacks tab."
                      : dam.lpStatus === "LOCKED"
                        ? "Every LP token this dam received from its deposits is locked. Liquidity from the token's migration and anyone else's LP are not counted."
                        : "Liquidity is added once a cycle's liquidity budget is large enough and the token's own pool is verified by its accounts, never by its ticker.")}
                </p>
                {dam.liquidityJob && BigInt(dam.liquidityJob.budget) > 0n && dam.lpStatus !== "LOCKED" && (
                  <p className="tabular mt-2 text-sm font-semibold">
                    {fmtQuote(dam.liquidityJob.heldQuote, dam.quote)} {dam.lpStatus === "WAITING_FOR_POOL" ? "is waiting" : "is in hand for the deposit"}
                    {BigInt(dam.liquidityJob.heldBase) > 0n ? `, with ${fmtTokens(dam.liquidityJob.heldBase, dam.decimals)} tokens already exchanged for it` : ""}.
                  </p>
                )}
              </section>
              <div>
                <h3 className="mb-3 text-xl">Permanent sections</h3>
                {dam.sectionList.length === 0 ? (
                  <p className="border-y-2 border-pine py-6 text-muted">No LP has been verified as locked for good yet, so the dam has no sections.</p>
                ) : (
                  <ul className="ledger border-y-2 border-pine">
                    {dam.sectionList.map((s, i) => (
                      <li key={s.id}>
                        <Link href={`/dam/${dam.mint}/receipt/${s.id}`} className="group grid grid-cols-[auto_1fr_auto] items-center gap-x-4 py-2.5 hover:bg-paper-2">
                          <span className="display tabular w-10 text-xl">{i + 1}</span>
                          <span>
                            <span className="block font-semibold group-hover:underline">{fmtLp(s.lpAmount)} locked for good</span>
                            <span className="tabular block text-xs text-muted">
                              {utcStamp(s.at)}, {s.lockedSharePpm === 1_000_000 ? "the whole deposit" : `${(s.lockedSharePpm / 10_000).toFixed(2)}% of its deposit`}, {s.method === "LP_BURN" ? "LP tokens burned" : "lock program"}
                            </span>
                          </span>
                          <span className="tabular text-right text-sm font-semibold">
                            {fmtQuote(s.valueQuote, dam.quote, 2)}
                            <span className="block text-xs font-normal text-muted">value at deposit</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <h3 className="mb-3 text-xl">Exchanges, deposits and locks</h3>
                <EventList dam={dam} events={events.filter((e) => ["LP_SWAPPED", "LIQUIDITY_ADDED", "LP_LOCKED", "LP_LOCK_FAILED"].includes(e.kind))} empty="Nothing has been exchanged, deposited or locked yet." />
              </div>
            </div>
          )}
          {tab === "receipts" && (
            <div>
              <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
                <p className="text-sm text-muted">
                  {filtered.length} of {events.length} build receipts. Newest first.
                </p>
                <SearchBox value={search} onChange={setSearch} id="receipt-search" label="Search this dam's receipts" placeholder="Search receipts" />
              </div>
              {activity.isError ? <p className="border-y-2 border-pine py-6">The receipts could not be read. Try again in a moment.</p> : <EventList dam={dam} events={filtered} empty={needle ? "No receipt matches that search." : "No receipts yet. The first one appears when creator fees arrive."} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
