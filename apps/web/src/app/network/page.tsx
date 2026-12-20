import { BURNS } from "@/lib/api";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { NetworkView } from "./graph";

export const metadata: Metadata = { title: "Network" };

export default function Page() {
  // Nothing is handed out in this model, so there are no recipients to show.
  if (BURNS) redirect("/explore");
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Distribution network</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">Every confirmed distribution as a graph: registered tokens, the wallets they reached, and which of those still hold.</p>
      <NetworkView />
    </div>
  );
}
