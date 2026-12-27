"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import type { Valley } from "@/lib/dam-layout";
import { percent, shortAddress, useXTokens } from "@/lib/xlayer";
import { SimStamp } from "./bits";
import { DamScene, ResponsiveDam, type SceneSection } from "./dam-scene";

/** The valley of the wide desktop sheet: a long left bank to write on, the dam on the right. */
const HERO: Valley = { width: 1280, height: 540, crestY: 150, bedY: 468, leftTopX: 770, leftBedX: 880, rightTopX: 1200, rightBedX: 1090, courseHeight: 30, logLength: 76 };
/** The river as it is: this drawing measures nothing, so the water stands at one fixed height and has no gauge. */
const WATER = 0.3;

function Words() {
  return (
    <>
      <h1 className="text-[clamp(2.6rem,6.2vw,4.5rem)] leading-[0.98]">
        Every trade
        <br />
        builds the dam.
      </h1>
      <p className="mt-5 max-w-[46ch] text-lg">Launch a token on X Layer. The tax on each trade is split by the token&apos;s own contracts: part is burned, part becomes liquidity nobody can take out, and part goes to The Big DAM.</p>
      <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3">
        <Link href="/x/launch" className={buttonStyles({ size: "lg" })}>
          Launch a token
        </Link>
        <Link href="/x/how-it-works" className="inline-flex min-h-11 items-center text-lg font-semibold underline decoration-2 underline-offset-[5px] hover:text-river-deep">
          How it works
        </Link>
      </div>
    </>
  );
}

/** The home page's first screen. The dam is the register itself: one log for each token launched here, and each log opens its token. */
export function XHero() {
  const tokens = useXTokens();
  // The list arrives newest first; a dam is built from the bottom, so the first launch is the first log.
  const built = [...(tokens.data?.items ?? [])].reverse();
  const sections: SceneSection[] = built.map((t) => ({ id: t.address, label: `${t.name} $${t.symbol}`, href: `/x/${t.address}` }));
  const count = built.length;
  const caption = tokens.data ? (count === 0 ? "The first launch lays the first log" : `${count} ${count === 1 ? "token" : "tokens"} launched here`) : null;
  const title = count === 0 ? "The DAM.FUN dam, with no logs yet. Each token launched here adds one." : `The DAM.FUN dam: one log for each of the ${count} ${count === 1 ? "token" : "tokens"} launched here. Each log opens its token.`;
  const latest = tokens.data?.items[0] ?? null;
  const scene = { sections, water: WATER, title, caption, showGauge: false, action: "Open the token.", unit: "tokens" } as const;

  const ticket = latest ? (
    <div className="sheet w-[22rem] px-4 py-2.5 shadow-[4px_4px_0_0_var(--color-pine)]">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm">Latest launch</p>
        {latest.simulated && <SimStamp />}
      </div>
      <p className="mt-0.5 truncate font-semibold">
        {latest.name} <span className="tabular font-normal text-muted">${latest.symbol}</span>
      </p>
      <div className="flex items-center justify-between gap-3">
        <p className="tabular truncate text-sm text-muted">
          Tax {percent(latest.taxBuyBps)}, {shortAddress(latest.address)}
        </p>
        <Link href={`/x/${latest.address}`} className="inline-flex min-h-9 shrink-0 items-center text-sm font-semibold text-river-deep underline underline-offset-4">
          Open token
        </Link>
      </div>
    </div>
  ) : null;

  return (
    <section className="border-b-2 border-pine" aria-label="Introduction">
      {/* Wide screens: one sheet. The left bank carries the words, the dam stands on the right. */}
      <div className="relative hidden xl:block">
        {/* the banks run on to both edges of the window */}
        <div className="absolute top-[9.72rem] bottom-0 left-0 w-[calc((100vw-min(100vw,82rem))/2+2.1rem)] border-t-[3px] border-pine bg-paper-2" aria-hidden />
        <div className="absolute top-[9.72rem] right-0 bottom-0 w-[calc((100vw-min(100vw,82rem))/2+2.1rem)] border-t-[3px] border-pine bg-paper-2" aria-hidden />
        <div className="container-page relative h-[35rem]">
          <DamScene {...scene} valley={HERO} className="absolute inset-x-8 top-0 h-full w-[calc(100%-4rem)] [&]:overflow-visible" beaver="place" />
          <div className="absolute top-[12.4rem] left-8 w-[40rem]">
            <Words />
          </div>
          <div className="absolute top-2 right-[32rem]">{ticket}</div>
        </div>
      </div>
      {/* Narrow screens: words, action, drawing. The list follows. */}
      <div className="container-page py-8 xl:hidden">
        <Words />
        <div className="mt-8">
          <ResponsiveDam {...scene} />
        </div>
        {ticket && <div className="mt-2">{ticket}</div>}
      </div>
    </section>
  );
}
