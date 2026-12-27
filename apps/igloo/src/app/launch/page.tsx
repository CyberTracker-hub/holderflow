import type { Metadata } from "next";
import { Moved } from "@/components/moved";

export const metadata: Metadata = { title: "Build an Igloo" };

export default function Page() {
  return <Moved title="Build an Igloo" path="/launch" />;
}
