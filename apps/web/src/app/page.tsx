import Link from "next/link";
import { Hero } from "@/components/dam/hero";
import { RiverList } from "@/components/dam/river-list";
import { ThreeAnswers } from "@/components/dam/explain";

export default function HomePage() {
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
