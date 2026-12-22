"use client";

import { Address, Button, EmptyState, ErrorState, Figure, Notice, Panel, SectionHeading, Skeleton, StatusBadge, Table, Td, Th, shortAddress } from "@holderflow/ui";
import { buttonStyles } from "@holderflow/ui/variants";
import { useWallet } from "@solana/wallet-adapter-react";
import { VersionedTransaction } from "@solana/web3.js";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, ExternalLink } from "lucide-react";
import Link from "next/link";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { TokenMark } from "@/components/campaigns";
import { API_URL, ApiError, BURNS, CREATOR_REFUNDS, PAYS_HOLDERS, api, solscanAccount } from "@/lib/api";
import { IGLOO_STATE, fmtBps, fmtCount, fmtDate, fmtSol, fmtToken, fmtUsdMicros, timeAgo } from "@/lib/format";
import { useNow, useSession } from "@/lib/hooks";
import type { CampaignAnalytics, CampaignDetail, Page, Recipient, Round } from "@/lib/types";
import { ShareIgloo, VerifyBox } from "@/components/igloo-extras";
import { Blocks, IglooPanel } from "./igloo-view";

interface Series {
  latest: CampaignAnalytics | null;
  series: {
    recipientGrowth: Array<{ at: string | null; round: number; recipients: number; cumulative: number }>;
    retention: Array<{ at: string; retentionBps: string | null; observed: number; retained: number }>;
    expenditure: Array<{ at: string | null; round: number; purchaseLamports: string; feesLamports: string; rentLamports: string }>;
    inflow: Array<{ at: string; lamports: string; source: string }>;
    distribution: Array<{ at: string | null; round: number; tokens: string }>;
  };
  unavailable: string[];
  asOf: string;
}

const STALE_AFTER_MS = 30 * 60_000;
/** For pixel positions only. Exact values are always shown from the integer strings. */
const sol = (lamports: string) => Number(BigInt(lamports) / 1_000n) / 1_000_000;
const axis = { stroke: "#5a6672", fontSize: 11, tickLine: false, axisLine: { stroke: "#b5d9ee" } } as const;
const tooltip = { contentStyle: { background: "#ffffff", border: "1px solid #b5d9ee", borderRadius: 6, fontSize: 12 }, labelStyle: { color: "#5a6672" }, cursor: { fill: "#dcebf4" } } as const;

function ChartFrame({ title, source, empty, children }: { title: string; source: string; empty: boolean; children: React.ReactNode }) {
  return (
    <Panel className="p-4">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h3 className="text-base font-medium">{title}</h3>
        <span className="text-xs text-muted">{source}</span>
      </div>
      <div className="h-52">{empty ? <p className="grid h-full place-items-center text-sm text-muted">No data recorded yet.</p> : children}</div>
    </Panel>
  );
}

function Charts({ mint, burn = false }: { mint: string; burn?: boolean }) {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["token", mint, "series"], queryFn: () => api<Series>(`/v1/tokens/${mint}/analytics`) });
  if (isLoading) return <div className="grid gap-4 md:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-64" />)}</div>;
  if (error || !data) return <ErrorState detail={error?.message} onRetry={() => void refetch()} />;
  const s = data.series;
  const label = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");
  const source = `recorded data, ${timeAgo(data.asOf)}`;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {!burn && <ChartFrame title="Recipients reached, cumulative" source={source} empty={s.recipientGrowth.length === 0}>
        <ResponsiveContainer>
          <LineChart data={s.recipientGrowth.map((p) => ({ ...p, label: `#${p.round}` }))}>
            <CartesianGrid stroke="#dcebf4" vertical={false} />
            <XAxis dataKey="label" {...axis} />
            <YAxis allowDecimals={false} width={36} {...axis} />
            <Tooltip {...tooltip} />
            <Line type="stepAfter" dataKey="cumulative" name="Wallets reached" stroke="#3d93c6" strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>}
      {!burn && <ChartFrame title="Retention of observed recipients" source={source} empty={s.retention.filter((p) => p.retentionBps !== null).length === 0}>
        <ResponsiveContainer>
          <LineChart data={s.retention.filter((p) => p.retentionBps !== null).map((p) => ({ label: label(p.at), pct: Number(p.retentionBps) / 100, observed: p.observed }))}>
            <CartesianGrid stroke="#dcebf4" vertical={false} />
            <XAxis dataKey="label" {...axis} />
            <YAxis domain={[0, 100]} unit="%" width={40} {...axis} />
            <Tooltip {...tooltip} />
            <Line type="monotone" dataKey="pct" name="Retention %" stroke="#7fbfe3" strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>}
      <ChartFrame title={burn ? "Snow gathered (SOL received)" : "SOL received"} source={source} empty={s.inflow.length === 0}>
        <ResponsiveContainer>
          <BarChart data={s.inflow.map((p) => ({ label: label(p.at), sol: sol(p.lamports), exact: fmtSol(p.lamports, 9), source: p.source.toLowerCase().replace(/_/g, " ") }))}>
            <CartesianGrid stroke="#dcebf4" vertical={false} />
            <XAxis dataKey="label" {...axis} />
            <YAxis width={44} {...axis} />
            <Tooltip {...tooltip} formatter={(_v, _n, item) => [(item.payload as { exact: string }).exact, (item.payload as { source: string }).source]} />
            <Bar dataKey="sol" fill="#7fbfe3" radius={[2, 2, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </ChartFrame>
      <ChartFrame title={burn ? "SOL spent per block" : "SOL spent per round"} source={source} empty={s.expenditure.length === 0}>
        <ResponsiveContainer>
          <BarChart data={s.expenditure.map((p) => ({ label: `#${p.round}`, Purchase: sol(p.purchaseLamports), "Account rent": sol(p.rentLamports), "Network fees": sol(p.feesLamports) }))}>
            <CartesianGrid stroke="#dcebf4" vertical={false} />
            <XAxis dataKey="label" {...axis} />
            <YAxis width={44} {...axis} />
            <Tooltip {...tooltip} />
            <Bar dataKey="Purchase" stackId="a" fill="#3d93c6" isAnimationActive={false} />
            <Bar dataKey="Account rent" stackId="a" fill="#f5b942" isAnimationActive={false} />
            <Bar dataKey="Network fees" stackId="a" fill="#5a6672" radius={[2, 2, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </ChartFrame>
      <div className="md:col-span-2">
        <Notice tone="info" title="Token price and trading volume are not shown">
          This deployment does not index market data, so there is no price or volume chart and no USD value unless SOL price observations were recorded at the time of each round. Use the trading platform link above for live market data.
        </Notice>
      </div>
    </div>
  );
}

function Rounds({ mint, decimals }: { mint: string; decimals: number }) {
  const query = useInfiniteQuery({ queryKey: ["token", mint, "rounds"], initialPageParam: null as string | null, queryFn: ({ pageParam }) => api<Page<Round>>(`/v1/tokens/${mint}/rounds?limit=10${pageParam ? `&cursor=${pageParam}` : ""}`), getNextPageParam: (last) => last.nextCursor });
  const rounds = query.data?.pages.flatMap((p) => p.items) ?? [];
  if (query.isLoading) return <Skeleton className="h-40" />;
  if (query.error) return <ErrorState detail={query.error.message} onRetry={() => void query.refetch()} />;
  if (rounds.length === 0) return <EmptyState title="No distribution rounds yet">{PAYS_HOLDERS ? "A round runs once the vault holds at least the campaign's minimum and at least one wallet other than the creator holds the token." : "A round runs once the vault holds at least the campaign's minimum and an enrolled wallet is eligible."}</EmptyState>;
  return (
    <div className="grid gap-3">
      <Table>
        <thead>
          <tr>
            <Th>Round</Th>
            <Th>Date</Th>
            <Th className="text-right">SOL spent</Th>
            <Th className="text-right">Tokens purchased</Th>
            <Th className="text-right">Recipients</Th>
            <Th className="text-right">Fees + rent</Th>
            <Th>Status</Th>
            <Th>Transactions</Th>
          </tr>
        </thead>
        <tbody>
          {rounds.map((r) => (
            <tr key={r.id}>
              <Td className="tabular">#{r.number}</Td>
              <Td className="whitespace-nowrap text-muted">{fmtDate(r.completedAt ?? r.startedAt)}</Td>
              <Td className="tabular text-right">{fmtSol(r.solSpentLamports)}</Td>
              <Td className="tabular text-right">{fmtToken(r.tokensPurchased, decimals)}</Td>
              <Td className="tabular text-right">{r.recipients}</Td>
              <Td className="tabular text-right">{fmtSol((BigInt(r.feesLamports) + BigInt(r.rentLamports)).toString())}</Td>
              <Td>
                <StatusBadge status={r.status} />
                {r.note && <p className="mt-1 max-w-[28ch] text-xs text-muted">{r.note}</p>}
              </Td>
              <Td>
                <div className="flex flex-wrap gap-x-2 gap-y-1">
                  {r.purchase?.solscan && (
                    <a href={r.purchase.solscan} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-sky hover:underline">
                      purchase <ExternalLink className="size-3" />
                    </a>
                  )}
                  {r.distributionTransactions.map((t, i) => (
                    <a key={t.signature} href={t.solscan} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-sky hover:underline">
                      batch {i + 1} <ExternalLink className="size-3" />
                    </a>
                  ))}
                </div>
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {query.hasNextPage && (
        <Button variant="secondary" size="sm" className="justify-self-start" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          Load earlier rounds
        </Button>
      )}
    </div>
  );
}

function Recipients({ mint, decimals }: { mint: string; decimals: number }) {
  const query = useInfiniteQuery({ queryKey: ["token", mint, "recipients"], initialPageParam: null as string | null, queryFn: ({ pageParam }) => api<Page<Recipient>>(`/v1/tokens/${mint}/recipients?limit=20${pageParam ? `&cursor=${pageParam}` : ""}`), getNextPageParam: (last) => last.nextCursor });
  const rows = query.data?.pages.flatMap((p) => p.items) ?? [];
  if (query.isLoading) return <Skeleton className="h-40" />;
  if (query.error) return <ErrorState detail={query.error.message} onRetry={() => void query.refetch()} />;
  if (rows.length === 0) return <EmptyState title="No recipients yet">Wallets appear here after a distribution transfer to them has confirmed.</EmptyState>;
  return (
    <div className="grid gap-3">
      <Table>
        <thead>
          <tr>
            <Th>Wallet</Th>
            <Th className="text-right">Amount received</Th>
            <Th>Distributed</Th>
            <Th className="text-right">Last observed balance</Th>
            <Th>Retention</Th>
            <Th>Transaction</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.wallet}>
              <Td>
                <Link href={`/wallet/${r.wallet}`} className="tabular hover:text-sky">
                  {shortAddress(r.wallet, 6)}
                </Link>
              </Td>
              <Td className="tabular text-right">{fmtToken(r.amount, decimals)}</Td>
              <Td className="whitespace-nowrap text-muted">{fmtDate(r.distributedAt)}</Td>
              <Td className="tabular text-right" title={r.balanceObservedAt ? `Observed ${fmtDate(r.balanceObservedAt)}` : undefined}>
                {fmtToken(r.currentBalance, decimals)}
              </Td>
              <Td>
                <StatusBadge status={r.retention} />
              </Td>
              <Td>{r.signature && r.solscan ? <Address value={r.signature} href={r.solscan} chars={5} className="text-muted" /> : "—"}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {query.hasNextPage && (
        <Button variant="secondary" size="sm" className="justify-self-start" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          Load more recipients
        </Button>
      )}
    </div>
  );
}

function CreatorControls({ c }: { c: CampaignDetail }) {
  const { publicKey } = useWallet();
  const session = useSession();
  const client = useQueryClient();
  const isCreatorWallet = publicKey?.toBase58() === c.creatorWallet;
  const signedIn = session.address === c.creatorWallet;
  const action = useMutation({
    mutationFn: (name: "pause" | "resume" | "close" | "refund") => api(`/v1/campaigns/${c.campaignId}/${name}`, { method: "POST" }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["token", c.mint] }),
  });
  const closed = c.state === "CLOSED";
  if (!isCreatorWallet) return null;
  const paused = c.state === "PAUSED" || c.pauseRequested;
  return (
    <Panel className="p-5">
      <h2 className="text-lg">Creator controls</h2>
      {!signedIn ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted">Sign in with the creator wallet to manage this campaign.</p>
          <Button size="sm" onClick={() => void session.signIn()}>
            Sign in with wallet
          </Button>
        </div>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap gap-2.5">
            {closed ? (
              <Button size="sm" loading={action.isPending && action.variables === "refund"} onClick={() => action.mutate("refund")}>
                Return remaining funds now
              </Button>
            ) : paused ? (
              <Button size="sm" loading={action.isPending} onClick={() => action.mutate("resume")}>
                {BURNS ? "Resume building" : "Resume distributions"}
              </Button>
            ) : (
              <Button size="sm" variant="secondary" loading={action.isPending} onClick={() => action.mutate("pause")}>
                {BURNS ? "Pause future purchases" : "Pause future distributions"}
              </Button>
            )}
            <a className={buttonStyles({ variant: "secondary", size: "sm" })} href={`${API_URL}/v1/campaigns/${c.campaignId}/ledger?format=csv`}>
              Export vault ledger (CSV)
            </a>
            {CREATOR_REFUNDS && <Button size="sm" variant="danger" disabled={action.isPending || closed} onClick={() => window.confirm("Close this campaign? No further rounds will run, and the SOL and tokens left in the vault are sent to your creator wallet. This cannot be undone.") && action.mutate("close")}>
              Close campaign
            </Button>}
          </div>
          {action.isSuccess && action.variables === "refund" && <p className="mt-3 text-sm text-flow">Refund queued. It appears in the activity list once the transaction is confirmed.</p>}
          <p className="mt-3 text-xs text-muted">
            {closed
              ? "This campaign is closed. SOL and tokens left in the vault are returned to the creator wallet, and so is SOL that arrives later. Amounts under 0.002 SOL wait until you ask for them here."
              : CREATOR_REFUNDS
                ? "Pausing takes effect at the next round boundary: a round that has already bought tokens always finishes and reconciles. Closing stops the campaign for good and returns the SOL and tokens left in the vault to the creator wallet — the only address they can be sent to. Every change is written to the audit log."
                : BURNS
                  ? "Pausing takes effect before the next purchase: a block that has already been bought is always sealed or fractured and reconciled. Pausing does not stop fees from arriving; they wait in the vault. This campaign cannot be closed, and nothing in its vault can be paid back to you or anyone else: it is only ever used to buy this token and burn it. Every change is written to the audit log."
                  : "Pausing takes effect at the next round boundary: a round that has already bought tokens always finishes and reconciles. This campaign cannot be closed, and nothing in its vault can be paid back to you or anyone else: it is only ever used to buy this token and send it to recipients. Every change is written to the audit log."}
          </p>
          {action.error && <p className="mt-2 text-sm text-bad">{(action.error as ApiError).message}</p>}
        </>
      )}
    </Panel>
  );
}

function FeeRouting({ c }: { c: CampaignDetail }) {
  if (!c.vault) return null;
  const routing = c.feeRouting;
  const text: Record<string, [string, "good" | "warn" | "info"]> = {
    ACTIVE: [`The vault receives ${fmtBps(routing?.vaultShareBps ?? 0)} of this coin's creator fees on Pump.fun.`, "good"],
    NOT_CONFIGURED: ["Creator-fee sharing is not set up on Pump.fun for this coin. The vault only receives SOL sent to it directly.", "warn"],
    FEE_SHARING_WITHOUT_VAULT: ["Creator-fee sharing is on for this coin, but the vault is not one of the shareholders.", "warn"],
    NOT_PUMP: ["This token is not a Pump.fun coin; there are no creator fees to route.", "info"],
  };
  const [message, tone] = text[routing?.status ?? ""] ?? ["Fee routing could not be read from chain right now.", "info"];
  const plan = c.feePlan;
  const others = (routing?.shareholders ?? []).filter((s) => s.address !== c.vault?.address);
  return (
    <Panel className="grid gap-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg">Campaign vault</h2>
          <Address value={c.vault.address} href={c.vault.solscan} full className="mt-1.5 text-muted" />
        </div>
        <div className="text-right">
          <p className="tabular text-xl">{fmtSol(c.vault.confirmedBalanceLamports)}</p>
          <p className="text-xs text-muted">finalized balance, observed {timeAgo(c.vault.balanceObservedAt)}</p>
        </div>
      </div>
      <Notice tone={tone} title="Creator-fee routing">
        {message}
        {routing?.locked && " The sharing configuration is locked on Pump.fun and can no longer be changed."}
        {routing?.status === "ACTIVE" && others.length > 0 && (
          <ul className="mt-2 grid gap-1">
            {others.map((s) => (
              <li key={s.address} className="flex flex-wrap items-center gap-x-2">
                <span className="tabular">{fmtBps(s.shareBps)}</span> goes to
                <Address value={s.address} href={solscanAccount(s.address)} chars={6} />
                {plan?.centralVault === s.address && <span>(the central igloo)</span>}
              </li>
            ))}
          </ul>
        )}
      </Notice>
      {routing?.status === "NOT_CONFIGURED" && c.state !== "CLOSED" && <LockFees c={c} />}
      <Notice tone="warn" title="Custody">
        {c.vault.custodyExplanation}
      </Notice>
    </Panel>
  );
}

interface PreparedRouting {
  transaction: string;
  estimatedCostLamports: string | null;
  simulationError: string | null;
  balanceLamports: string | null;
}

/**
 * Lets the coin's creator lock its Pump.fun creator fees with one wallet signature: all of
 * them to the vault, or — where there is a central vault — split between the two. Permanent.
 */
function LockFees({ c }: { c: CampaignDetail }) {
  const wallet = useWallet();
  const session = useSession();
  const client = useQueryClient();
  const lock = useMutation({
    mutationFn: async () => {
      if (!wallet.signTransaction) throw new Error("This wallet cannot sign transactions.");
      const prepared = await api<PreparedRouting>(`/v1/campaigns/${c.campaignId}/fee-routing/prepare`, { method: "POST" });
      if (prepared.simulationError) throw new Error(`The transaction would fail on-chain (${prepared.simulationError}). Nothing was sent. Check that the wallet holds a little SOL for fees.`);
      const signed = await wallet.signTransaction(VersionedTransaction.deserialize(Buffer.from(prepared.transaction, "base64")));
      // The API relays the signed transaction; this page never talks to a Solana node itself.
      return api<{ signature: string }>(`/v1/campaigns/${c.campaignId}/fee-routing/send`, { method: "POST", body: { transaction: Buffer.from(signed.serialize()).toString("base64") } });
    },
    // The page reads the result from chain; it shows as active once the transaction has landed.
    onSuccess: () => void [5_000, 15_000, 40_000].forEach((ms) => setTimeout(() => void client.invalidateQueries({ queryKey: ["token", c.mint] }), ms)),
  });
  if (wallet.publicKey?.toBase58() !== c.creatorWallet) return null;
  const plan = c.feePlan;
  const split = plan !== undefined && plan.centralShareBps > 0;
  if (plan?.notReady) {
    return (
      <div className="rounded-md border border-line p-4">
        <p className="font-medium">Creator fees cannot be locked yet</p>
        <p className="mt-1 text-sm text-muted">{plan.notReady}</p>
      </div>
    );
  }
  const own = fmtBps(plan?.ownShareBps ?? 10_000);
  const central = fmtBps(plan?.centralShareBps ?? 0);
  const confirmText =
    (split
      ? `Lock this coin's Pump.fun creator fees: ${own} to this coin's vault and ${central} to the central vault?`
      : "Send 100% of this coin's Pump.fun creator fees to the campaign vault?") +
    "\n\nThis is permanent. Pump.fun locks the split after it is set: you will never be able to change it or receive these fees yourself again." +
    "\n\nIf the vault is empty, 0.01 SOL from your wallet is also sent to the vault so it can pay its first network fees." +
    (CREATOR_REFUNDS ? "" : " Nothing that enters the vault can be paid back to you.");
  return (
    <div className="rounded-md border border-line p-4">
      <p className="font-medium">{split ? `Lock creator fees: ${own} to this vault, ${central} to the central igloo` : "Send all creator fees to this vault"}</p>
      <p className="mt-1 text-sm text-muted">
        {split
          ? `One signature in your wallet sets two receivers for the coin's creator fees on Pump.fun: this vault gets ${own} and the central igloo gets ${central}.`
          : plan?.isMain
            ? "This is the main token: its vault is the central igloo. One signature in your wallet sets it as the only receiver of the coin's creator fees on Pump.fun."
            : "One signature in your wallet sets this vault as the only receiver of the coin's creator fees on Pump.fun."}{" "}
        It costs a small network fee. It cannot be undone: Pump.fun locks the split, and you can never take these fees yourself again.
      </p>
      <p className="mt-2 text-sm text-muted">If the vault is empty, the same signature also sends 0.01 SOL from your wallet to the vault. The vault pays the network fees for collecting its own creator fees, so it needs a little SOL to start. That SOL stays in the vault and cannot be taken out again.</p>
      {split && plan?.centralVault && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted">
          Central igloo: <Address value={plan.centralVault} href={solscanAccount(plan.centralVault)} chars={6} />
        </p>
      )}
      {session.address !== c.creatorWallet ? (
        <Button size="sm" className="mt-3" onClick={() => void session.signIn()}>
          Sign in with wallet
        </Button>
      ) : (
        <Button size="sm" className="mt-3" loading={lock.isPending} disabled={lock.isSuccess} onClick={() => window.confirm(confirmText) && lock.mutate()}>
          {split ? `Lock fees ${own} / ${central}` : "Lock 100% of creator fees to the vault"}
        </Button>
      )}
      {lock.isSuccess && (
        <p className="mt-3 text-sm text-flow" role="status">
          Sent. This box changes to “The vault receives {own}” once the network has confirmed it, usually within a minute.
        </p>
      )}
      {lock.error && <p className="mt-2 text-sm text-bad">{(lock.error as Error).message || "The wallet declined the request."}</p>}
    </div>
  );
}

export function Dashboard({ mint }: { mint: string }) {
  const now = useNow(30_000);
  const { data: c, isLoading, error, refetch } = useQuery({ queryKey: ["token", mint], queryFn: () => api<CampaignDetail>(`/v1/tokens/${mint}`), refetchInterval: 30_000 });

  if (isLoading) {
    return (
      <div className="grid gap-6">
        <Skeleton className="h-16 w-80" />
        <Skeleton className="h-32" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (error instanceof ApiError && error.status === 404) {
    return (
      <EmptyState
        title="No campaign is registered for this token"
        action={
          <Link href={`/register?mint=${mint}`} className={buttonStyles({ size: "sm", className: "mt-2" })}>
            Register this token
          </Link>
        }
      >
        <span className="tabular break-all">{mint}</span> has no campaign here on this network. If you are its creator you can register it.
      </EmptyState>
    );
  }
  if (error || !c) return <ErrorState detail={error?.message} onRetry={() => void refetch()} />;

  const a = c.analytics;
  const stale = a ? now - new Date(a.computedAt).getTime() > STALE_AFTER_MS : false;
  const d = c.definitions;
  const figures: Array<[string, string, string?, string?]> = [
    ["Wallets reached", fmtCount(a?.walletsReached ?? c.walletsReached), d.walletsReached],
    ["Retained recipients", a ? fmtCount(a.retainedRecipients) : "—", d.retainedRecipients, a ? `of ${fmtCount(a.observedRecipients)} observed` : undefined],
    ["Retention", fmtBps(a?.retentionBps), d.retentionRate],
    ["Distribution rounds", fmtCount(a?.rounds.completed ?? c.roundCount), undefined, a?.rounds.failed ? `${a.rounds.failed} failed` : undefined],
    ["SOL received", fmtSol(a?.solReceivedLamports.total ?? c.solReceivedLamports), d.solReceived, a ? `${fmtSol(a.solReceivedLamports.verifiedCreatorFee, 3)} verified creator fees` : undefined],
    ["SOL spent", fmtSol(a?.solSpentLamports.total ?? c.solSpentLamports), d.solSpent],
    ["Tokens distributed", a ? fmtToken(a.tokensDistributed, c.decimals) : "—"],
    ["Distribution value", fmtUsdMicros(a?.distributionValueUsdMicros), d.distributionValue, a && a.distributionValueUsdMicros === null ? "no price observations" : undefined],
    ["Cost per recipient", fmtSol(a?.costPerRecipientLamports, 6), d.costPerRecipient],
    ["Cost per retained recipient", fmtSol(a?.costPerRetainedRecipientLamports, 6), d.costPerRetainedRecipient],
    ["Available in vault", fmtSol(c.vault?.confirmedBalanceLamports)],
    ["Last distribution", timeAgo(a?.lastDistributionAt ?? c.lastRoundAt, now)],
  ];

  return (
    <div className="grid gap-10">
      <header className="flex flex-wrap items-start gap-4">
        <TokenMark symbol={c.symbol} logoUri={c.logoUri} size={56} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl">{c.name ?? "Unnamed token"}</h1>
            {c.symbol && <span className="tabular text-xl text-muted">${c.symbol}</span>}
            <StatusBadge status={c.state} label={BURNS ? IGLOO_STATE[c.state] : undefined} />
            {BURNS && c.isMain && <span className="rounded-full border border-sky px-2 py-0.5 text-xs text-sky">Central igloo</span>}
          </div>
          <Address value={c.mint} href={solscanAccount(c.mint)} full className="mt-2 text-muted" />
          <p className="mt-2 text-sm text-muted">
            Creator verified on-chain: {c.creatorEvidence.detail}{" "}
            <Link href={`/creator/${c.creatorWallet}`} className="tabular text-sky hover:underline" title="Every coin this wallet registered here">
              ({shortAddress(c.creatorWallet)})
            </Link>
          </p>
        </div>
        <a href={`https://pump.fun/coin/${c.mint}`} target="_blank" rel="noreferrer noopener" className={buttonStyles({ variant: "secondary", size: "sm" })}>
          Trade on Pump.fun <ExternalLink className="size-3.5" />
        </a>
      </header>

      {c.warnings.length > 0 && (
        <Notice tone="warn" title="Token warnings">
          <ul className="list-disc pl-4">{c.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </Notice>
      )}
      {c.lastDeferReason && c.state !== "CLOSED" && (
        <Notice tone="info" title={BURNS ? "Why no block is being built" : "Why no round is running"}>
          Last check {timeAgo(c.lastEvaluatedAt, now)}: {c.lastDeferReason.toLowerCase().replace(/_/g, " ")}. Funds stay in the vault and carry over.
        </Notice>
      )}

      {BURNS ? (
        <>
          <IglooPanel c={c} now={now} />
          <CreatorControls c={c} />
          <FeeRouting c={c} />
          <VerifyBox c={c} />
          <section>
            <SectionHeading title="Blocks" description="Every purchase the vault made, whether it sealed or fractured, and the burn that followed. Straight from the ledger." />
            <Blocks mint={mint} decimals={c.decimals} pair={c.pair ?? null} />
          </section>
          <ShareIgloo c={c} />
          <section>
            <SectionHeading title="Charts" />
            <Charts mint={mint} burn />
          </section>
        </>
      ) : (
        <>
      <section aria-label="Campaign statistics">
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-4">
          {figures.map(([label, value, title, sub]) => (
            <div key={label} className="bg-ink px-5 py-4">
              <Figure label={label} value={value} sub={sub} title={title} />
            </div>
          ))}
        </dl>
        <p className={`mt-2 flex items-center gap-1.5 text-xs ${stale ? "text-warn" : "text-muted"}`}>
          <Clock className="size-3.5" aria-hidden />
          {a ? `Analytics computed ${timeAgo(a.computedAt, now)}${stale ? " — stale; the indexer has not refreshed them recently" : ""}. Balances last observed ${timeAgo(a.lastBalanceObservationAt, now)}.` : "Analytics have not been computed for this campaign yet."}
        </p>
        {a && (
          <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {(["1h", "24h", "7d", "30d"] as const).map((w) => (
              <div key={w} className="rounded-md border border-line px-4 py-3">
                <dt className="text-xs text-muted">Retention after {w}</dt>
                <dd className="tabular mt-1 text-lg">{fmtBps(a.retention[w].rateBps)}</dd>
                <dd className="text-xs text-muted">
                  {a.retention[w].retained}/{a.retention[w].observed} observed, {a.retention[w].notYetDue} not yet due
                  {a.retention[w].unobserved ? `, ${a.retention[w].unobserved} missed` : ""}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <p className="mt-3 max-w-[80ch] text-xs text-muted">Retention counts recipients that still hold a positive balance at the observation time. It does not show purchasing intent, engagement or that the campaign caused anything.</p>
      </section>

      <CreatorControls c={c} />
      <FeeRouting c={c} />

      <section>
        <SectionHeading title="Charts" />
        <Charts mint={mint} />
      </section>
      <section>
        <SectionHeading title="Distribution rounds" description="Each round's purchase and transfer transactions, straight from the ledger." />
        <Rounds mint={mint} decimals={c.decimals} />
      </section>
      <section>
        <SectionHeading title="Recipient history" description={PAYS_HOLDERS ? "Each row is one confirmed transfer to a wallet that held the token when the round was planned. A wallet appears once for every round that paid it." : "Recipients are wallets that opted in and received a confirmed transfer. They are not organic purchasers."} />
        <Recipients mint={mint} decimals={c.decimals} />
      </section>
        </>
      )}
    </div>
  );
}
