import type { Metadata } from "next";
import { Suspense } from "react";
import { VerifyLaunch } from "@/components/dam/v2/verify";

export const metadata: Metadata = { title: "Verify launch", description: "Check the terms DAM signed for a launch, and whether the token's setup still matches them." };

export default function Page() {
  return (
    <Suspense>
      <VerifyLaunch />
    </Suspense>
  );
}
