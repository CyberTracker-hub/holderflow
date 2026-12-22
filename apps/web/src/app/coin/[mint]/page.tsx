import { brand } from "@holderflow/config/branding";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BURNS } from "@/lib/api";
import { fmtCount, fmtPpm } from "@/lib/format";
import { fetchCoin, frozenPpm } from "@/lib/server-api";
import { Dashboard } from "./dashboard";

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The link preview's words. Figures come from the API at the moment the page is rendered; without them, none are shown. */
export async function generateMetadata({ params }: { params: Promise<{ mint: string }> }): Promise<Metadata> {
  const { mint } = await params;
  const c = MINT.test(mint) ? await fetchCoin(mint) : null;
  if (!c) return { title: "Campaign" };
  const name = c.symbol ? `$${c.symbol}` : (c.name ?? "Unnamed token");
  const blocks = c.blocksBuilt ?? 0;
  const ppm = frozenPpm(c);
  const description = !BURNS
    ? `${name} on ${brand.name}.`
    : blocks === 0
      ? `${name} is laying the foundation of its igloo. Its vault buys the coin with creator fees and burns it.`
      : `${name} has built ${fmtCount(blocks)} ice ${blocks === 1 ? "block" : "blocks"}${ppm && ppm !== "0" ? ` and frozen ${fmtPpm(ppm)} of its supply` : ""}. Bought with creator fees, burned on-chain.`;
  const title = name;
  return { title, description, openGraph: { title: `${title} | ${brand.name}`, description, type: "website" }, twitter: { card: "summary_large_image", title: `${title} | ${brand.name}`, description } };
}

export default async function CoinPage({ params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!MINT.test(mint)) notFound();
  return (
    <div className="container-page py-10">
      <Dashboard mint={mint} />
    </div>
  );
}
