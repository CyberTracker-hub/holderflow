"use client";

import { EmptyState, Skeleton } from "@holderflow/ui";
import { useQueries } from "@tanstack/react-query";
import { Star } from "lucide-react";
import Link from "next/link";
import { IglooCard } from "@/components/igloo";
import { NotifyToggle, StarButton } from "@/components/watch";
import { ApiError, api } from "@/lib/api";
import type { CampaignDetail } from "@/lib/types";
import { MAX_FOLLOWED, useWatchlist } from "@/lib/watchlist";

export function MyVillage() {
  const watch = useWatchlist();
  const coins = useQueries({
    queries: watch.mints.map((mint) => ({ queryKey: ["token", mint], queryFn: () => api<CampaignDetail>(`/v1/tokens/${mint}`), refetchInterval: 60_000, retry: (count: number, error: Error) => !(error instanceof ApiError && error.status === 404) && count < 2 })),
  });

  if (watch.mints.length === 0) {
    return (
      <EmptyState
        title="You follow no igloos yet"
        action={
          <Link href="/explore" className="text-sm text-sky hover:underline">
            Open the Village
          </Link>
        }
      >
        Press the star <Star className="inline size-4 align-[-2px]" aria-label="star" /> on any igloo, in the Village or on its own page, and it shows up here. The list is kept in this browser: it is not sent to us and is not tied to a wallet.
      </EmptyState>
    );
  }

  return (
    <div className="grid gap-8">
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {watch.mints.map((mint, i) => {
          const query = coins[i];
          if (query?.data) return <IglooCard key={mint} c={query.data} />;
          if (!query || query.isLoading) return <Skeleton key={mint} className="h-64 rounded-[26px]" />;
          // The coin could not be loaded. It stays in the list so that it can be removed.
          return (
            <div key={mint} className="relative flex min-h-64 flex-col items-center justify-center rounded-[26px] border-2 border-dashed border-line bg-surface px-6 py-6 text-center">
              <p className="font-bold">{query.error instanceof ApiError && query.error.status === 404 ? "No igloo at this address" : "Could not load this igloo"}</p>
              <p className="tabular mt-2 text-xs break-all text-muted">{mint}</p>
              <StarButton mint={mint} name="this coin" className="absolute top-2.5 right-2.5" />
            </div>
          );
        })}
      </div>
      <p className="text-sm text-muted">
        {watch.mints.length} of {MAX_FOLLOWED} places used. Press a star again to remove an igloo. The list is kept in this browser only, so it does not follow you to another device.
      </p>
      <NotifyToggle />
    </div>
  );
}
