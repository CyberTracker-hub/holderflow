import type { Metadata } from "next";
import { Suspense } from "react";
import { Explorer } from "@/components/dam/v2/explorer";

export const metadata: Metadata = { title: "Explorer", description: "Every fee, split, buyback, burn, deposit and lock a dam has made, with its receipt. Search by mint, transaction, vault or cycle." };

export default function Page() {
  return (
    <Suspense>
      <Explorer />
    </Suspense>
  );
}
