import type { Metadata } from "next";
import { XHome } from "@/components/dam/x-pages";

export const metadata: Metadata = { title: "X Layer", description: "Launch a token on X Layer through Flap with the DAM split: burned, permanent liquidity, and The Big DAM." };

export default function Page() {
  return <XHome />;
}
