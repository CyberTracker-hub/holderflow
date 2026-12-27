import type { Metadata } from "next";
import { Race } from "./race";

export const metadata: Metadata = { title: "The Race", description: "This week's ranking of dams by liquidity verifiably locked for good. Weeks run Monday to Monday, UTC." };

export default function Page() {
  return <Race />;
}
