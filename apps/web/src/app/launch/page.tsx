import type { Metadata } from "next";
import { Suspense } from "react";
import { LaunchPage } from "@/components/dam/launch";

export const metadata: Metadata = { title: "Launch a token", description: "Launch a token on Pump and give it a dam. Every step, receiver, cost and permanent choice is shown before you sign." };

export default function Page() {
  return (
    <Suspense>
      <LaunchPage />
    </Suspense>
  );
}
