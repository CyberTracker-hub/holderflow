import type { Metadata } from "next";
import { Launch } from "./launch";

export const metadata: Metadata = { title: "Launch a token" };

export default function Page() {
  return (
    <div className="container-page py-10">
      <h1 className="text-3xl">Launch a token</h1>
      <p className="mt-2 mb-8 max-w-[68ch] text-muted">Create a coin on Pump.fun from your own wallet. You sign the creation yourself; afterwards you can register a campaign for it.</p>
      <Launch />
    </div>
  );
}
