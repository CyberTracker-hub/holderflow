import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { TokenShell } from "@/components/dam/v2/token-shell";
import { MINT_RE } from "@/lib/dam";
import { fetchDam } from "@/lib/server-dam";

/** The link preview's words. Figures come from the API when the page is rendered; without an answer, none are shown. */
export async function generateMetadata({ params }: { params: Promise<{ mint: string }> }): Promise<Metadata> {
  const { mint } = await params;
  const dam = MINT_RE.test(mint) ? await fetchDam(mint) : null;
  if (!dam) return { title: "Token Dam" };
  const name = dam.symbol ? `$${dam.symbol}` : (dam.name ?? "Unnamed token");
  const built = dam.sections === 0 ? (dam.legacyBlocks > 0 ? `${dam.legacyBlocks} Igloo ${dam.legacyBlocks === 1 ? "block" : "blocks"} from before DAM` : "no sections yet") : `${dam.sections} permanent ${dam.sections === 1 ? "section" : "sections"}`;
  const description = `${name}'s dam: ${built}. ${dam.split.status === "LEGACY_SPLIT" && dam.split.figures ? `Legacy split ${dam.split.figures}` : dam.split.label}.${dam.simulated ? " Simulation: test data." : ""} Every event has a receipt.`;
  return { title: `${name}'s dam`, description, openGraph: { title: `${name}'s dam | DAM.FUN`, description, type: "website" }, twitter: { card: "summary_large_image", title: `${name}'s dam | DAM.FUN`, description } };
}

export default async function Page({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!MINT_RE.test(mint)) notFound();
  return (
    <Suspense>
      <TokenShell mint={mint} />
    </Suspense>
  );
}
