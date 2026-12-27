import type { Metadata } from "next";
import { Suspense } from "react";
import { XSimulator } from "@/components/dam/x/x-simulator";

export const metadata: Metadata = { title: "Tax calculator", description: "From trading volume to the tax, Flap's fee, and the three parts of the DAM split." };

export default function Page() {
  return (
    <Suspense>
      <XSimulator />
    </Suspense>
  );
}
