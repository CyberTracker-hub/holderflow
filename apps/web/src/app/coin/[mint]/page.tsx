import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Dashboard } from "./dashboard";

export const metadata: Metadata = { title: "Campaign" };

export default async function CoinPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) notFound();
  return (
    <div className="container-page py-10">
      <Dashboard mint={mint} />
    </div>
  );
}
