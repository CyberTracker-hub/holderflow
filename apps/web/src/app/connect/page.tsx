import type { Metadata } from "next";
import { Suspense } from "react";
import { ConnectToken } from "@/components/dam/v2/connect";

export const metadata: Metadata = { title: "Connect existing token", description: "See what DAM can do for a token that is already launched, before connecting a wallet." };

export default function Page() {
  return (
    <Suspense>
      <ConnectToken />
    </Suspense>
  );
}
