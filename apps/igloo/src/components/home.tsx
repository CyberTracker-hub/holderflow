"use client";

import { Button, EmptyState, ErrorState, Field, Figure, Input, SectionHeading, Skeleton } from "@holderflow/ui-igloo";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { PAYS_HOLDERS, api } from "@/lib/api";
import { fmtCount, fmtSol, fmtUsdMicros, timeAgo } from "@/lib/format";
import type { ActivityItem, CampaignSummary, Page, Stats } from "@/lib/types";
import { ActivityList, CampaignCard } from "./campaigns";

export function GlobalStats() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/v1/stats"), refetchInterval: 30_000 });
  if (error) return <ErrorState title="Network statistics are unavailable" detail={error.message} onRetry={() => void refetch()} />;
  const d = data?.definitions;
  const figures: Array<[string, string, string | undefined, string?]> = [
    ["Unique wallets reached", fmtCount(data?.uniqueWalletsReached), d?.walletsReached],
    ["Retained recipients", fmtCount(data?.retainedRecipients), d?.retainedRecipients, data ? `of ${fmtCount(data.observedRecipients)} observed` : undefined],
    ["Registered tokens", fmtCount(data?.registeredTokens), undefined],
    ["Active campaigns", fmtCount(data?.activeCampaigns), undefined],
    ["SOL received", fmtSol(data?.totalSolReceivedLamports, 3), d?.solReceived],
    ["SOL spent", fmtSol(data?.totalSolSpentLamports, 3), d?.solSpent],
    ["Distribution value", fmtUsdMicros(data?.distributionValueUsdMicros), d?.distributionValue, data && data.distributionValueUsdMicros === null ? "no price observations yet" : undefined],
    ["Completed rounds", fmtCount(data?.completedRounds), undefined],
  ];
  return (
    <div>
      {/* One ledger row, not a wall of cards: figures separated by hairlines. */}
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-4">
        {figures.map(([label, value, title, sub]) => (
          <div key={label} className="bg-ink px-5 py-4">
            <Figure label={label} value={value} sub={sub} loading={isLoading} title={title} />
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-muted">
        Computed from recorded on-chain data{data ? `, updated ${timeAgo(data.asOf)}` : ""}. Token amounts are never summed across different tokens.
      </p>
    </div>
  );
}

const STEPS: Array<[string, string]> = [
  ["Register", "Paste your token's mint address. The site checks the token on-chain and verifies, from Pump's own records, that your wallet is its creator."],
  ["Fund", "You get a dedicated campaign vault. One signature sends all of the coin's Pump.fun creator fees to it, permanently. You can also send SOL to it directly."],
  ["Purchase", "When enough SOL has accumulated, the vault buys your token on the open market, within the slippage and price-impact limits you set."],
  PAYS_HOLDERS
    ? ["Distribute", "The tokens go to the wallets that hold your token, in proportion to how much each one holds. Your own wallet is left out, and any holder can opt out."]
    : ["Distribute", "The tokens go to wallets that opted in, do not hold your token yet and have never received it from your campaign."],
  ["Verify", "Every deposit, purchase and transfer is a Solana transaction you can open in an explorer. The dashboard is built from those records."],
];

export function HowItWorks() {
  return (
    <ol className="relative grid gap-6 md:grid-cols-5 md:gap-0">
      {/* The connecting line is the flow itself: one path through five nodes. */}
      <span className="absolute top-[13px] right-[10%] left-[10%] hidden h-px bg-gradient-to-r from-flow via-sky to-flow md:block" aria-hidden />
      {STEPS.map(([title, text], i) => (
        <li key={title} className="relative md:px-4 md:text-center">
          <span className="tabular relative z-10 inline-grid size-7 place-items-center rounded-full border border-flow bg-ink text-sm text-flow">{i + 1}</span>
          <h3 className="mt-3 text-lg">{title}</h3>
          <p className="mt-1.5 text-sm text-muted">{text}</p>
        </li>
      ))}
    </ol>
  );
}

export function LiveActivity() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["activity", "home"], queryFn: () => api<{ items: ActivityItem[] }>("/v1/activity?limit=8"), refetchInterval: 20_000 });
  return <ActivityList items={data?.items} loading={isLoading} error={error} onRetry={() => void refetch()} />;
}

export function FeaturedCampaigns() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["tokens", "featured"], queryFn: () => api<Page<CampaignSummary>>("/v1/tokens?limit=6&sort=retention") });
  if (isLoading) return <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-56" />)}</div>;
  if (error) return <ErrorState detail={error.message} onRetry={() => void refetch()} />;
  if (!data?.items.length) {
    return (
      <EmptyState
        title="No campaigns registered yet"
        action={
          <Link href="/register" className="text-sm text-sky hover:underline">
            Register the first token
          </Link>
        }
      >
        Campaigns appear here once a creator has registered a token. Until then there is nothing to feature.
      </EmptyState>
    );
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {data.items.map((c) => (
        <CampaignCard key={c.campaignId} c={c} />
      ))}
    </div>
  );
}

export function WalletLookup() {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const address = value.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return setError("That is not a Solana wallet address. Addresses are 32–44 base58 characters.");
    router.push(`/wallet/${address}`);
  };
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
      <Field label="Solana wallet address" htmlFor="lookup" error={error} hint={PAYS_HOLDERS ? "Shows public blockchain data and whether the wallet opted out." : "Shows public blockchain data and enrollment status only."}>
        <Input id="lookup" value={value} onChange={(e) => (setValue(e.target.value), setError(null))} placeholder="Paste a wallet address" className="tabular" autoComplete="off" spellCheck={false} />
      </Field>
      <Button type="submit" variant="secondary" className="sm:mb-[22px]">
        Look up wallet
      </Button>
    </form>
  );
}

export { SectionHeading };
