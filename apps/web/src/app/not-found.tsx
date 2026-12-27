import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { Beaver } from "@/components/dam/art";

export default function NotFound() {
  return (
    <div className="container-page py-16">
      <div className="sheet mx-auto flex max-w-3xl flex-wrap items-center gap-8 p-8">
        <Beaver pose="survey" className="h-40 w-auto" />
        <div>
          <h1 className="text-4xl">This page is not on the map</h1>
          <p className="mt-2 max-w-[46ch]">The address does not lead anywhere on DAM.FUN. If you followed a link to a token, check that the mint address is complete.</p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link href="/river" className={buttonStyles()}>
              Go to the River
            </Link>
            <Link href="/" className={buttonStyles({ variant: "secondary" })}>
              Home
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
