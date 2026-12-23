import { brand } from "@holderflow/config/branding";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/igloo-home";
import { VillageNav } from "@/components/village-nav";
import { BURNS } from "@/lib/api";
import { fmtCount } from "@/lib/format";
import { fetchRace } from "@/lib/server-api";
import { CommunityPickPanel, KingOfTheIgloo, RaceTrack } from "./extras";
import { Race } from "./race";

/** Rendered when asked for, not when the site is built: the standing changes all week, and at build time there is no API to read it from. */
export const dynamic = "force-dynamic";

const nameOf = (e: { symbol: string | null; name: string | null }): string => (e.symbol ? `$${e.symbol}` : (e.name ?? "An igloo"));

/** The link preview's words, from the race as it stands when the page is rendered. */
export async function generateMetadata(): Promise<Metadata> {
  const race = BURNS ? await fetchRace() : null;
  const leader = race?.items[0];
  const description = leader
    ? `${nameOf(leader)} leads this week with ${fmtCount(leader.blocks)} ${leader.blocks === 1 ? "block" : "blocks"} built. The race counts what each igloo's own vault built since Monday. No prize.`
    : "Which igloo builds the most blocks this week. The race counts what each igloo's own vault built since Monday. No prize.";
  const title = "The Race";
  return { title, description, openGraph: { title: `${title} | ${brand.name}`, description, type: "website" }, twitter: { card: "summary_large_image", title: `${title} | ${brand.name}`, description } };
}

export default function RacePage() {
  if (!BURNS) notFound();
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="The Race" sub="Which igloo builds the most blocks this week." />
      <div className="pt-7">
        <VillageNav />
      </div>
      <div className="grid gap-10 pt-8">
        <RaceTrack />
        <Race />
        <KingOfTheIgloo />
        <CommunityPickPanel />
      </div>
    </div>
  );
}
