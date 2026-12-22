import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CreatorCoinsView } from "@/components/igloo-extras";

export const metadata: Metadata = { title: "Creator" };

export default async function CreatorPage({ params }: { params: Promise<{ wallet: string }> }) {
  const { wallet } = await params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) notFound();
  return (
    <div className="container-page py-10">
      <CreatorCoinsView wallet={wallet} />
    </div>
  );
}
