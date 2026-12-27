import type { Metadata } from "next";
import { Suspense } from "react";
import { XExplorer } from "@/components/dam/x/x-explorer";

export const metadata: Metadata = { title: "Explorer", description: "Every token launched on X Layer with the DAM split, with the transaction that created it." };

export default function Page() {
  return (
    <Suspense>
      <XExplorer />
    </Suspense>
  );
}
