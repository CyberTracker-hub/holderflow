import { BURNS } from "@/lib/api";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { Leaderboard } from "./leaderboard";

export const metadata: Metadata = { title: "Leaderboard" };

export default function Page() {
  // Nothing is handed out in this model, so there are no recipients to rank: igloos are ranked in the Village.
  if (BURNS) redirect("/explore?view=leaderboard");
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Leaderboard</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">Campaigns ranked by how many recipients still hold, not by how many wallets were touched.</p>
      <Leaderboard />
    </div>
  );
}
