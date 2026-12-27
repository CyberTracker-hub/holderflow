import { BURNS } from "@/lib/api";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { Analytics } from "./analytics";

export const metadata: Metadata = { title: "Analytics" };

export default function Page() {
  // Nothing is handed out in this model, so there are no recipients to show.
  if (BURNS) redirect("/explore");
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Analytics</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">What distribution cost, whom it reached and how many recipients kept their tokens.</p>
      <Analytics />
    </div>
  );
}
