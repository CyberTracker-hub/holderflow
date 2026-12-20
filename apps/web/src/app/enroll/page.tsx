import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { BURNS, PAYS_HOLDERS } from "@/lib/api";
import { Enroll } from "./enroll";

export const metadata: Metadata = { title: PAYS_HOLDERS ? "Receiving distributions" : "Enroll a wallet" };

export default function Page() {
  // Nothing is handed out in this model, so there are no recipients to show.
  if (BURNS) redirect("/docs/igloo");
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Receive distributions</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">{PAYS_HOLDERS ? "Wallets that hold a campaign's token are paid automatically. Here you can opt out, or come back, with one signature." : "Tokens are only sent to wallets that asked for them. Enroll or opt out here with one signature."}</p>
      <Enroll />
    </div>
  );
}
