import type { Metadata } from "next";
import { Explore } from "./explore";

export const metadata: Metadata = { title: "Explore campaigns" };

export default async function ExplorePage({ searchParams }: { searchParams: Promise<{ search?: string }> }) {
  const { search } = await searchParams;
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Explore campaigns</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">Every registered token and what its campaign has verifiably done so far.</p>
      <Explore initialSearch={typeof search === "string" ? search.slice(0, 64) : ""} />
    </div>
  );
}
