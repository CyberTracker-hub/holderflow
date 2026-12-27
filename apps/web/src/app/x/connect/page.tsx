import type { Metadata } from "next";
import { Suspense } from "react";
import { XConnect } from "@/components/dam/x/x-connect";

export const metadata: Metadata = { title: "Connect an existing token", description: "See what DAM.FUN can do for a token that already exists on X Layer." };

export default function Page() {
  return (
    <Suspense>
      <XConnect />
    </Suspense>
  );
}
