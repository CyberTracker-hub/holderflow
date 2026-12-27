"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import Link from "next/link";
import { RiverList } from "@/components/dam/river-list";
import { NotifyToggle } from "@/components/watch";
import { useDamStatus, useRiver } from "@/lib/dam";
import { MAX_FOLLOWED, useWatchlist } from "@/lib/watchlist";

export function MyDams() {
  const watch = useWatchlist();
  const river = useRiver("");
  const status = useDamStatus();
  // A followed token that is not on this river (another network, or the demo was reset) is said so, not silently dropped.
  const known = new Set(river.data?.items.map((d) => d.mint) ?? []);
  const missing = river.data ? watch.mints.filter((m) => !known.has(m)) : [];
  return (
    <div className="container-page pt-10">
      <h1 className="text-5xl md:text-6xl">My Dams</h1>
      <p className="mt-3 max-w-[60ch] text-lg">
        The dams you follow: {watch.mints.length} of {MAX_FOLLOWED}. Press a star anywhere to add or remove one. The list is kept in this browser only; it is not sent anywhere and not tied to a wallet.
      </p>
      <div className="pt-8">
        <RiverList heading={false} only={watch.mints} />
      </div>
      {missing.length > 0 && (
        <div className="mt-6 border-l-4 border-warn bg-paper-2 px-4 py-3">
          <p className="font-semibold">
            {missing.length} followed {missing.length === 1 ? "token is" : "tokens are"} not on this river.
          </p>
          <ul className="mt-2 grid gap-1">
            {missing.map((mint) => (
              <li key={mint} className="flex flex-wrap items-center justify-between gap-3">
                <span className="tabular text-sm break-all">{mint}</span>
                <button onClick={() => watch.toggle(mint)} className="h-9 rounded-md border-2 border-pine bg-surface px-3 text-sm font-semibold hover:bg-paper-2">
                  Stop following
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {watch.mints.length === 0 && (
        <p className="mt-6">
          <Link href="/river" className={buttonStyles({ variant: "secondary" })}>
            Find dams on the River
          </Link>
        </p>
      )}
      {status.data?.mode === "live" && watch.mints.length > 0 && (
        <div className="mt-10 max-w-2xl">
          <NotifyToggle />
        </div>
      )}
    </div>
  );
}
