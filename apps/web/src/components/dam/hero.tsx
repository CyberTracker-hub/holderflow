"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import type { Valley } from "@/lib/dam-layout";
import { waterLevel } from "@/lib/dam-layout";
import { ago, fmtSummary, ticker, useDam, useRiver } from "@/lib/dam";
import { useNow } from "@/lib/hooks";
import { SimStamp } from "./bits";
import { DamScene, ResponsiveDam, type SceneSection } from "./dam-scene";

/** The valley of the wide desktop sheet: a long left bank to write on, the dam on the right. */
const HERO: Valley = { width: 1280, height: 540, crestY: 150, bedY: 468, leftTopX: 770, leftBedX: 880, rightTopX: 1200, rightBedX: 1090, courseHeight: 30, logLength: 76 };

const SUB = "Every token gets a dam. A share of its creator fees funds buybacks, adds liquidity and fills a reserve. Each verified permanent LP lock adds a new section to the dam.";

function Words() {
  return (
    <>
      <h1 className="text-[clamp(2.6rem,6.2vw,4.5rem)] leading-[0.98]">
        Pump launches it.
        <br />
        DAM builds it.
      </h1>
      <p className="mt-5 max-w-[46ch] text-lg">{SUB}</p>
      <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3">
        <Link href="/launch" className={buttonStyles({ size: "lg" })}>
          Launch a token
        </Link>
        <Link href="/river" className="inline-flex min-h-11 items-center text-lg font-semibold underline decoration-2 underline-offset-[5px] hover:text-river-deep">
          Explore dams
        </Link>
      </div>
    </>
  );
}

/** The home page's first screen: the working drawing of a real dam on the list, not a picture of one. */
export function Hero() {
  const river = useRiver("");
  const now = useNow(30_000);
  // The dam shown is the one with the most recent permanent section; failing that, the newest dam.
  const built = (river.data?.items ?? []).filter((d) => d.sections > 0 && !d.isBigDam).slice(0, 6);
  const featured = [...built].sort((a, b) => b.sections - a.sections)[0] ?? river.data?.items[0] ?? null;
  const detail = useDam(featured?.mint ?? "");
  const dam = featured && detail.data && detail.data.mint === featured.mint ? detail.data : null;
  const sections: SceneSection[] = dam ? dam.sectionList.map((s, i) => ({ id: s.id, label: `Section ${i + 1} of ${ticker(dam)}`, href: `/dam/${dam.mint}/receipt/${s.id}` })) : [];
  const caption = dam ? `${ticker(dam)}: ${dam.sections} ${dam.sections === 1 ? "section" : "sections"}` : null;
  const water = dam ? waterLevel(BigInt(dam.reservoir), 10n ** BigInt(dam.quote.decimals)) : 0.2;
  const title = dam ? `The dam of ${ticker(dam)}, drawn from its ${dam.sections} permanent sections. Each log opens a receipt.` : "A dam under construction";

  const ticket = dam?.lastEvent ? (
    <div className="sheet w-[22rem] px-4 py-2.5 shadow-[4px_4px_0_0_var(--color-pine)]">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-sm">
          Latest on{" "}
          <Link href={`/dam/${dam.mint}`} className="display text-base hover:underline">
            {ticker(dam)}
          </Link>
        </p>
        {dam.simulated && <SimStamp />}
      </div>
      <p className="mt-0.5 truncate font-semibold">{dam.lastEvent.title}</p>
      <div className="flex items-center justify-between gap-3">
        <p className="tabular truncate text-sm text-muted">
          {fmtSummary(dam.lastEvent.summary, dam)}, {ago(dam.lastEvent.at, now)}
        </p>
        <Link href={`/dam/${dam.mint}/receipt/${dam.lastEvent.id}`} className="inline-flex min-h-9 shrink-0 items-center text-sm font-semibold text-river-deep underline underline-offset-4">
          Open receipt
        </Link>
      </div>
    </div>
  ) : null;

  return (
    <section className="border-b-2 border-pine" aria-label="Introduction">
      {/* Wide screens: one sheet. The left bank carries the words, the dam is being built on the right. */}
      <div className="relative hidden xl:block">
        {/* the banks run on to both edges of the window */}
        <div className="absolute top-[9.72rem] bottom-0 left-0 w-[calc((100vw-min(100vw,82rem))/2+2.1rem)] border-t-[3px] border-pine bg-paper-2" aria-hidden />
        <div className="absolute top-[9.72rem] right-0 bottom-0 w-[calc((100vw-min(100vw,82rem))/2+2.1rem)] border-t-[3px] border-pine bg-paper-2" aria-hidden />
      <div className="container-page relative h-[35rem]">
        <DamScene sections={sections} legacyBlocks={dam?.legacyBlocks ?? 0} stage={dam?.stage ?? "ACTIVE"} water={water} valley={HERO} title={title} caption={caption} className="absolute inset-x-8 top-0 h-full w-[calc(100%-4rem)] [&]:overflow-visible" beaver="place" />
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
          <ResponsiveDam sections={sections} legacyBlocks={dam?.legacyBlocks ?? 0} stage={dam?.stage ?? "ACTIVE"} water={water} title={title} caption={caption} />
        </div>
        {ticket && <div className="mt-2">{ticket}</div>}
      </div>
    </section>
  );
}
