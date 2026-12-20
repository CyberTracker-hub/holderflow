import { redirect } from "next/navigation";
import { BURNS } from "@/lib/api";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Lookup } from "./lookup";

export const metadata: Metadata = { title: "Wallet lookup" };

export default async function WalletPage({ params }: { params: Promise<{ address: string }> }) {
  // Nothing is handed out in this model, so there is nothing to look up for a wallet.
  if (BURNS) redirect("/explore");
  const { address } = await params;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) notFound();
  return (
    <div className="container-page max-w-5xl py-10">
      <Lookup address={address} />
    </div>
  );
}
