import { brand } from "@holderflow/config/branding";
import { buttonStyles, cn } from "@holderflow/ui/variants";
import Link from "next/link";
import { CENTRAL_SHARE_BPS } from "@/lib/api";
import { fmtBps } from "@/lib/format";
import { LiveActivity } from "./home";
import { BurnFeed } from "./igloo-extras";
import { BlueprintSteps, Eyebrow, FeeSplit, Hills, HomeStats, IglooFigure, SealOrFracture, Sparkle, Village } from "./igloo";
import { GreatFreezeBar, ResidentsTeaser, VillageToday } from "./village-today";

/** A page title in the big display face, centred, with an optional line under it. */
export function PageTitle({ title, sub, eyebrow, hills = false }: { title: string; sub?: string; eyebrow?: React.ReactNode; hills?: boolean }) {
  return (
    <header className="relative text-center">
      {hills && <Hills className="absolute bottom-0 left-0 hidden w-64 md:block" />}
      {hills && <Hills flip className="absolute right-0 bottom-0 hidden w-64 md:block" />}
      {eyebrow && <div className="mb-5">{eyebrow}</div>}
      <h1 className="relative text-5xl md:text-6xl">{title}</h1>
      {sub && <p className="relative mx-auto mt-4 max-w-[52ch] text-xl text-muted">{sub}</p>}
    </header>
  );
}

export function Heading({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="mb-6">
      <h2 className="text-4xl">{title}</h2>
      {sub && <p className="mt-2 max-w-[70ch] text-lg text-muted">{sub}</p>}
    </div>
  );
}

/** The few things this does not do, said plainly. Shown on the home page and on The Blueprint. */
export function Limits() {
  return (
    <div className="grid gap-6 rounded-[28px] bg-ink-2 p-7 md:grid-cols-3 md:p-9">
      <h2 className="text-3xl">What this does not do</h2>
      <ul className="grid gap-2.5 text-muted md:col-span-2 md:grid-cols-2">
        <li>Buying and burning does not guarantee a price, a floor or any return.</li>
        <li>A burn removes tokens from the supply. It does not add value to the ones that remain.</li>
        <li>"Locked" means held by the coin's vault, whose key is kept by this site's signing service. It is not a lock enforced by a program on-chain.</li>
        <li>Fees only arrive while people trade the coin. No trades, no snow.</li>
        <li>Network fees are paid from the vault and reduce what it can buy.</li>
        <li>Blockchain transactions, fee locks and burns cannot be undone.</li>
      </ul>
    </div>
  );
}

export function IglooHome() {
  const [first, ...rest] = brand.heroHeadline.split(". ");
  return (
    <>
      <section className="relative overflow-hidden">
        <div className="container-page relative pt-10 text-center md:pt-12">
          <Eyebrow dot>The launchpad that builds itself</Eyebrow>
          <h1 className="mt-6 text-5xl leading-[0.98] md:text-[6.4rem]">
            {rest.length ? (
              <>
                {first}.<br />
                {rest.join(". ")}
              </>
            ) : (
              brand.heroHeadline
            )}
          </h1>
          <p className="mx-auto mt-6 max-w-[40ch] text-xl text-muted md:text-2xl">{brand.heroSubheadline}</p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <Link href="/launch" className={cn(buttonStyles({ size: "lg" }), "display h-[4.5rem] px-10 text-2xl md:px-14 md:text-3xl")}>
              Build an Igloo
              <svg viewBox="0 0 24 24" className="size-7" aria-hidden>
                <path d="M4 12h15m-6-6 6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </Link>
            {CENTRAL_SHARE_BPS > 0 && (
              <Link href="/central" className={cn(buttonStyles({ size: "lg", variant: "secondary" }), "display h-[4.5rem] border-2 border-flow bg-white px-10 text-2xl text-sky md:px-12 md:text-3xl")}>
                Explore $IGLOO
              </Link>
            )}
          </div>
        </div>
        <div className="relative mt-6">
          <Hills className="absolute bottom-6 left-0 w-[38%] max-w-[35rem]" />
          <Hills flip className="absolute right-0 bottom-6 w-[38%] max-w-[35rem]" />
          <div className="relative mx-auto w-[min(34rem,86vw)]">
            <IglooFigure art face className="w-full" label="The igloo mascot." />
            <Sparkle className="absolute top-0 -right-4 size-14" />
          </div>
        </div>
        <div className="container-page pt-6 pb-4">
          <HomeStats />
          <p className="mt-5 text-center text-xs text-muted">Live figures, read from recorded on-chain transactions.</p>
        </div>
      </section>

      <div className="container-page">
        <section className="grid gap-4 pt-12" aria-label="In the Village now">
          <VillageToday />
          <GreatFreezeBar />
          <ResidentsTeaser />
        </section>

        <section className="grid gap-10 pt-20 lg:grid-cols-2 lg:items-start">
          <div className="min-w-0">
            <Heading title="The deep freeze" sub="Every burn, as it is confirmed. Each one links to its receipt and its transaction." />
            <BurnFeed limit={7} />
          </div>
          <div className="min-w-0">
            <Heading title="Live activity" sub="Confirmed transactions only. The list updates without a refresh." />
            <LiveActivity />
          </div>
        </section>

        <section className="pt-24">
          <Heading title="How IGLOO works" sub="Creator fees turn trading activity into a self-building ecosystem." />
          <BlueprintSteps />
          <Link href="/blueprint" className={buttonStyles({ variant: "secondary", className: "mt-6" })}>
            Read The Blueprint
          </Link>
        </section>

        <section className="grid gap-8 pt-24 lg:grid-cols-2 lg:items-start">
          <div>
            <Heading title="Fracture or seal" sub="After every purchase the price the vault paid is compared with the price it paid last time. The rule is fixed and the same for every coin." />
            <SealOrFracture />
          </div>
          <div>
            <Heading title="Where the fees go" sub={CENTRAL_SHARE_BPS > 0 ? `${fmtBps(10_000 - CENTRAL_SHARE_BPS)} builds the coin's own igloo. ${fmtBps(CENTRAL_SHARE_BPS)} builds the central one.` : "All of a coin's creator fees build its own igloo."} />
            <FeeSplit />
          </div>
        </section>

        <section className="pt-24">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="text-4xl">Active Builders</h2>
              <p className="mt-2 text-lg text-muted">Launched tokens currently building their igloos.</p>
            </div>
            <Link href="/explore" className={buttonStyles({ variant: "secondary" })}>
              View All Igloos
            </Link>
          </div>
          <Village limit={4} />
        </section>

        <section className="pt-24">
          <Limits />
        </section>
      </div>
    </>
  );
}
