import type { Metadata } from "next";
import Link from "next/link";
import { Hero } from "@/components/dam/hero";
import { RiverList } from "@/components/dam/river-list";
import { ThreeAnswers } from "@/components/dam/explain";

export const metadata: Metadata = { title: "Solana dams", description: "Every token gets a dam. A share of its creator fees funds buybacks, adds liquidity and fills a reserve. Each verified permanent LP lock adds a new section to the dam." };

/** The Solana side of DAM.FUN: the dams built from Pump creator fees. It was the site's home page before X Layer became the front. */
export default function SolanaHomePage() {
  return (
    <>
      <Hero />
      <div className="container-page">
        <div className="pt-8">
          <RiverList limit={8} />
        </div>
        <ThreeAnswers />
        <p className="pt-6">
          <Link href="/how-it-works" className="text-lg font-semibold text-river-deep underline decoration-2 underline-offset-[5px]">
            Follow 100 SOL of creator fees through a dam
          </Link>
        </p>
      </div>
    </>
  );
}
