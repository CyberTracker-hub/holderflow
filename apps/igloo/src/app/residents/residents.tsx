"use client";

import { COSMETIC_SLOTS, RESIDENT_COSMETICS, RESIDENT_RANKS, cosmeticUnlocked, rankIndex, type CosmeticSlot, type ResidentSelf, type ResidentView } from "@holderflow/types";
import { Button, EmptyState, ErrorState, Skeleton } from "@holderflow/ui-igloo";
import { buttonStyles, cn } from "@holderflow/ui-igloo/variants";
import { useWallet } from "@solana/wallet-adapter-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Penguin, RANK_LOOK, rankName } from "@/components/penguin";
import { Achievements, RankLadder, ResidentPass } from "@/components/resident-pass";
import { DownloadPfp, ShareResident } from "@/components/resident-tools";
import { WalletButton } from "@/components/wallet-button";
import { ApiError, api } from "@/lib/api";
import { fmtCount, fmtToken, timeAgo } from "@/lib/format";
import { useSession } from "@/lib/hooks";

interface Config {
  enabled: boolean;
  symbol: string | null;
  decimals: number | null;
  requiredBalance: string | null;
  checkSeconds: number;
  maxCreditSeconds: number;
}

interface Me {
  resident: ResidentSelf | null;
  balance: string;
  requiredBalance: string;
  qualifies: boolean;
}

interface List {
  total: number;
  holdingNow: number;
  items: ResidentView[];
}

const SLOT_NAME: Record<CosmeticSlot, string> = { scarf: "Scarf", hat: "Hat", item: "Carrying", scene: "Scene" };

function span(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3_600);
  const m = Math.floor((seconds % 3_600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${Math.max(1, m)}m`;
}

/** The Resident's own corner: the pass, the count towards the next rank, the wardrobe. */
function Mine({ me, config }: { me: ResidentSelf; config: Config }) {
  const client = useQueryClient();
  const decimals = config.decimals ?? 6;
  const symbol = config.symbol ? `$${config.symbol}` : "the main token";
  const store = (data: { resident: ResidentSelf }) => {
    client.setQueryData<Me>(["residents", "me"], (old) => (old ? { ...old, resident: data.resident, balance: data.resident.balance, qualifies: data.resident.qualifies } : old));
    void client.invalidateQueries({ queryKey: ["residents", "list"] });
  };
  const look = useMutation({ mutationFn: (body: { cosmetics?: Partial<Record<CosmeticSlot, string>>; showWallet?: boolean }) => api<{ resident: ResidentSelf }>("/v1/residents/me", { method: "PATCH", body }), onSuccess: store });
  const refresh = useMutation({ mutationFn: () => api<{ resident: ResidentSelf }>("/v1/residents/me/refresh", { method: "POST" }), onSuccess: store });

  const rank = RESIDENT_RANKS[rankIndex(me.rank)]!;
  const next = me.nextRank;
  const from = rank.minDays * 86_400;
  const to = next ? next.minDays * 86_400 : from;
  const progress = next ? Math.min(100, Math.max(2, Math.round(((me.qualifiedSeconds - from) / (to - from)) * 100))) : 100;

  return (
    <div className="grid gap-6">
      <ResidentPass r={me} animate />

      {!me.qualifies && (
        <p role="status" className="rounded-[22px] border-2 border-fracture/40 bg-fracture-dim px-5 py-4 text-lg">
          The count is paused. This wallet held {fmtToken(me.balance, decimals, 0)} {symbol} at the last check, and the line is {fmtToken(me.requiredBalance, decimals, 0)}. Your rank and everything you unlocked stay. The count starts again at the first check that finds enough.
        </p>
      )}

      <div className="rounded-[22px] border-2 border-line bg-surface px-5 py-5 sm:px-7">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <p className="text-xl">
            <span className="display">{next ? `Next: ${rankName(next.key)}` : "Top rank reached"}</span>
          </p>
          <p className="text-base text-muted">{next ? `${span(next.secondsLeft)} of holding to go` : `${me.days} days counted`}</p>
        </div>
        <div className="mt-3 h-4 rounded-full border-2 border-line bg-white" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label={next ? `Progress to ${rankName(next.key)}` : "Progress"}>
          <div className="h-full rounded-full bg-ice-edge" style={{ width: `${progress}%` }} />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-base text-muted">
          <span>
            Last checked {timeAgo(me.lastCheckedAt)}: {fmtToken(me.balance, decimals, 0)} {symbol}
          </span>
          <button type="button" onClick={() => refresh.mutate()} disabled={refresh.isPending} className="inline-flex items-center gap-1.5 font-semibold text-sky hover:underline disabled:opacity-50">
            <RefreshCw className={cn("size-4", refresh.isPending && "animate-spin")} aria-hidden /> Check now
          </button>
        </div>
      </div>

      <div className="rounded-[22px] border-2 border-line bg-surface px-5 py-5 sm:px-7">
        <h3 className="text-2xl">Wardrobe</h3>
        <p className="mt-1 text-base text-muted">Pieces unlock with rank and stay unlocked.</p>
        <div className="mt-4 grid gap-4">
          {COSMETIC_SLOTS.map((slot) => (
            <div key={slot} role="group" aria-label={SLOT_NAME[slot]} className="grid gap-2 sm:grid-cols-[7rem_1fr] sm:items-start">
              <p className="text-base font-semibold sm:pt-2">{SLOT_NAME[slot]}</p>
              <div className="flex flex-wrap gap-2">
                {RESIDENT_COSMETICS[slot].map((piece) => {
                  const open = cosmeticUnlocked(slot, piece.key, me.rank);
                  const on = me.cosmetics[slot] === piece.key;
                  return (
                    <button
                      key={piece.key}
                      type="button"
                      disabled={!open || look.isPending}
                      aria-pressed={on}
                      title={open ? undefined : `Unlocks at ${rankName(piece.rank)}`}
                      onClick={() => look.mutate({ cosmetics: { [slot]: piece.key } })}
                      className={cn("inline-flex items-center gap-1.5 rounded-full border-2 px-4 py-1.5 text-base font-semibold whitespace-nowrap", on ? "border-flow bg-flow text-white" : open ? "border-line bg-surface text-sky hover:border-flow" : "border-line-soft bg-ink text-muted")}
                    >
                      {!open && <Lock className="size-3.5" aria-hidden />}
                      {piece.name}
                      {!open && <span className="font-normal">· {rankName(piece.rank)}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        {look.error && (
          <p role="alert" className="mt-3 text-base text-bad">
            {look.error.message}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <DownloadPfp number={me.number} cosmetics={me.cosmetics} />
        <ShareResident number={me.number} rank={me.rank} days={me.days} />
        <Link href={`/wrapped?resident=${me.number}`} className={buttonStyles({ variant: "secondary" })}>
          My Wrapped
        </Link>
        <Link href={`/residents/${me.number}`} className={buttonStyles({ variant: "ghost" })}>
          Open my profile
        </Link>
      </div>
      <label className="flex items-start gap-3 text-base">
        <input type="checkbox" className="mt-1 size-5 accent-[var(--color-flow)]" checked={me.showWallet} disabled={look.isPending} onChange={(e) => look.mutate({ showWallet: e.target.checked })} />
        <span>
          Show my wallet address on my profile
          <span className="block text-muted">Off by default. The pass and the share card never show it, or what the wallet holds.</span>
        </span>
      </label>

      {me.achievements.length > 0 && (
        <div>
          <h3 className="mb-3 text-2xl">Achievements</h3>
          <Achievements r={me} />
        </div>
      )}
    </div>
  );
}

/** Before moving in: connect, sign in, and see what the wallet holds against the line. */
function Door({ config }: { config: Config }) {
  const { connected } = useWallet();
  const session = useSession();
  const client = useQueryClient();
  const [signError, setSignError] = useState<string | null>(null);
  const decimals = config.decimals ?? 6;
  const symbol = config.symbol ? `$${config.symbol}` : "the main token";
  const me = useQuery({ queryKey: ["residents", "me"], queryFn: () => api<Me>("/v1/residents/me"), enabled: Boolean(session.address), retry: false });
  const join = useMutation({
    mutationFn: () => api<{ resident: ResidentSelf }>("/v1/residents", { method: "POST" }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["residents"] });
    },
  });

  if (session.address && me.data?.resident) return <Mine me={me.data.resident} config={config} />;

  const line = config.requiredBalance ? fmtToken(config.requiredBalance, decimals, 0) : "—";
  return (
    <div className="grid items-center gap-8 rounded-[28px] border-2 border-line bg-surface p-6 sm:p-9 md:grid-cols-[15rem_1fr]">
      <Penguin number={1} cosmetics={RANK_LOOK.SNOWFLAKE} animate className="mx-auto w-60 max-w-full rounded-[22px]" label="A penguin waiting at the door." />
      <div>
        <h2 className="text-4xl">Move in</h2>
        <p className="mt-3 max-w-[58ch] text-lg text-muted">
          A wallet that holds at least <strong className="text-text">{line} {symbol}</strong> can become a Resident. You sign a message to show the wallet is yours. Nothing is sent, nothing is locked, and your tokens stay in your wallet.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          {!connected ? (
            <WalletButton />
          ) : !session.address ? (
            <Button
              size="lg"
              loading={session.loading}
              onClick={() => {
                setSignError(null);
                session.signIn().catch((e: Error) => setSignError(e.message || "The wallet declined to sign."));
              }}
            >
              Sign in with this wallet
            </Button>
          ) : me.isLoading ? (
            <Skeleton className="h-14 w-56 rounded-full" />
          ) : me.error ? (
            <p role="alert" className="text-lg text-bad">
              {me.error instanceof ApiError && me.error.status === 401 ? "The sign-in has expired. Sign in again from the wallet menu." : `Your balance could not be read: ${me.error.message}`}
            </p>
          ) : me.data?.qualifies ? (
            <Button size="lg" loading={join.isPending} onClick={() => join.mutate()}>
              Become a Resident
            </Button>
          ) : (
            <p className="text-lg">
              This wallet holds <strong>{fmtToken(me.data?.balance ?? "0", decimals, 0)} {symbol}</strong>. The line is {line}.
            </p>
          )}
        </div>
        {(signError ?? join.error?.message) && (
          <p role="alert" className="mt-3 text-base text-bad">
            {signError ?? join.error?.message}
          </p>
        )}
      </div>
    </div>
  );
}

function Wall() {
  const [sort, setSort] = useState<"longest" | "newest">("longest");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["residents", "list", sort], queryFn: () => api<List>(`/v1/residents?sort=${sort}&limit=60`), refetchInterval: 60_000 });
  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-5xl">The Residents</h2>
          <p className="mt-2 text-xl text-muted">{data ? `${fmtCount(data.total)} ${data.total === 1 ? "Resident" : "Residents"}, ${fmtCount(data.holdingNow)} above the line at the last check.` : "Everyone who has moved in."}</p>
        </div>
        <div className="flex gap-1.5 rounded-full border-2 border-line bg-surface p-1.5" role="group" aria-label="Order">
          {(["longest", "newest"] as const).map((key) => (
            <button key={key} type="button" aria-pressed={sort === key} onClick={() => setSort(key)} className={cn("rounded-full px-4 py-1.5 text-base font-semibold", sort === key ? "bg-flow text-white" : "text-sky hover:bg-sky-dim")}>
              {key === "longest" ? "Longest here" : "Newest"}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-6">
        {isLoading ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="aspect-[4/5] rounded-[22px]" />)}</div>
        ) : error || !data ? (
          <ErrorState detail={error?.message ?? "No answer."} onRetry={() => void refetch()} />
        ) : data.items.length === 0 ? (
          <EmptyState title="Nobody has moved in yet">The first wallet to become a Resident gets number 0001.</EmptyState>
        ) : (
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
            {data.items.map((r) => (
              <li key={r.number}>
                <Link href={`/residents/${r.number}`} className="block rounded-[22px] border-2 border-line bg-surface p-3 text-center hover:border-flow">
                  <Penguin number={r.number} cosmetics={r.cosmetics} className={cn("w-full rounded-[16px]", !r.qualifies && "opacity-60")} />
                  <span className="display mt-3 block text-xl">#{String(r.number).padStart(4, "0")}</span>
                  <span className="block text-base text-muted">
                    {rankName(r.rank)} · {r.days} {r.days === 1 ? "day" : "days"}
                    {!r.qualifies && " · paused"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function Residents() {
  const config = useQuery({ queryKey: ["residents", "config"], queryFn: () => api<Config>("/v1/residents/config"), staleTime: 60_000 });
  if (config.isLoading) return <Skeleton className="h-80 rounded-[28px]" />;
  if (config.error || !config.data) return <ErrorState detail={config.error?.message ?? "No answer."} onRetry={() => void config.refetch()} />;
  if (!config.data.enabled) return <EmptyState title="Residents are not open yet">The Village opens its doors to Residents soon.</EmptyState>;
  const c = config.data;
  const every = Math.round(c.checkSeconds / 60);
  return (
    <div className="grid gap-16">
      <Door config={c} />

      <section>
        <h2 className="text-5xl">How a penguin grows</h2>
        <p className="mt-2 mb-6 max-w-[64ch] text-xl text-muted">The longer a wallet stays above the line, the further its penguin goes. Six ranks, each with its own pieces to wear.</p>
        <RankLadder />
      </section>

      <Wall />

      <section className="rounded-[28px] bg-flow-dim px-6 py-8 sm:px-10">
        <h2 className="text-4xl">How the days are counted</h2>
        <ul className="mt-4 grid max-w-[72ch] list-disc gap-2 pl-6 text-lg">
          <li>The server reads each Resident&apos;s balance from Solana about every {every} minutes. When two checks in a row both find enough, the time between them is added.</li>
          <li>A check that finds too little pauses the count. Nothing already earned is taken away: the rank, the pieces and the achievements stay.</li>
          <li>The count cannot see what a wallet held between two checks, and a gap longer than {Math.round(c.maxCreditSeconds / 3_600)} hours between checks counts as {Math.round(c.maxCreditSeconds / 3_600)} hours.</li>
          <li>A Resident is a wallet, not a person. One person can have several.</li>
          <li>Everything here is cosmetic. There is no payout, no reward with a price, and no promise about the token.</li>
        </ul>
      </section>
    </div>
  );
}
