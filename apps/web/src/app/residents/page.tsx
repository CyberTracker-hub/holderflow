import { brand } from "@holderflow/config/branding";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/igloo-home";
import { VillageNav } from "@/components/village-nav";
import { BURNS } from "@/lib/api";
import { Residents } from "./residents";

const description = "Hold the Village's main token, move in, and your penguin grows up with the Village. Six ranks, counted by the server from what the wallet holds. Cosmetic only.";

export const metadata: Metadata = {
  title: "Residents",
  description,
  openGraph: { title: `Residents | ${brand.name}`, description, type: "website" },
  twitter: { card: "summary_large_image", title: `Residents | ${brand.name}`, description },
};

export default function ResidentsPage() {
  if (!BURNS) notFound();
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="Residents" sub="Hold, move in, and your penguin grows up with the Village." />
      <div className="pt-7">
        <VillageNav />
      </div>
      <div className="pt-10">
        <Residents />
      </div>
    </div>
  );
}
