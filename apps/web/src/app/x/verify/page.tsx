import type { Metadata } from "next";
import { Suspense } from "react";
import { XVerify } from "@/components/dam/x/x-verify";

export const metadata: Metadata = { title: "Verify launch", description: "Check that a token's contracts still report the DAM split, and that the signed launch terms are intact." };

export default function Page() {
  return (
    <Suspense>
      <XVerify />
    </Suspense>
  );
}
