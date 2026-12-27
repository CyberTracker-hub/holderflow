import type { Metadata } from "next";
import { BigDam } from "./big-dam";

export const metadata: Metadata = { title: "The Big DAM", description: "The main dam: what it received from each token and what it did with it." };

export default function Page() {
  return <BigDam />;
}
