"use client";

import { buttonStyles, cn } from "@holderflow/ui/variants";
import { Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { NETWORK, XLAYER_ONLY } from "@/lib/api";
import { useLiveEvents } from "@/lib/hooks";
import { notifyBlock } from "../watch";
import { NETWORK_NAME, useDamStatus } from "@/lib/dam";
import { useWatchlist } from "@/lib/watchlist";
import { useXConfig } from "@/lib/xlayer";
import { WalletButton } from "../wallet-button";
import { BeaverMark, Wordmark } from "./art";

/** The site's front is X Layer. The Solana dams are one section of it, with their own row of links. */
const LINKS: ReadonlyArray<readonly [string, string]> = [
  ["/", "Tokens"],
  ["/x/explorer", "Explorer"],
  ["/x/verify", "Verify"],
  ["/x/how-it-works", "How it works"],
  // An X Layer-only deployment has no Solana section to link to.
  ...(XLAYER_ONLY ? [] : ([["/solana", "Solana"]] as const)),
];
const SOLANA_LINKS: ReadonlyArray<readonly [string, string]> = [
  ["/river", "River"],
  ["/explorer", "Explorer"],
  ["/my-dams", "My Dams"],
  ["/race", "The Race"],
  ["/big-dam", "The Big DAM"],
  ["/how-it-works", "How a dam is built"],
  ["/launch", "Launch on Solana"],
];
const SOLANA_PATHS = ["/solana", "/river", "/dam", "/my-dams", "/race", "/big-dam", "/how-it-works", "/launch", "/register", "/creator", "/docs", "/explorer", "/verify", "/connect", "/simulator", "/wallet"];
const under = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);
export const inSolanaSection = (pathname: string) => !XLAYER_ONLY && SOLANA_PATHS.some((href) => under(pathname, href));

/** The strip that says what environment this is. In the simulation it is on every page and cannot be closed. */
/** Set by `pnpm demo` only, so the marker is on the page from the first paint and not only once the API has answered. */
const SIMULATION_BUILD = process.env.NEXT_PUBLIC_DAM_SIMULATION === "1";

/** On an X Layer-only site the only API is the X Layer one, so that is the one whose silence is reported. */
function XLayerBar() {
  const config = useXConfig();
  if (config.data?.simulated) {
    return (
      <div className="border-b-2 border-pine bg-signal px-4 py-1.5 text-center text-sm font-semibold text-pine" role="note">
        <span className="font-extrabold">Simulation.</span> Fixed test data: no wallet, no keys, no real transactions. Nothing here has value.
      </div>
    );
  }
  if (config.isError) {
    return (
      <div className="border-b-2 border-pine bg-paper-3 px-4 py-1.5 text-center text-sm font-semibold" role="status">
        The API is not answering. Figures on this page may be missing until it does.
      </div>
    );
  }
  return null;
}

function EnvironmentBar({ solana }: { solana: boolean }) {
  return XLAYER_ONLY ? <XLayerBar /> : <SolanaAwareBar solana={solana} />;
}

function SolanaAwareBar({ solana }: { solana: boolean }) {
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
  // The Solana network of this deployment says nothing about X Layer, so the note stays in the Solana section.
  if (solana && NETWORK !== "mainnet-beta") {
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
  const solana = inSolanaSection(pathname);
  const active = (href: string) => (href === "/" ? pathname === "/" || /^\/x\/0x/i.test(pathname) : href === "/solana" ? solana : href === "/river" ? under(pathname, "/river") || under(pathname, "/dam") : under(pathname, href));
  useEffect(() => setOpen(false), [pathname]);
  const count = (href: string, on: boolean) => href === "/my-dams" && followed > 0 && <span className={cn("tabular ml-1.5 rounded-sm px-1.5 text-xs font-bold", on ? "bg-paper text-pine" : "bg-pine text-paper")}>{followed}</span>;

  return (
    <header className="border-b-2 border-pine bg-paper">
      {status.data?.mode === "live" && <LiveNotifier />}
      <EnvironmentBar solana={solana} />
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
              </Link>
            </li>
          ))}
        </ul>
        <div className="ml-auto flex shrink-0 items-center gap-2 lg:ml-0">
          {/* A Solana wallet is of use only among the Solana dams. An X Layer launch asks for the EVM wallet when it needs it. */}
          {solana ? (
            <WalletButton />
          ) : (
            <Link href="/x/launch" aria-current={pathname === "/x/launch" ? "page" : undefined} className={cn(buttonStyles({ size: "sm" }), "h-11 whitespace-nowrap")}>
              Launch a token
            </Link>
          )}
          <button className="grid size-11 place-items-center rounded-md border-2 border-pine bg-surface lg:hidden" onClick={() => setOpen((o) => !o)} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} aria-controls="mobile-menu">
            {open ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
          </button>
        </div>
      </nav>
      {solana && (
        <nav className="hidden border-t-2 border-pine bg-paper-2 lg:block" aria-label="Solana dams">
          <div className="container-page flex h-12 items-center gap-1">
            <p className="mr-3 text-sm font-semibold text-muted">Solana dams</p>
            {SOLANA_LINKS.map(([href, label]) => (
              <Link key={href} href={href} aria-current={active(href) ? "page" : undefined} className={cn("flex h-9 items-center rounded-md px-3 text-sm font-semibold whitespace-nowrap hover:bg-paper-3", active(href) && "bg-pine text-paper hover:bg-pine")}>
                {label}
                {count(href, active(href))}
              </Link>
            ))}
          </div>
        </nav>
      )}
      {open && (
        <div id="mobile-menu" className="border-t-2 border-pine lg:hidden">
          <div className="container-page ledger grid py-2">
            {[...LINKS, ["/x/launch", "Launch a token"] as const].map(([href, label]) => (
              <Link key={href} href={href} aria-current={active(href) ? "page" : undefined} className={cn("flex min-h-12 items-center justify-between px-1 text-lg font-semibold", active(href) && "text-river-deep")}>
                {label}
              </Link>
            ))}
            {!XLAYER_ONLY && (
              <>
                <p className="px-1 pt-4 pb-1 text-sm font-semibold text-muted">Solana dams</p>
                {SOLANA_LINKS.map(([href, label]) => (
                  <Link key={href} href={href} aria-current={active(href) ? "page" : undefined} className={cn("flex min-h-12 items-center justify-between px-1 text-lg font-semibold", active(href) && "text-river-deep")}>
                    {label}
                    {count(href, false)}
                  </Link>
                ))}
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

export function DamFooter() {
  const xLayer: Array<[string, Array<[string, string]>]> = [
    ["X Layer", [["/", "Tokens launched here"], ["/x/launch", "Launch a token"], ["/x/how-it-works", "How it works"], ["/x/how-it-works#big-dam", "The Big DAM"]]],
    ["X Layer tools", [["/x/explorer", "Explorer"], ["/x/verify", "Verify launch"], ["/x/connect", "Connect existing token"], ["/x/simulator", "Tax calculator"], ["/x/wallet", "My wallet"]]],
  ];
  const groups: Array<[string, Array<[string, string]>]> = XLAYER_ONLY
    ? [...xLayer, ["DAM.FUN", [["/brand", "Brand and artwork"]]]]
    : [
        ...xLayer,
        ["Solana dams", [["/solana", "Overview"], ["/river", "The River"], ["/explorer", "Explorer"], ["/race", "The Race"], ["/how-it-works", "How a dam is built"], ["/launch", "Launch on Solana"], ["/register", "Register an existing token"]]],
        ["Solana tools", [["/verify", "Verify launch"], ["/connect", "Connect existing token"], ["/simulator", "Market Simulator"], ["/wallet", "My wallet"], ["/docs", "Solana documentation"], ["/docs/risks", "Risk disclosures"], ["/brand", "Brand and artwork"]]],
      ];
  return (
    <footer className="mt-24 border-t-2 border-pine bg-paper-2">
      <div className={cn("container-page grid gap-10 py-12 md:grid-cols-2", XLAYER_ONLY ? "lg:grid-cols-[1.5fr_1fr_1fr_1fr]" : "lg:grid-cols-[1.5fr_1fr_1fr_1fr_1fr]")}>
        <div>
          <div className="flex items-center gap-2.5">
            <BeaverMark size={40} title="" />
            <Wordmark className="h-6 w-auto" />
          </div>
          <p className="mt-4 max-w-[40ch] text-sm text-muted">Build the DAM. On X Layer the tax on each trade of a token launched here is burned, added as liquidity that stays, and shared with The Big DAM.</p>
          <p className="mt-3 max-w-[40ch] text-sm text-muted">DAM.FUN is an independent brand. It is not affiliated with or endorsed by {XLAYER_ONLY ? "Flap, OKX or X Layer" : "Flap, OKX, X Layer or Pump"}. A burn or locked liquidity does not guarantee any pool value, any price or any return. Nothing here is financial advice.</p>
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
