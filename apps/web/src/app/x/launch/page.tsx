import type { Metadata } from "next";
import { XLaunch } from "@/components/dam/x-launch";

export const metadata: Metadata = { title: "Launch on X Layer" };

export default function Page() {
  return <XLaunch />;
}
