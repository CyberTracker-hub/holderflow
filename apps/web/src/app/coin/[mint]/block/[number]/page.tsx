import { brand } from "@holderflow/config/branding";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BURNS } from "@/lib/api";
import { fmtCompactToken, fmtPpm } from "@/lib/format";
import { fetchBlock } from "@/lib/server-api";
import { Receipt } from "./receipt";

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
type Params = Promise<{ mint: string; number: string }>;

async function load(params: Params) {
  const { mint, number } = await params;
  if (!BURNS || !MINT.test(mint) || !/^[1-9]\d{0,8}$/.test(number)) return null;
  return fetchBlock(mint, Number(number));
}

/** The link preview's words, from the block as the ledger has it. */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const r = await load(params);
  if (!r) return { title: "Block" };
  const name = r.symbol ? `$${r.symbol}` : (r.name ?? "Unnamed token");
  const burned = r.block.burn && r.block.burn.burned !== "0" ? r.block.burn.burned : null;
  const title = `${name} block #${r.block.number}`;
  const description = burned
    ? `${name}'s vault bought the coin with creator fees and burned ${fmtCompactToken(burned, r.decimals)}${r.symbol ? ` ${r.symbol}` : ""}${r.burnedPpm && r.burnedPpm !== "0" ? `, ${fmtPpm(r.burnedPpm)} of its supply` : ""}. The transactions are on Solana.`
    : `${name}'s vault bought the coin with creator fees. Nothing of this block has been burned yet.`;
  return { title, description, openGraph: { title: `${title} | ${brand.name}`, description, type: "website" }, twitter: { card: "summary_large_image", title: `${title} | ${brand.name}`, description } };
}

export default async function BlockPage({ params }: { params: Params }) {
  const r = await load(params);
  if (!r) notFound();
  return (
    <div className="container-page py-10">
      <Receipt r={r} />
    </div>
  );
}
