"use client";

import { cn } from "@holderflow/ui/variants";
import { Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { NETWORK } from "@/lib/api";
import { useLiveEvents } from "@/lib/hooks";
import { notifyBlock } from "../watch";
import { NETWORK_NAME, useDamStatus } from "@/lib/dam";
import { useWatchlist } from "@/lib/watchlist";
import { WalletButton } from "../wallet-button";
import { BeaverMark, Wordmark } from "./art";

const LINKS: ReadonlyArray<readonly [string, string]> = [
  ["/river", "River"],
  ["/my-dams", "My Dams"],
  ["/race", "The Race"],
  ["/x", "X Layer"],
  ["/how-it-works", "How it works"],
];
const MORE: ReadonlyArray<readonly [string, string]> = [
  ["/big-dam", "The Big DAM"],
  ["/launch", "Launch a token"],
];

/** The strip that says what environment this is. In the simulation it is on every page and cannot be closed. */
/** Set by `pnpm demo` only, so the marker is on the page from the first paint and not only once the API has answered. */
const SIMULATION_BUILD = process.env.NEXT_PUBLIC_DAM_SIMULATION === "1";

function EnvironmentBar() {
  const status = useDamStatus();
  if (status.data?.simulated || (SIMULATION_BUILD && !status.isError)) {
    return (
      <div className="border-b-2 border-pine bg-signal px-4 py-1.5 text-center text-sm font-semibold text-pine" role="note">
        <span className="font-extrabold">Simulation.</span> Fixed test data: no wallet, no keys, no real transactions. Nothing here has value.
      </div>
    );
  }
  if (status.isError) {
    return (
      <div className="border-b-2 border-pine bg-paper-3 px-4 py-1.5 text-center text-sm font-semibold" role="status">
        The API is not answering. Figures on this page may be missing until it does.
      </div>
    );
  }
  if (NETWORK !== "mainnet-beta") {
    return (
      <div className="border-b-2 border-pine bg-paper-3 px-4 py-1.5 text-center text-sm font-semibold" role="note">
        {NETWORK_NAME[NETWORK] ?? NETWORK}: a test network. Tokens and SOL here have no value.
      </div>
    );
  }
  return null;
}

/** On a real deployment: listens for confirmed burns and raises the notifications a visitor asked for on My Dams. Not mounted in the simulation, which has no event stream. */
function LiveNotifier() {
  useLiveEvents(notifyBlock);
  return null;
}

export function DamChrome() {
  const status = useDamStatus();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const followed = useWatchlist().mints.length;
  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`) || (href === "/river" && pathname.startsWith("/dam/"));
  useEffect(() => setOpen(false), [pathname]);

  return (
    <header className="border-b-2 border-pine bg-paper">
      {status.data?.mode === "live" && <LiveNotifier />}
      <EnvironmentBar />
      <nav className="container-page flex h-16 items-center gap-2 sm:gap-3" aria-label="Main">
        <Link href="/" className="flex shrink-0 items-center gap-2.5 rounded-md" aria-label="DAM.FUN, home">
          <BeaverMark size={38} title="" className="size-8 sm:size-[2.375rem]" />
          <Wordmark className="h-[1.05rem] w-auto sm:h-[1.35rem]" aria-hidden />
        </Link>
        <ul className="mx-auto hidden items-center gap-1 lg:flex">
          {LINKS.map(([href, label]) => (
            <li key={href}>
              <Link href={href} aria-current={active(href) ? "page" : undefined} className={cn("flex h-10 items-center rounded-md px-3.5 text-base font-semibold whitespace-nowrap hover:bg-paper-2", active(href) && "bg-pine text-paper hover:bg-pine")}>
                {label}
                {href === "/my-dams" && followed > 0 && <span className={cn("tabular ml-1.5 rounded-sm px-1.5 text-xs font-bold", active(href) ? "bg-paper text-pine" : "bg-pine text-paper")}>{followed}</span>}
              </Link>
            </li>
          ))}
        </ul>
        <div className="ml-auto flex shrink-0 items-center gap-2 lg:ml-0">
          <WalletButton />
          <button className="grid size-11 place-items-center rounded-md border-2 border-pine bg-surface lg:hidden" onClick={() => setOpen((o) => !o)} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} aria-controls="mobile-menu">
            {open ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
          </button>
        </div>
      </nav>
      {open && (
        <div id="mobile-menu" className="border-t-2 border-pine lg:hidden">
          <div className="container-page ledger grid py-2">
            {[...LINKS, ...MORE].map(([href, label]) => (
              <Link key={href} href={href} aria-current={active(href) ? "page" : undefined} className={cn("flex min-h-12 items-center justify-between px-1 text-lg font-semibold", active(href) && "text-river-deep")}>
                {label}
                {href === "/my-dams" && followed > 0 && <span className="tabular rounded-sm bg-pine px-2 text-sm text-paper">{followed}</span>}
              </Link>
            ))}
          </div>
        </div>
      )}
    </header>
  );
}

export function DamFooter() {
  const groups: Array<[string, Array<[string, string]>]> = [
    ["Explore", [["/river", "The River"], ["/my-dams", "My Dams"], ["/race", "The Race"], ["/big-dam", "The Big DAM"]]],
    ["Build", [["/launch", "Launch a token"], ["/register", "Register an existing token"], ["/how-it-works", "How it works"], ["/brand", "Brand and artwork"]]],
    ["Reference", [["/docs", "Documentation"], ["/docs/fees", "Where the fees go"], ["/docs/security", "Security model"], ["/docs/risks", "Risk disclosures"]]],
  ];
  return (
    <footer className="mt-24 border-t-2 border-pine bg-paper-2">
      <div className="container-page grid gap-10 py-12 md:grid-cols-[1.5fr_1fr_1fr_1fr]">
        <div>
          <div className="flex items-center gap-2.5">
            <BeaverMark size={40} title="" />
            <Wordmark className="h-6 w-auto" />
          </div>
          <p className="mt-4 max-w-[40ch] text-sm text-muted">Build the DAM. A share of each token's creator fees funds buybacks, adds liquidity and fills a reserve, and every step leaves a receipt.</p>
          <p className="mt-3 max-w-[40ch] text-sm text-muted">DAM.FUN is an independent brand. It is not affiliated with or endorsed by Pump. Locked liquidity does not guarantee any pool value, any price or any return. Nothing here is financial advice.</p>
        </div>
        {groups.map(([title, links]) => (
          <div key={title}>
            <p className="display mb-3 text-lg">{title}</p>
            <ul className="grid gap-1">
              {links.map(([href, label]) => (
                <li key={href}>
                  <Link href={href} className="inline-flex min-h-9 items-center text-sm font-medium text-pine underline-offset-4 hover:underline">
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
