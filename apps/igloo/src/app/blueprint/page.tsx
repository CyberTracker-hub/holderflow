import { buttonStyles } from "@holderflow/ui-igloo/variants";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Heading, Limits, PageTitle } from "@/components/igloo-home";
import { BlueprintSteps, Eyebrow, FeeSplit, Hills, IglooFigure, SealOrFracture } from "@/components/igloo";
import { BURNS, CENTRAL_SHARE_BPS } from "@/lib/api";
import { fmtBps } from "@/lib/format";

export const metadata: Metadata = { title: "The Blueprint", description: "How IGLOO works: gather, stockpile, build, freeze." };

export default function BlueprintPage() {
  if (!BURNS) notFound();
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle hills eyebrow={<Eyebrow>The Blueprint</Eyebrow>} title="How IGLOO Works" sub="Creator fees turn trading activity into a self-building ecosystem." />
      <section className="pt-12">
        <BlueprintSteps />
      </section>
      <section className="relative mt-10 grid items-center gap-6 overflow-hidden rounded-[32px] bg-ink-2 px-8 py-9 md:grid-cols-[1fr_1.6fr]">
        <Hills className="absolute right-0 bottom-0 hidden w-72 md:block" flip />
        <IglooFigure count={3} className="mx-auto h-28" label="A few ice blocks." />
        <div className="relative md:border-l-2 md:border-line-soft md:pl-10">
          <h2 className="text-4xl">The Result</h2>
          <p className="mt-3 max-w-[44ch] text-xl text-muted">Every trade lays a block. Every launch builds an Igloo. Together, we grow the Village.</p>
        </div>
      </section>

      <section className="pt-24">
        <Heading title="Fracture or seal" sub="Between Build and Freeze the vault decides how much to burn. The line is the price it paid at its previous purchase." />
        <SealOrFracture />
      </section>

      <section className="grid gap-8 pt-24 lg:grid-cols-2 lg:items-start">
        <div>
          <Heading title="Where the fees go" sub={CENTRAL_SHARE_BPS > 0 ? `Every igloo keeps ${fmtBps(10_000 - CENTRAL_SHARE_BPS)} of its creator fees and sends ${fmtBps(CENTRAL_SHARE_BPS)} to the Central Igloo, the main token's own vault. The main token sends 100% to it.` : "Every igloo keeps all of its creator fees."} />
          <p className="max-w-[60ch] text-muted">The coin's creator sets the split with one signature. Pump.fun then locks it, so nobody can change it afterwards: not the creator, and not this site. Each coin's page shows the split that is actually set on-chain.</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/central" className={buttonStyles({ variant: "secondary" })}>
              See the Central Igloo
            </Link>
            <Link href="/docs" className={buttonStyles({ variant: "secondary" })}>
              Full documentation
            </Link>
          </div>
        </div>
        <FeeSplit />
      </section>

      <section className="pt-24">
        <Limits />
      </section>
    </div>
  );
}
