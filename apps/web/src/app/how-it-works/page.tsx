import type { Metadata } from "next";
import Link from "next/link";
import { Beaver } from "@/components/dam/art";
import { StrategyCompare } from "@/components/dam/compare";
import { FlowDiagram } from "@/components/dam/flow";
import { ReplayBuild } from "@/components/dam/replay";

export const metadata: Metadata = { title: "How it works", description: "Follow 100 SOL of creator fees through a dam: 80 and 20, then buybacks, liquidity and the Reservoir, with a receipt for every step." };

export default function Page() {
  return (
    <div className="container-page pt-10">
      <header className="grid items-end gap-8 lg:grid-cols-[1fr_auto]">
        <div>
          <h1 className="text-5xl md:text-6xl">How a dam is built</h1>
          <p className="mt-4 max-w-[62ch] text-lg">Every token gets a dam. A share of its creator fees funds buybacks, adds liquidity and fills a reserve. Each verified permanent LP lock adds a new section to the dam.</p>
        </div>
        <Beaver pose="survey" className="hidden h-40 w-auto lg:block" />
      </header>

      <section className="pt-14" aria-labelledby="h-flow">
        <h2 id="h-flow" className="text-3xl">Follow 100 SOL</h2>
        <p className="mt-2 mb-6 max-w-[70ch] text-muted">Press any station. Two levels: first the fixed split of a new DAM launch, then the dam's own share, divided by how deep the token's market is.</p>
        <FlowDiagram />
      </section>

      <section className="pt-16" aria-labelledby="h-replay">
        <h2 id="h-replay" className="text-3xl">Watch one cycle, fee to receipt</h2>
        <p className="mt-2 mb-6 max-w-[70ch] text-muted">Fixed test data, so the same thing happens every time. Nothing on this page touches a real token.</p>
        <ReplayBuild />
      </section>

      <section className="grid gap-x-12 gap-y-10 pt-16 lg:grid-cols-2" aria-label="The rules">
        <div>
          <h2 className="text-3xl">What counts as a section</h2>
          <ol className="mt-4 grid list-decimal gap-3 pl-5">
            <li>Until the token has its own pool, the liquidity budget is <b>Waiting for pool</b>. Nothing is deposited anywhere else, and no pool is picked because it shares a ticker.</li>
            <li>When the deposit is confirmed the books say <b>Liquidity added</b>, with the LP tokens received and anything left over.</li>
            <li>Only after separate proof that those LP tokens are locked for good (burned, or held by a lock nobody can open and that never ends) does the dam get a log. A lock with an end date is shown with its date and builds nothing.</li>
            <li>If the lock cannot be verified it says <b>Lock unverified</b>, and the section waits.</li>
            <li>A price moving never adds a log. Neither does liquidity from the token's migration, or anyone else's LP.</li>
          </ol>
        </div>
        <div>
          <h2 className="text-3xl">How the liquidity level is chosen</h2>
          <p className="mt-4 max-w-[60ch]">From measurements, never by hand. The price impact of one fixed reference order (4 SOL in the test environment) is measured in the token's own pool. Three fresh measurements at or above 0.25% switch a dam to low liquidity; it switches back only when three are at or below 0.15%. The gap between the two lines keeps a pool near one of them from flipping back and forth.</p>
          <p className="mt-3 max-w-[60ch]">A cycle keeps the level it opened with. If measurements are missing, stale or contradict each other, the dam waits and says why. These are test-environment starting values; production values are configuration.</p>
          <h2 className="mt-10 text-3xl">What a lock does not do</h2>
          <p className="mt-4 max-w-[60ch]">A lock applies to the LP tokens it names, and a receipt says which. It does not guarantee any value in the pool, any price for the token or any return. Buybacks do not either.</p>
        </div>
      </section>

      <section className="pt-16" aria-labelledby="h-compare">
        <h2 id="h-compare" className="text-3xl">Buy at once, split, or wait</h2>
        <p className="mt-2 mb-8 max-w-[74ch] text-muted">
          Igloo bought a vault's whole balance in one order whenever its price impact was under 3%. A dam prices the whole budget and smaller sizes with fresh quotes, counts the costs a quote does not include, and then buys at once, splits or waits. Both are run here on the same scripted pools, with the same fees.
        </p>
        <StrategyCompare />
      </section>

      <p className="pt-14 text-lg">
        <Link href="/river" className="font-semibold text-river-deep underline decoration-2 underline-offset-[5px]">
          See the dams on the River
        </Link>
      </p>
    </div>
  );
}
