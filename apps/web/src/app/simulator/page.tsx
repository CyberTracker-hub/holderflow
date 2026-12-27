import type { Metadata } from "next";
import { Suspense } from "react";
import { MarketSimulator } from "@/components/dam/v2/simulator";

export const metadata: Metadata = { title: "Market Simulator", description: "From trading volume to creator fees to both levels of the split, in four market conditions." };

export default function Page() {
  return (
    <Suspense>
      <MarketSimulator />
    </Suspense>
  );
}
