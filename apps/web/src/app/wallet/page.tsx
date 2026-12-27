import type { Metadata } from "next";
import { Suspense } from "react";
import { MyWallet } from "@/components/dam/v2/my-wallet";

export const metadata: Metadata = { title: "My wallet", description: "What one wallet holds, launched and earned." };

export default function Page() {
  return (
    <Suspense>
      <MyWallet />
    </Suspense>
  );
}
