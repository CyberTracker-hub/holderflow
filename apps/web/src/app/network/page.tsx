import type { Metadata } from "next";
import { NetworkView } from "./graph";

export const metadata: Metadata = { title: "Network" };

export default function Page() {
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Distribution network</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">Every confirmed distribution as a graph: registered tokens, the wallets they reached, and which of those still hold.</p>
      <NetworkView />
    </div>
  );
}
