import type { Metadata } from "next";
import { Moved } from "@/components/moved";

export const metadata: Metadata = { title: "Register a coin" };

export default function Page() {
  return <Moved title="Register a coin" path="/register" />;
}
