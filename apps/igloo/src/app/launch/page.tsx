import type { Metadata } from "next";
import Link from "next/link";
import { PageTitle } from "@/components/igloo-home";
import { FeeSplit, IglooFigure, Sparkle } from "@/components/igloo";
import { BURNS } from "@/lib/api";
import { Launch } from "./launch";

export const metadata: Metadata = { title: BURNS ? "Build an Igloo" : "Launch a token" };

export default function Page() {
  if (!BURNS) {
    return (
      <div className="container-page py-10">
        <PageTitle title="Launch a token" sub="Create a coin on Pump.fun from your own wallet. You sign the creation yourself; afterwards you can register a campaign for it." />
        <div className="pt-8">
          <Launch />
        </div>
      </div>
    );
  }
  return (
    <div className="container-page grid gap-10 overflow-x-clip pt-10 pb-4 lg:grid-cols-[1fr_1.05fr] lg:items-start">
      <div>
        <div className="relative inline-block">
          <h1 className="text-5xl leading-[0.98] md:text-[5.6rem]">
            Build an
            <br />
            Igloo
          </h1>
          <Sparkle className="absolute -top-3 -right-12 hidden size-12 md:block" />
        </div>
        <p className="mt-5 max-w-[34ch] text-2xl">Launch your token on IGLOO and start building your own Igloo, while also contributing to the central IGLOO.</p>
        <IglooFigure art className="mt-4 w-full max-w-md" />
        <div className="mt-2">
          <FeeSplit />
        </div>
        <p className="mt-5 text-muted">
          Already launched on Pump.fun?{" "}
          <Link href="/register" className="font-semibold text-sky underline underline-offset-4">
            Register your coin
          </Link>{" "}
          to give it an igloo.
        </p>
      </div>
      <div className="rounded-[34px] border-[3px] border-[var(--color-ice-edge)] bg-surface p-6 md:p-9">
        <Launch stacked />
        <p className="mt-6 text-center text-muted">Coins are created on Pump.fun · IGLOO launchpad</p>
      </div>
    </div>
  );
}
