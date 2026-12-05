import type { Metadata } from "next";
import { Leaderboard } from "./leaderboard";

export const metadata: Metadata = { title: "Leaderboard" };

export default function Page() {
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Leaderboard</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">Campaigns ranked by how many recipients still hold, not by how many wallets were touched.</p>
      <Leaderboard />
    </div>
  );
}
