import type { Metadata } from "next";
import { MyDams } from "./my-dams";

export const metadata: Metadata = { title: "My Dams", description: "The dams you follow. The list is kept in this browser only." };

export default function Page() {
  return <MyDams />;
}
