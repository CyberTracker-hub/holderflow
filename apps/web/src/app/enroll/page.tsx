import type { Metadata } from "next";
import { Enroll } from "./enroll";

export const metadata: Metadata = { title: "Enroll a wallet" };

export default function Page() {
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Receive distributions</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">Tokens are only sent to wallets that asked for them. Enroll or opt out here with one signature.</p>
      <Enroll />
    </div>
  );
}
