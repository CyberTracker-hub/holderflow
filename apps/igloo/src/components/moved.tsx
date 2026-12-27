import { buttonStyles } from "@holderflow/ui-igloo/variants";
import { PageTitle } from "@/components/igloo-home";
import { DAM_URL } from "@/lib/api";

/**
 * This site shows the igloos that were built here; it builds no new ones. Launching,
 * registering and managing a coin happen on DAM.FUN, on the same platform and with the same
 * vaults. Nothing on this site asks for a wallet.
 */
export function Moved({ title, path }: { title: string; path: string }) {
  return (
    <div className="container-page py-10">
      <PageTitle title={title} sub="New coins are no longer launched from this site. Every igloo that was built here stays as it is: its vault, its blocks and its receipts." />
      <div className="max-w-2xl space-y-4 pt-8 text-lg">
        <p>Launching a coin, registering one and managing a coin you created have moved to DAM.FUN. It runs on the same platform; a coin created here before is shown there with the split it locked.</p>
        {DAM_URL ? (
          <a href={`${DAM_URL}${path}`} className={buttonStyles({ size: "lg" })}>
            Continue on DAM.FUN
          </a>
        ) : (
          <p className="text-muted">The address of DAM.FUN has not been set for this site yet.</p>
        )}
      </div>
    </div>
  );
}

/** In the header, where the wallet button was. */
export function DamLink() {
  if (!DAM_URL) return null;
  return (
    <a href={DAM_URL} className={buttonStyles({ variant: "secondary", size: "sm" })}>
      DAM.FUN
    </a>
  );
}
