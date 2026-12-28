import { brand } from "@holderflow/config/branding";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/igloo-home";
import { FeatureGate, VillageNav } from "@/components/village-nav";
import { BURNS } from "@/lib/api";
import { VillageMap } from "./village-map";

const description = "Every igloo in the Village on one map. An igloo grows with the blocks its own vault builds, and the sky follows the last 24 hours of seals and fractures.";

export const metadata: Metadata = { title: "Village Map", description, openGraph: { title: `Village Map | ${brand.name}`, description, type: "website" } };

export default function MapPage() {
  if (!BURNS) notFound();
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="The Living Village" sub="Every igloo on one map, drawn from what its vault has built." />
      <div className="pt-7">
        <VillageNav />
      </div>
      <div className="pt-10">
        <FeatureGate feature="map">
          <VillageMap />
        </FeatureGate>
      </div>
    </div>
  );
}
