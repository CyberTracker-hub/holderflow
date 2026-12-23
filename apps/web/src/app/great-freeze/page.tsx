import { brand } from "@holderflow/config/branding";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/igloo-home";
import { VillageNav } from "@/components/village-nav";
import { BURNS } from "@/lib/api";
import { GreatFreezePage } from "./freeze";

const description = "How much of the Village's main token is burned for good, read from Solana, against the milestones that open new parts of the Village. Cosmetic milestones only.";

export const metadata: Metadata = { title: "The Great Freeze", description, openGraph: { title: `The Great Freeze | ${brand.name}`, description, type: "website" } };

export default function Page() {
  if (!BURNS) notFound();
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="The Great Freeze" sub="The share of the supply that is gone for good, and what it opens." />
      <div className="pt-7">
        <VillageNav />
      </div>
      <div className="pt-10">
        <GreatFreezePage />
      </div>
    </div>
  );
}
