import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Receipt } from "@/components/dam/receipt";
import { MINT_RE } from "@/lib/dam";
import { fetchReceipt } from "@/lib/server-dam";

const ID = /^[A-Za-z0-9_-]{1,200}$/;

export async function generateMetadata({ params }: { params: Promise<{ mint: string; id: string }> }): Promise<Metadata> {
  const { mint, id } = await params;
  const r = MINT_RE.test(mint) && ID.test(id) ? await fetchReceipt(mint, id) : null;
  if (!r) return { title: "Build receipt" };
  const name = r.symbol ? `$${r.symbol}` : (r.name ?? "a token");
  const description = `${r.title} on ${name}'s dam, ${r.at.slice(0, 10)}. ${r.status === "SIMULATED" ? "Simulation: test data, no transaction." : "Confirmed, with its transaction."}`;
  return { title: `${r.title}: ${name}`, description, openGraph: { title: `${r.title}: ${name} | DAM.FUN`, description } };
}

export default async function Page({ params }: { params: Promise<{ mint: string; id: string }> }) {
  const { mint, id } = await params;
  if (!MINT_RE.test(mint) || !ID.test(id)) notFound();
  return <Receipt mint={mint} id={id} />;
}
