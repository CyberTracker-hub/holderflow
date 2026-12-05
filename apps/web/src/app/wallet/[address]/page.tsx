import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Lookup } from "./lookup";

export const metadata: Metadata = { title: "Wallet lookup" };

export default async function WalletPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) notFound();
  return (
    <div className="container-page max-w-5xl py-10">
      <Lookup address={address} />
    </div>
  );
}
