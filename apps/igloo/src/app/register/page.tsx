import type { Metadata } from "next";
import { BURNS } from "@/lib/api";
import { RegisterWizard } from "./wizard";

export const metadata: Metadata = { title: "Register a token" };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ mint?: string }> }) {
  const { mint } = await searchParams;
  return (
    <div className="container-page max-w-4xl py-10">
      <h1 className="text-3xl">Register an existing token</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">{BURNS ? "Give a coin you created its own vault. The vault buys the coin back and burns it. You decide the purchase limits, and you can pause purchases at any time." : "Set up a distribution campaign for a token you created. You stay in control: you decide the limits, and you can pause at any time."}</p>
      <RegisterWizard initialMint={typeof mint === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) ? mint : ""} />
    </div>
  );
}
