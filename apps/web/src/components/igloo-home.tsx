import { brand } from "@holderflow/config/branding";
import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { CENTRAL_SHARE_BPS, MAIN_TOKEN_MINT } from "@/lib/api";
import { fmtBps } from "@/lib/format";
import { LiveActivity, SectionHeading } from "./home";
import { CentralIgloo, Cycle, FeeSplit, IglooFigure, IglooLegend, LiveIgloo, SealOrFracture, Village, VillageStats } from "./igloo";

/** Snow over the hero. Decoration only: it is not fed by anything and stops for reduced motion. */
function Snowfall() {
  const flakes = [
    [6, 0, 2], [14, 5, 3], [23, 9, 2], [31, 2, 2], [38, 11, 3], [47, 6, 2], [55, 1, 3], [63, 8, 2], [71, 4, 2], [79, 12, 3], [87, 7, 2], [94, 3, 2],
  ] as const;
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden motion-reduce:hidden" aria-hidden>
      {flakes.map(([left, delay, size]) => (
        <span key={left} className="absolute -top-2 animate-snow rounded-full bg-flow/50" style={{ left: `${left}%`, width: size, height: size, animationDelay: `-${delay}s`, animationDuration: `${12 + (left % 5) * 2}s` }} />
      ))}
    </div>
  );
}

export function IglooHome() {
  const own = 10_000 - CENTRAL_SHARE_BPS;
  return (
    <>
      <section className="relative overflow-hidden border-b border-line">
        <Snowfall />
        <div className="container-page relative grid items-center gap-10 py-16 md:grid-cols-[1.05fr_1fr] md:py-24">
          <div>
            <h1 className="text-4xl md:text-5xl">{brand.heroHeadline}</h1>
            <p className="mt-5 max-w-[48ch] text-lg text-muted">{brand.heroSubheadline}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/launch" className={buttonStyles({ size: "lg" })}>
                Launch a coin
              </Link>
              <Link href="/register" className={buttonStyles({ variant: "secondary", size: "lg" })}>
                Register an existing coin
              </Link>
            </div>
            <Link href="/explore" className="mt-5 inline-block text-sm text-sky underline-offset-4 hover:underline">
              Walk through the village
            </Link>
          </div>
          <figure className="min-w-0">
            {MAIN_TOKEN_MINT ? <LiveIgloo mint={MAIN_TOKEN_MINT} className="w-full" /> : <IglooFigure blocks={[]} className="w-full" label="An unbuilt igloo: the central igloo has no blocks yet." />}
            <figcaption className="mt-3">
              <p className="text-sm text-muted">{MAIN_TOKEN_MINT ? "The central igloo, drawn from its vault's own purchases. One block per purchase." : "The central igloo. It has no blocks yet: the drawing fills in from real purchases, one block each."}</p>
              <div className="mt-2">
                <IglooLegend />
              </div>
            </figcaption>
          </figure>
        </div>
      </section>

      <div className="container-page">
        <section className="pt-10" aria-label="Village figures">
          <VillageStats />
        </section>

        <section className="pt-20">
          <SectionHeading title="How an igloo is built" description="Six steps that repeat for as long as the coin is traded. Each one leaves a transaction anyone can open." />
          <Cycle />
        </section>

        <section className="pt-20">
          <SectionHeading title="Fracture or seal" description="The line is the price the vault paid at its previous purchase. The rule is fixed in the code and the same for every coin." />
          <SealOrFracture />
        </section>

        <section className="pt-20">
          <SectionHeading
            title="Where the creator fees go"
            description={CENTRAL_SHARE_BPS > 0 ? `${fmtBps(own)} builds the coin's own igloo. ${fmtBps(CENTRAL_SHARE_BPS)} builds the central one.` : "All of a coin's creator fees build its own igloo."}
          />
          <FeeSplit />
        </section>

        {CENTRAL_SHARE_BPS > 0 && (
          <section className="pt-20">
            <SectionHeading title="The central igloo" description="The main token's vault. Every coin in the village adds snow to it." />
            <CentralIgloo />
          </section>
        )}

        <section className="pt-20">
            <SectionHeading
              title="The village"
              description="Every coin registered here, ordered by how much its vault has spent."
              action={
                <Link href="/explore" className="text-sm text-sky hover:underline">
                  See every igloo
                </Link>
              }
            />
            <Village limit={6} />
        </section>

        <section className="max-w-3xl pt-20">
          <SectionHeading title="Live activity" description="Confirmed transactions only. The list updates without a refresh." />
          <LiveActivity />
        </section>

        <section className="pt-20">
          <div className="grid gap-6 rounded-lg border border-line p-6 md:grid-cols-3 md:p-8">
            <div className="md:col-span-1">
              <h2 className="text-xl">What this does not do</h2>
            </div>
            <ul className="grid gap-2 text-sm text-muted md:col-span-2 md:grid-cols-2">
              <li>Buying and burning does not guarantee a price, a floor or any return.</li>
              <li>A burn removes tokens from the supply. It does not put value into the ones that remain.</li>
              <li>"Locked" means held by the coin's vault, whose key is kept by this site's signing service. It is not a lock enforced by a program on-chain.</li>
              <li>Fees only arrive while people trade the coin. No trades, no snow.</li>
              <li>Network fees are paid from the vault and reduce what it can buy.</li>
              <li>Blockchain transactions, fee locks and burns cannot be undone.</li>
            </ul>
          </div>
        </section>
      </div>
    </>
  );
}
