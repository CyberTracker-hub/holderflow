"use client";

import { brand } from "@holderflow/config/branding";
import type { RealtimeEvent } from "@holderflow/types";
import { Logo, cn, shortAddress } from "@holderflow/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Menu, Search, Star, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useState, type FormEvent } from "react";
import { API_URL, BURNS, NETWORK, PAYS_HOLDERS, api, solscanTx } from "@/lib/api";
import { EVENT_LABEL, fmtSol, timeAgo } from "@/lib/format";
import { type LiveStatus, useLiveEvents, useNow, useTabHiddenClass } from "@/lib/hooks";
import type { ActivityItem, Health } from "@/lib/types";
import { useLastVisit } from "@/lib/last-visit";
import { useWatchlist } from "@/lib/watchlist";
import { HolidayToggle } from "./holiday";
import { WalletButton } from "./wallet-button";
import { notifyBlock } from "./watch";

// With buy-lock-burn nobody receives anything, so the pages about recipients are not linked.
const LINKS: ReadonlyArray<readonly [string, string]> = BURNS
  ? [
      ["/", "Home"],
      ["/explore", "The Village"],
      ["/race", "The Race"],
      ["/launch", "Build an Igloo"],
      ["/central", "Central Igloo"],
      ["/blueprint", "The Blueprint"],
    ]
  : [
      ["/", "Home"],
      ["/launch", "Launch"],
      ["/register", "Register"],
      ["/explore", "Explore"],
      ["/network", "Network"],
      ["/leaderboard", "Leaderboard"],
      ["/analytics", "Analytics"],
      ["/docs", "Documentation"],
    ];

/** The handle from the brand's X address, without the @. Empty when no address is set. */
const X_HANDLE = brand.xUrl ? (brand.xUrl.replace(/\/+$/, "").split("/").pop() ?? "") : "";

const TICKER_TYPES = new Set(["campaign.registered", "distribution.confirmed", "burn.confirmed", "deposit.confirmed", "swap.confirmed", "round.completed"]);

/** Strip above the navigation. Shows confirmed on-chain events only; empty when there are none. */
function Ticker({ items, status }: { items: ActivityItem[]; status: LiveStatus }) {
  const now = useNow();
  if (items.length === 0) {
    return (
      <div className="border-b border-line-soft bg-ink-2 px-4 py-1.5 text-center text-xs text-muted">
        No confirmed activity yet on {NETWORK}. Events appear here as transactions confirm.
      </div>
    );
  }
  const row = items.slice(0, 12).map((item, i) => (
    <span key={`${item.signature ?? item.mint}-${item.type}-${i}`} className="inline-flex items-center gap-2 px-5">
      <span className="size-1.5 rounded-full bg-flow" aria-hidden />
      <span className="text-text">{EVENT_LABEL[item.type] ?? item.type}</span>
      <Link href={`/coin/${item.mint}`} className="tabular text-sky hover:underline">
        {item.symbol ? `$${item.symbol}` : shortAddress(item.mint)}
      </Link>
      {item.amountKind === "LAMPORTS" && item.amount && <span className="tabular">{fmtSol(item.amount)}</span>}
      <span>{timeAgo(item.at, now)}</span>
      {item.signature && (
        <a href={solscanTx(item.signature)} target="_blank" rel="noreferrer noopener" className="tabular hover:text-text">
          {shortAddress(item.signature, 4)}
        </a>
      )}
    </span>
  ));
  return (
    <div className="group flex items-center border-b border-line-soft bg-ink-2 text-xs text-muted" aria-label="Confirmed on-chain activity">
      <span className="z-10 flex shrink-0 items-center gap-1.5 border-r border-line-soft bg-ink-2 px-3 py-1.5">
        <span className={cn("size-1.5 rounded-full", status === "live" ? "animate-pulse-dot bg-flow" : "bg-warn")} aria-hidden />
        {status === "live" ? "Live" : "Reconnecting"}
      </span>
      <div className="min-w-0 flex-1 overflow-hidden">
        {/* Duplicated once so the loop is seamless; the copy is hidden from assistive tech. */}
        <div className="flex w-max animate-ticker py-1.5 group-hover:[animation-play-state:paused] motion-reduce:animate-none">
          <div className="flex">{row}</div>
          <div className="flex" aria-hidden>
            {row}
          </div>
        </div>
      </div>
    </div>
  );
}

function NetworkStatus() {
  // /v1/health answers 503 with a full body when a dependency is down; that is "degraded", not "unreachable".
  const { data, isError } = useQuery({ queryKey: ["health"], queryFn: async () => (await fetch(`${API_URL}/v1/health`)).json() as Promise<Health>, refetchInterval: 30_000, retry: false });
  const ok = data?.status === "ok" && !isError;
  const down = data ? Object.entries(data.checks).filter(([, up]) => !up).map(([name]) => name) : [];
  const label = isError ? "API unreachable" : !data ? "Checking" : ok ? `Solana ${data.network}` : `Degraded: ${down.join(", ") || data.network}`;
  return (
    <span className="hidden items-center gap-1.5 text-xs text-muted lg:inline-flex" title={data ? `Database ${data.checks.database ? "ok" : "down"}, RPC ${data.checks.rpc ? "ok" : "down"}. Execution ${data.execution.enabled ? "enabled" : "disabled"}.` : undefined}>
      <span className={cn("size-2 rounded-full", ok ? "bg-flow" : isError ? "bg-bad" : "bg-warn")} aria-hidden />
      {label}
    </span>
  );
}

function TokenSearch({ onDone }: { onDone?: () => void }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const query = value.trim();
    if (!query) return;
    // A full address goes straight to its page; anything else is a name or symbol search.
    router.push(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(query) ? `/coin/${query}` : `/explore?search=${encodeURIComponent(query)}`);
    setValue("");
    onDone?.();
  };
  return (
    <form onSubmit={submit} role="search" className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
      <input value={value} onChange={(e) => setValue(e.target.value)} aria-label="Search tokens by name, symbol or mint address" placeholder="Search token or mint" className="h-8 w-full rounded-md border border-line bg-ink-2 pr-3 pl-8 text-sm placeholder:text-muted/60 focus:border-sky lg:w-52" />
    </form>
  );
}

function Notifications({ events }: { events: RealtimeEvent[] }) {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(0);
  const now = useNow();
  const unread = events.filter((e) => e.seq > seen).length;
  return (
    <div className="relative">
      <button
        onClick={() => {
          setOpen((o) => !o);
          setSeen(events[0]?.seq ?? seen);
        }}
        aria-label={`Notifications${unread ? `, ${unread} new` : ""}`}
        className="relative grid size-8 place-items-center rounded-md text-muted hover:bg-surface hover:text-text"
      >
        <Bell className="size-4" />
        {unread > 0 && <span className="absolute top-1 right-1 size-2 rounded-full bg-flow" aria-hidden />}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 rounded-lg border border-line bg-surface p-2 shadow-2xl shadow-sky/20">
          {events.length === 0 ? (
            <p className="px-2 py-3 text-sm text-muted">Nothing new since you opened this page.</p>
          ) : (
            <ul className="max-h-80 overflow-y-auto">
              {events.slice(0, 20).map((e) => (
                <li key={e.seq} className="flex items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-ink-2">
                  <span>
                    {EVENT_LABEL[e.type] ?? e.type}
                    {e.mint && (
                      <Link href={`/coin/${e.mint}`} className="tabular ml-1.5 text-sky hover:underline">
                        {e.symbol ? `$${e.symbol}` : shortAddress(e.mint)}
                      </Link>
                    )}
                  </span>
                  <span className="shrink-0 text-xs text-muted">{timeAgo(e.at, now)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function Chrome() {
  const pathname = usePathname();
  const client = useQueryClient();
  const [mobile, setMobile] = useState(false);
  const [live, setLive] = useState<RealtimeEvent[]>([]);
  const activity = useQuery({ queryKey: ["activity", "ticker"], queryFn: () => api<{ items: ActivityItem[] }>("/v1/activity?limit=20") });

  const followed = useWatchlist().mints.length;
  // Read on every page, so that "while you were away" measures from the last time the site was open.
  useLastVisit();
  useTabHiddenClass();
  const onEvent = useCallback(
    (event: RealtimeEvent) => {
      notifyBlock(event);
      if (TICKER_TYPES.has(event.type)) {
        setLive((current) => [event, ...current].slice(0, 50));
        void client.invalidateQueries({ queryKey: ["activity"] });
        void client.invalidateQueries({ queryKey: ["stats"] });
      }
      if (event.mint) void client.invalidateQueries({ queryKey: ["token", event.mint] });
    },
    [client],
  );
  const status = useLiveEvents(onEvent);

  if (BURNS) {
    const active = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));
    return (
      <header>
        {NETWORK !== "mainnet-beta" && (
          <div className="bg-warn px-4 py-1 text-center text-xs font-medium text-white">
            {NETWORK === "localnet" ? "Local test network: transactions here exist only in a local test chain, and nothing has value." : `Solana ${NETWORK}: test network. Tokens and SOL here have no value.`}
          </div>
        )}
        <nav className="container-page flex h-20 items-center gap-2 md:h-24 md:gap-4" aria-label="Main">
          <Link href="/" className="flex min-w-0 items-center gap-2 md:gap-3">
            <Logo size={76} className="h-auto w-11 shrink-0 md:w-16 2xl:w-[4.75rem]" />
            <span className="display text-3xl lowercase md:text-4xl 2xl:text-5xl">{brand.name}.</span>
          </Link>
          <ul className="mx-auto hidden items-center gap-1 rounded-full border-2 border-line-soft px-2 py-1.5 xl:flex 2xl:px-3">
            {LINKS.slice(1).map(([href, label]) => (
              <li key={href}>
                <Link href={href} aria-current={active(href) ? "page" : undefined} className={cn("block rounded-full px-4 py-2.5 text-base font-semibold whitespace-nowrap hover:bg-sky-dim 2xl:text-[1.0625rem]", active(href) && "bg-flow-dim text-sky")}>
                  {label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="ml-auto flex shrink-0 items-center gap-1 md:gap-2 xl:ml-0">
            {X_HANDLE && (
              <a href={brand.xUrl} target="_blank" rel="noreferrer noopener" className="hidden h-12 items-center rounded-full border-2 border-line px-5 text-base font-bold text-text hover:border-flow md:inline-flex xl:hidden 2xl:inline-flex 2xl:h-14" aria-label={`${brand.name} on X: @${X_HANDLE}`}>
                @{X_HANDLE}
              </a>
            )}
            <Link href="/my-village" aria-label={`My Village: ${followed} ${followed === 1 ? "igloo" : "igloos"} followed`} title="My Village" className={cn("relative hidden size-12 place-items-center rounded-full border-2 border-line text-text hover:border-flow sm:grid 2xl:size-14", active("/my-village") && "border-flow bg-flow-dim text-sky")}>
              <Star className={cn("size-5", followed > 0 && "fill-current text-flow")} aria-hidden />
              {followed > 0 && <span className="tabular absolute -top-1.5 -right-1.5 grid min-w-5 place-items-center rounded-full bg-flow px-1 text-xs font-bold text-white">{followed}</span>}
            </Link>
            <WalletButton />
            <button className="grid size-11 place-items-center rounded-full hover:bg-sky-dim xl:hidden" onClick={() => setMobile((m) => !m)} aria-label={mobile ? "Close menu" : "Open menu"} aria-expanded={mobile}>
              {mobile ? <X className="size-6" /> : <Menu className="size-6" />}
            </button>
          </div>
        </nav>
        {mobile && (
          <div className="container-page grid gap-1 pb-4 xl:hidden">
            {LINKS.map(([href, label]) => (
              <Link key={href} href={href} onClick={() => setMobile(false)} className={cn("rounded-full px-5 py-3 text-lg font-semibold hover:bg-sky-dim", active(href) && "bg-flow-dim text-sky")}>
                {label}
              </Link>
            ))}
            <Link href="/my-village" onClick={() => setMobile(false)} className={cn("rounded-full px-5 py-3 text-lg font-semibold hover:bg-sky-dim", active("/my-village") && "bg-flow-dim text-sky")}>
              My Village{followed > 0 ? ` (${followed})` : ""}
            </Link>
            {X_HANDLE && (
              <a href={brand.xUrl} target="_blank" rel="noreferrer noopener" className="rounded-full px-5 py-3 text-lg font-semibold hover:bg-sky-dim">
                @{X_HANDLE} on X
              </a>
            )}
          </div>
        )}
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-40">
      {NETWORK !== "mainnet-beta" && (
        <div className="bg-warn px-4 py-1 text-center text-xs font-medium text-white">
          {NETWORK === "localnet" ? "Local test network: transactions here exist only in a local test chain, and nothing has value." : `Solana ${NETWORK}: test network. Tokens and SOL here have no value.`}
        </div>
      )}
      <Ticker items={activity.data?.items.filter((i) => i.signature) ?? []} status={status} />
      <div className="border-b border-line bg-ink/90 backdrop-blur-md">
        <nav className="container-page flex h-14 items-center gap-3 sm:gap-4" aria-label="Main">
          <Link href="/" className="flex shrink-0 items-center gap-2.5 font-semibold tracking-tight">
            <Logo size={26} />
            <span>{brand.name}</span>
          </Link>
          <ul className="ml-2 hidden items-center gap-0.5 xl:flex">
            {LINKS.slice(1).map(([href, label]) => (
              <li key={href}>
                <Link href={href} aria-current={pathname.startsWith(href) ? "page" : undefined} className={cn("rounded-md px-2.5 py-1.5 text-sm text-muted hover:text-text", pathname.startsWith(href) && "bg-surface text-text")}>
                  {label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-2.5">
            <NetworkStatus />
            <div className="hidden md:block">
              <TokenSearch />
            </div>
            <div className="hidden sm:block">
              <Notifications events={live} />
            </div>
            <WalletButton />
            <button className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface xl:hidden" onClick={() => setMobile((m) => !m)} aria-label={mobile ? "Close menu" : "Open menu"} aria-expanded={mobile}>
              {mobile ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
          </div>
        </nav>
        {mobile && (
          <div className="border-t border-line bg-ink xl:hidden">
            <div className="container-page grid gap-1 py-3">
              <div className="mb-2 md:hidden">
                <TokenSearch onDone={() => setMobile(false)} />
              </div>
              {LINKS.map(([href, label]) => (
                <Link key={href} href={href} onClick={() => setMobile(false)} className={cn("rounded-md px-3 py-2.5 text-base text-muted hover:bg-surface hover:text-text", (href === "/" ? pathname === "/" : pathname.startsWith(href)) && "bg-surface text-text")}>
                  {label}
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="mt-24 border-t border-line">
      <div className="container-page grid gap-8 py-10 text-sm text-muted md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <div className="display flex items-center gap-2 text-2xl text-text lowercase">
            <Logo size={40} /> {brand.name}.
          </div>
          <p className="mt-3 max-w-[42ch]">{brand.tagline} {BURNS ? "Buying and burning does not guarantee a price or any return." : "Distribution does not guarantee trading activity, holders or price."} Nothing here is financial advice.</p>
          <HolidayToggle />
          {X_HANDLE && (
            <p className="mt-3">
              <a href={brand.xUrl} target="_blank" rel="noreferrer noopener" className="font-semibold text-sky underline underline-offset-4">
                Follow @{X_HANDLE} on X
              </a>
            </p>
          )}
        </div>
        {(BURNS
          ? [
              ["Build", [["/launch", "Build an Igloo"], ["/register", "Register a coin"], ["/explore", "The Village"], ["/map", "Village Map"], ["/race", "The Race"], ["/residents", "Residents"], ["/battles", "Snowball Battles"], ["/great-freeze", "The Great Freeze"], ["/terminal", "Terminal"], ["/wrapped", "Wrapped"], ["/my-village", "My Village"], ["/central", "Central Igloo"]]],
              ["Mechanism", [["/blueprint", "The Blueprint"], ["/docs/igloo", "How an igloo is built"], ["/docs/fees", "Where the fees go"], ["/docs/security", "Security model"]]],
              ["Reference", [["/docs", "All documentation"], ["/docs/risks", "Risk disclosures"], ["/docs/privacy", "Privacy"], ["/docs/api", "API"]]],
            ]
          : [
              ["Product", [["/launch", "Launch a token"], ["/register", "Register a token"], ["/explore", "Explore campaigns"], ["/leaderboard", "Leaderboard"]]],
              ["Recipients", [...(PAYS_HOLDERS ? [] : ([["/enroll", "Enroll a wallet"]] as Array<[string, string]>)), ["/enroll#opt-out", "Opt out"], ["/docs/eligibility", "Eligibility"], ["/docs/privacy", "Privacy"]]],
              ["Reference", [["/docs", "Documentation"], ["/docs/security", "Security model"], ["/docs/risks", "Risk disclosures"], ["/docs/api", "API"]]],
            ]
        ).map(([title, links]) => (
          <div key={title as string}>
            <p className="mb-3 font-medium text-text">{title as string}</p>
            <ul className="grid gap-2">
              {(links as string[][]).map(([href, label]) => (
                <li key={href}>
                  <Link href={href!} className="hover:text-text">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </footer>
  );
}
