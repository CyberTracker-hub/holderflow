import type { Metadata } from "next";
import { XTokenPage } from "@/components/dam/x-pages";

export const metadata: Metadata = { title: "Token on X Layer" };

export default async function Page({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  return <XTokenPage address={address} />;
}
