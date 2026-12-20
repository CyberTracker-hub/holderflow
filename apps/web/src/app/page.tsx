import { brand } from "@holderflow/config/branding";
import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { FlowIllustration } from "@/components/flow-illustration";
import { IglooHome } from "@/components/igloo-home";
import { BURNS, PAYS_HOLDERS } from "@/lib/api";
import { FeaturedCampaigns, GlobalStats, HowItWorks, LiveActivity, SectionHeading, WalletLookup } from "@/components/home";

export default function HomePage() {
  if (BURNS) return <IglooHome />;
  return (
    <>
      <section className="relative overflow-hidden border-b border-line">
        <FlowIllustration className="absolute inset-0 opacity-90 [mask-image:linear-gradient(90deg,transparent_0%,black_45%)] max-md:opacity-40 max-md:[mask-image:none]" />
        <div className="container-page relative py-20 md:py-28">
          <div className="max-w-[34rem]">
            <h1 className="text-4xl md:text-5xl">{brand.heroHeadline}</h1>
            <p className="mt-5 max-w-[46ch] text-lg text-muted">{brand.heroSubheadline}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/launch" className={buttonStyles({ size: "lg" })}>
                Launch a token
              </Link>
              <Link href="/register" className={buttonStyles({ variant: "secondary", size: "lg" })}>
                Register existing token
              </Link>
            </div>
            <Link href="/network" className="mt-5 inline-block text-sm text-sky underline-offset-4 hover:underline">
              Explore the live network
            </Link>
          </div>
        </div>
      </section>

      <div className="container-page">
        <section className="pt-10" aria-label="Network statistics">
          <GlobalStats />
        </section>

        <section className="pt-20">
          <SectionHeading title="How it works" description="Five steps, each of which leaves a transaction anyone can check." />
          <HowItWorks />
        </section>

        <div className="grid gap-x-10 gap-y-16 pt-20 lg:grid-cols-[1.15fr_1fr]">
          <section>
            <SectionHeading
              title="Live activity"
              description="Confirmed transactions only. The list updates without a refresh."
              action={
                <Link href="/network" className="text-sm text-sky hover:underline">
                  Open network view
                </Link>
              }
            />
            <LiveActivity />
          </section>
          <section>
            <SectionHeading title="Look up a wallet" description="See which campaigns a wallet is eligible for, what it has received and why it may be excluded." />
            <WalletLookup />
            <div className="mt-8 rounded-lg border border-line bg-ink-2 p-5 text-sm">
              {PAYS_HOLDERS ? (
                <>
                  <p className="font-medium">Who receives distributions?</p>
                  <p className="mt-1 text-muted">Every wallet that holds a campaign's token is paid automatically, in proportion to what it holds. There is nothing to sign up for. If you would rather receive nothing, opt out with one signature.</p>
                  <Link href="/enroll#opt-out" className={buttonStyles({ variant: "secondary", size: "sm", className: "mt-4" })}>
                    Opt out
                  </Link>
                </>
              ) : (
                <>
                  <p className="font-medium">Want to receive distributions?</p>
                  <p className="mt-1 text-muted">Tokens are only ever sent to wallets that opted in. Enrolling takes one signature and no funds; you can opt out the same way.</p>
                  <Link href="/enroll" className={buttonStyles({ variant: "secondary", size: "sm", className: "mt-4" })}>
                    Enroll a wallet
                  </Link>
                </>
              )}
            </div>
          </section>
        </div>

        <section className="pt-20">
          <SectionHeading
            title="Campaigns"
            description="Ordered by observed retention, not by how many wallets were reached."
            action={
              <Link href="/explore" className="text-sm text-sky hover:underline">
                Explore all campaigns
              </Link>
            }
          />
          <FeaturedCampaigns />
        </section>

        <section className="pt-20">
          <div className="grid gap-6 rounded-lg border border-line p-6 md:grid-cols-3 md:p-8">
            <div className="md:col-span-1">
              <h2 className="text-xl">What this does not do</h2>
            </div>
            <ul className="grid gap-2 text-sm text-muted md:col-span-2 md:grid-cols-2">
              <li>Distribution does not guarantee trading activity or price.</li>
              <li>Receiving tokens does not mean a wallet is interested in them.</li>
              <li>Recipients can sell immediately.</li>
              <li>Network fees and account rent reduce what can be distributed.</li>
              <li>A wallet is an address, not a person.</li>
              <li>Blockchain transactions are generally irreversible.</li>
            </ul>
          </div>
        </section>
      </div>
    </>
  );
}
