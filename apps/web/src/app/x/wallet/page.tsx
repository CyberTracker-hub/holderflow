import type { Metadata } from "next";
import { Suspense } from "react";
import { XWallet } from "@/components/dam/x/x-wallet";

export const metadata: Metadata = { title: "My wallet", description: "OKB, tokens and rewards." };

export default function Page() {
  return (
    <Suspense>
      <XWallet />
    </Suspense>
  );
}
