import type { Metadata } from "next";
import { Suspense } from "react";
import { XTokenShell } from "@/components/dam/x/x-shell";

export const metadata: Metadata = { title: "Token on X Layer" };

export default async function Page({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  return (
    <Suspense>
      <XTokenShell address={address} />
    </Suspense>
  );
}
