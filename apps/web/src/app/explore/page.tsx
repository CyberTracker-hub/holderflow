import type { Metadata } from "next";
import { BURNS } from "@/lib/api";
import { Explore } from "./explore";

export const metadata: Metadata = { title: BURNS ? "The village" : "Explore campaigns" };

export default async function ExplorePage({ searchParams }: { searchParams: Promise<{ search?: string }> }) {
  const { search } = await searchParams;
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">{BURNS ? "The village" : "Explore campaigns"}</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">{BURNS ? "Every coin with a vault here, and what that vault has verifiably gathered, bought and burned." : "Every registered token and what its campaign has verifiably done so far."}</p>
      <Explore initialSearch={typeof search === "string" ? search.slice(0, 64) : ""} />
    </div>
  );
}
