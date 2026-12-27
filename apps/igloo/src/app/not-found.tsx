import { buttonStyles } from "@holderflow/ui-igloo/variants";
import Link from "next/link";

export default function NotFound() {
  return (
    <div className="container-page py-24">
      <h1 className="text-3xl">This page does not exist</h1>
      <p className="mt-3 max-w-[60ch] text-muted">The address may be mistyped, or the token is not registered on this network. Token pages only exist for registered campaigns.</p>
      <div className="mt-6 flex gap-3">
        <Link href="/explore" className={buttonStyles({ variant: "secondary" })}>
          Explore campaigns
        </Link>
        <Link href="/register" className={buttonStyles({ variant: "ghost" })}>
          Register a token
        </Link>
      </div>
    </div>
  );
}
