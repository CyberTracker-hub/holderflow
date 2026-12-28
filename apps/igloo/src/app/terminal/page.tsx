import { brand } from "@holderflow/config/branding";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/igloo-home";
import { FeatureGate, VillageNav } from "@/components/village-nav";
import { BURNS } from "@/lib/api";
import { Terminal } from "./terminal";

const description = "What every vault in the Village did in the last hour, day, week or month: blocks, seals, fractures, SOL spent and tokens burned. From recorded transactions only.";

export const metadata: Metadata = { title: "Terminal", description, openGraph: { title: `Terminal | ${brand.name}`, description, type: "website" } };

export default function TerminalPage() {
  if (!BURNS) notFound();
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="Terminal" sub="What every vault did, window by window." />
      <div className="pt-7">
        <VillageNav />
      </div>
      <div className="pt-10">
        <FeatureGate feature="terminal">
          <Terminal />
        </FeatureGate>
      </div>
    </div>
  );
}
