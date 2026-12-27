import { ANTI_FARMER_SECONDS, FLAP_XLAYER, TAX_RATES, TAX_TOKEN_SUFFIX, explorerAddress } from "@holderflow/xlayer";
import { buttonStyles } from "@holderflow/ui/variants";
import type { Metadata } from "next";
import Link from "next/link";
import { Beaver } from "@/components/dam/art";
import { BigDamCard, Split } from "@/components/dam/x-pages";

export const metadata: Metadata = { title: "How it works", description: "How a token is launched on X Layer through Flap with the DAM split, where the tax on each trade goes, what can and cannot change afterwards, and how to check it." };

const rates = TAX_RATES.map((bps) => `${bps / 100}%`);
const RATES = `${rates.slice(0, -1).join(", ")} or ${rates.at(-1)}`;
const FIRST_DAYS = Number(ANTI_FARMER_SECONDS / 86_400n);

export default function Page() {
  const steps: Array<[string, React.ReactNode]> = [
    ["You fill in the token", <>A name, a ticker, an image, a description, and the tax on each buy and sell: {RATES}. You may add a first buy of your own in OKB.</>],
    ["The image is stored", <>The image and description are stored with Flap, where the token will be traded. Nothing is on a chain yet.</>],
    ["An address is found", <>Flap gives every tax token an address ending in {TAX_TOKEN_SUFFIX}. Your browser searches for one; it takes a few seconds, and you see the address before you sign.</>],
    ["The launch is tried first", <>The exact transaction is tried against X Layer without being sent. If it would fail, you are told why and nothing is signed.</>],
    ["You sign one transaction", <>In your own wallet, straight to Flap&apos;s contract. DAM.FUN never holds your key, never signs for you and never holds your funds.</>],
    ["The token is listed here", <>Only after this site has read your transaction from X Layer and found the DAM split in it. A token launched on Flap with another split is not listed.</>],
  ];
  return (
    <div className="container-page pt-10">
      <header className="grid items-end gap-8 lg:grid-cols-[1fr_auto]">
        <div>
          <h1 className="text-5xl md:text-6xl">How it works</h1>
          <p className="mt-4 max-w-[62ch] text-lg">A token is launched on X Layer through Flap&apos;s contracts, in one transaction from your own wallet. From then on the tax on each trade is split by the token&apos;s own contracts, and every figure can be read from X Layer.</p>
        </div>
        <Beaver pose="survey" className="hidden h-40 w-auto lg:block" />
      </header>

      <section className="pt-14" aria-labelledby="h-launch">
        <h2 id="h-launch" className="text-3xl">A launch, step by step</h2>
        <ol className="mt-6 grid gap-x-10 gap-y-6 md:grid-cols-2 lg:grid-cols-3">
          {steps.map(([title, text], i) => (
            <li key={title} className="border-t-2 border-pine pt-4">
              <p className="tabular text-sm font-semibold text-muted">Step {i + 1}</p>
              <h3 className="mt-1 text-xl">{title}</h3>
              <p className="mt-2 max-w-[44ch] text-muted">{text}</p>
            </li>
          ))}
        </ol>
        <p className="mt-8">
          <Link href="/x/launch" className={buttonStyles({ size: "lg" })}>
            Launch a token
          </Link>
        </p>
      </section>

      <section className="pt-16" aria-labelledby="h-tax">
        <h2 id="h-tax" className="sr-only">
          Where the tax goes
        </h2>
        <Split />
      </section>

      <section className="grid gap-x-12 gap-y-10 pt-16 lg:grid-cols-2" aria-label="The rules">
        <div>
          <h2 className="text-3xl">What cannot change</h2>
          <ul className="mt-4 grid list-disc gap-3 pl-5">
            <li>The tax on buys and sells, and how it is split. Both are written into the token when it is created.</li>
            <li>The creator has no setting for either, and receives none of the tax.</li>
            <li>DAM.FUN has no key to any token launched here. It cannot pause a token, move its liquidity or change its split.</li>
            <li>The liquidity added from the tax: its LP tokens go to the dead address, which nobody holds the key to.</li>
          </ul>
        </div>
        <div>
          <h2 className="text-3xl">What can</h2>
          <ul className="mt-4 grid list-disc gap-3 pl-5">
            <li>Flap&apos;s administrators can change the address that receives The Big DAM&apos;s share of a token&apos;s tax, and the address that receives Flap&apos;s own fee. Each token&apos;s page shows who is paid right now, and says so if it is no longer The Big DAM.</li>
            <li>Flap sets its own fee. Each token&apos;s page shows the rate its contracts report.</li>
            <li>
              For the first {FIRST_DAYS} days on the exchange the tax applies to trades in every pool, afterwards to the token&apos;s main pool. That is Flap&apos;s rule against tax farming.
            </li>
          </ul>
        </div>
      </section>

      <div className="pt-16">
        <BigDamCard />
      </div>

      <section className="grid gap-x-12 gap-y-10 pt-16 lg:grid-cols-2" aria-label="Checking and risks">
        <div>
          <h2 className="text-3xl">How to check a token</h2>
          <ol className="mt-4 grid list-decimal gap-3 pl-5">
            <li>Open its page here and follow the link to the transaction that created it. The split and the receiver are in that transaction.</li>
            <li>Read &ldquo;On X Layer now&rdquo; on the same page: the receiver, what has been paid to it, and what has been added as liquidity. Those figures are asked from the token&apos;s own contracts each time, not kept by this site.</li>
            <li>
              Or ask the contracts yourself. Tokens are created by{" "}
              <a href={explorerAddress(FLAP_XLAYER.portal)} target="_blank" rel="noreferrer" className="font-semibold text-river-deep underline">
                Flap&apos;s Portal on X Layer
              </a>
              .
            </li>
          </ol>
        </div>
        <div>
          <h2 className="text-3xl">What this does not promise</h2>
          <p className="mt-4 max-w-[60ch]">A burn, or liquidity that cannot be taken out, does not guarantee any price for a token, any value in its pool or any return. Most new tokens lose most of their value. A tax makes every trade cost more.</p>
          <p className="mt-3 max-w-[60ch]">The tokens and their trading run on Flap&apos;s contracts, which DAM.FUN did not write and does not control. DAM.FUN is not affiliated with or endorsed by Flap, OKX or X Layer. Nothing here is financial advice.</p>
        </div>
      </section>

      <p className="pt-14 text-lg">
        <Link href="/" className="font-semibold text-river-deep underline decoration-2 underline-offset-[5px]">
          See the tokens launched here
        </Link>
      </p>
    </div>
  );
}
