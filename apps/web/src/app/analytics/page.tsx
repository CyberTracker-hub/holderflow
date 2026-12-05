import type { Metadata } from "next";
import { Analytics } from "./analytics";

export const metadata: Metadata = { title: "Analytics" };

export default function Page() {
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Analytics</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">What distribution cost, whom it reached and how many recipients kept their tokens.</p>
      <Analytics />
    </div>
  );
}
