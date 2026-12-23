import { brand } from "@holderflow/config/branding";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/igloo-home";
import { FeatureGate, VillageNav } from "@/components/village-nav";
import { BURNS } from "@/lib/api";
import { SnowballBattles } from "./battles";

const description = "A free snowball game for Residents. Three snowballs a day, thrown at igloos. No stake, no prize, and nothing about any igloo or token changes.";

export const metadata: Metadata = { title: "Snowball Battles", description, openGraph: { title: `Snowball Battles | ${brand.name}`, description, type: "website" } };

export default function BattlesPage() {
  if (!BURNS) notFound();
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="Snowball Battles" sub="Three free snowballs a day. Throw them at an igloo." />
      <div className="pt-7">
        <VillageNav />
      </div>
      <div className="pt-10">
        <FeatureGate feature="battles">
          <SnowballBattles />
        </FeatureGate>
      </div>
    </div>
  );
}
