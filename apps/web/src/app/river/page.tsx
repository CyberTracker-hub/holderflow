import type { Metadata } from "next";
import { Suspense } from "react";
import { River } from "./river";

export const metadata: Metadata = { title: "The River", description: "Every token's dam, on a map or in a list. Search by name, ticker or mint address." };

export default function Page() {
  return (
    <Suspense>
      <River />
    </Suspense>
  );
}
