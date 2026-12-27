import type { Metadata } from "next";
import { RegisterWizard } from "./wizard";

export const metadata: Metadata = { title: "Register a token" };

export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ mint?: string }> }) {
  const { mint } = await searchParams;
  return (
    <div className="container-page max-w-4xl py-10">
      <h1 className="text-3xl">Register an existing token</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">Give a token you created on Pump its dam, or finish a setup you started earlier. No new token is created. In this form a dam&apos;s account is called its vault. You decide the purchase limits, and you can pause buybacks at any time.</p>
      <RegisterWizard initialMint={typeof mint === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) ? mint : ""} />
    </div>
  );
}
