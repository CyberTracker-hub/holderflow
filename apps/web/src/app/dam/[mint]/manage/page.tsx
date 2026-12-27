import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { VaultControls } from "@/components/dam/vault-controls";
import { MINT_RE } from "@/lib/dam";

export const metadata: Metadata = { title: "Creator controls" };

export default async function Page({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!MINT_RE.test(mint)) notFound();
  return (
    <div className="container-page max-w-4xl py-10">
      <nav aria-label="Breadcrumb" className="mb-3 text-sm font-semibold">
        <Link href={`/dam/${mint}`} className="underline underline-offset-4">
          Back to the dam
        </Link>
      </nav>
      <h1 className="text-4xl">Creator controls and on-chain check</h1>
      <p className="mt-2 mb-8 max-w-[64ch] text-muted">Pause or resume buybacks, see who receives the creator fees according to Pump's own account, and check it against the chain from your own browser.</p>
      <VaultControls mint={mint} />
    </div>
  );
}
