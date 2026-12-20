import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/igloo-home";
import { CentralIgloo } from "@/components/igloo";
import { BURNS, CENTRAL_SHARE_BPS } from "@/lib/api";

export const metadata: Metadata = { title: "Central Igloo", description: "The main Igloo, built by the entire ecosystem." };

export default function CentralPage() {
  if (!BURNS || CENTRAL_SHARE_BPS <= 0) notFound();
  const central = CENTRAL_SHARE_BPS / 100;
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="Central Igloo" sub="The main Igloo, built by the entire ecosystem." />
      <p className="mt-5 text-center">
        <span className="inline-flex flex-wrap items-center justify-center gap-x-3 rounded-full bg-flow-dim px-7 py-2.5 text-lg">
          <span className="text-muted">Powered by all Igloos</span>
          <span aria-hidden>·</span>
          <span className="font-bold">
            {100 - central}/{central} creator fee model
          </span>
        </span>
      </p>
      <div className="pt-8">
        <CentralIgloo />
      </div>
    </div>
  );
}
