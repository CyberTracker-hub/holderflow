import type { Metadata } from "next";
import { PageTitle } from "@/components/igloo-home";
import { VillageNav } from "@/components/village-nav";
import { VillageHeader } from "@/components/igloo";
import { BURNS } from "@/lib/api";
import { Explore } from "./explore";

export const metadata: Metadata = { title: BURNS ? "The Village" : "Explore campaigns" };

export default async function ExplorePage({ searchParams }: { searchParams: Promise<{ search?: string; view?: string }> }) {
  const { search, view } = await searchParams;
  const initial = typeof search === "string" ? search.slice(0, 64) : "";
  if (!BURNS) {
    return (
      <div className="container-page py-10">
        <PageTitle title="Explore campaigns" sub="Every registered token and what its campaign has verifiably done so far." />
        <div className="pt-8">
          <Explore initialSearch={initial} />
        </div>
      </div>
    );
  }
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="The Village" sub="A growing ecosystem of igloos, built by trading activity." />
      <div className="pt-7">
        <VillageNav />
      </div>
      <div className="pt-8">
        <VillageHeader />
      </div>
      <section className="pt-14">
        <h2 className="text-5xl">Active Builders</h2>
        <p className="mt-2 mb-6 text-xl text-muted">Launched tokens currently building their igloos.</p>
        <Explore initialSearch={initial} initialBoard={view === "leaderboard"} />
      </section>
    </div>
  );
}
