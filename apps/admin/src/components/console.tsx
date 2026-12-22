"use client";

import { brand } from "@holderflow/config/branding";
import { Address, Button, EmptyState, ErrorState, Figure, Logo, Notice, Panel, Skeleton, StatusBadge, Table, Td, Th, cn, shortAddress } from "@holderflow/ui";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import bs58 from "bs58";
import { useState } from "react";
import { ApiError, NETWORK, api, solscanAccount } from "@/lib/api";
import { fmtDate, fmtSol, timeAgo } from "@/lib/format";

interface Session {
  admin: { address: string; role: "OWNER" | "OPERATOR" | "VIEWER" | null } | null;
}
interface Overview {
  campaigns: { byState: Record<string, number>; active: number; inFlight: number; failed: number };
  transactions: { failedLast24h: number; ambiguous: number };
  discrepancies: Array<{ id: string; targetId: string | null; createdAt: string; after: { problems?: string[] } | null }>;
  switches: Switches;
  execution: { blockedBy: string[]; network: string };
  health: { database: boolean; redis: boolean; rpc: boolean; heartbeats: Record<string, string | null> };
  queues: Record<string, { waiting: number; active: number; delayed: number; failed: number; completed: number }>;
  inactiveIntegrations: string[];
  recipientMode?: "enrolled" | "holders" | "burn";
  creatorRefunds?: boolean;
}
interface Switches {
  globalPause: boolean;
  swapsDisabled: boolean;
  registrationsDisabled: boolean;
  mainnetAuthorizedBy: string | null;
}
interface AdminCampaign {
  id: string;
  mint: string;
  state: string;
  pauseRequested: boolean;
  /** Taken out of the public site's lists by the owner. Its page and its vault are unaffected. */
  hidden: boolean;
  creatorWallet: string;
  lastDeferReason: string | null;
  updatedAt: string;
  token: { symbol: string | null; name: string | null };
  vault: { address: string; confirmedBalanceLamports: string } | null;
  settings: { minTransactionCount: number; minWalletAgeDays: number; activeWithinDays: number; maxRoundLamports: string; maxDailyLamports: string | null } | null;
  rounds: Array<{ number: number; status: string; error: string | null }>;
}
interface Accounting {
  vault: string;
  book: { sol: string; token: string };
  onChainLamports: string | null;
  shortfallLamports: string;
  byType: Array<{ type: string; asset: string; entries: number; total: string }>;
}
interface Jobs {
  queues: Overview["queues"];
  recent: Array<{ id: string; queue: string; name: string; status: string; attempts: number; error: string | null; campaignId: string | null; createdAt: string }>;
  deadLetter: Jobs["recent"];
}
interface Security {
  failedAuthenticationsLast24h: number;
  signerRejections: Array<{ id: string; targetId: string | null; createdAt: string; after: { error?: string } | null }>;
  walletsUnderReview: Array<{ address: string; underReview: boolean; denylisted: boolean; reviewNote: string | null }>;
  audit: Array<{ id: string; actorWallet: string | null; actorRole: string | null; action: string; targetType: string; targetId: string | null; createdAt: string; ip: string | null }>;
}

const TABS = ["Overview", "Campaigns", "Workers", "Security", "Emergency controls"] as const;
type Tab = (typeof TABS)[number];

const dot = (ok: boolean) => <span className={cn("mr-2 inline-block size-2 rounded-full", ok ? "bg-flow" : "bg-bad")} aria-hidden />;

function SignIn() {
  const { wallets, wallet, publicKey, select, connect, connected, signMessage, disconnect } = useWallet();
  const client = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!publicKey || !signMessage) throw new Error("Connect a wallet that can sign messages.");
      const address = publicKey.toBase58();
      const { message } = await api<{ message: string }>("/v1/auth/challenge", { method: "POST", body: { address, action: "ADMIN_SIGN_IN" } });
      const signature = bs58.encode(await signMessage(new TextEncoder().encode(message)));
      await api("/v1/auth/verify", { method: "POST", body: { address, message, signature } });
      await client.invalidateQueries({ queryKey: ["session"] });
    } catch (e) {
      setError(e instanceof ApiError && e.status === 403 ? "This wallet has no operator role. The attempt was logged." : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto grid min-h-dvh max-w-md content-center gap-5 px-5">
      <div className="flex items-center gap-2.5 font-semibold">
        <Logo /> {brand.name} operator console
      </div>
      <Panel className="grid gap-4 p-6">
        <p className="text-sm text-muted">Access is limited to wallets with an operator role. Sign-in attempts are logged.</p>
        {!connected ? (
          installed.length === 0 ? (
            <Notice tone="warn">No Solana wallet extension was found in this browser.</Notice>
          ) : (
            installed.map((w) => (
              <Button key={w.adapter.name} variant="secondary" onClick={() => (select(w.adapter.name), wallet?.adapter.name === w.adapter.name && void connect().catch(() => undefined))}>
                Connect {w.adapter.name}
              </Button>
            ))
          )
        ) : (
          <>
            <p className="tabular text-sm">{publicKey ? shortAddress(publicKey.toBase58(), 8) : ""}</p>
            <Button onClick={() => void signIn()} loading={busy}>
              Sign in as operator
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void disconnect()}>
              Use a different wallet
            </Button>
          </>
        )}
        {error && <p className="text-sm text-bad" role="alert">{error}</p>}
      </Panel>
    </div>
  );
}

function OverviewTab() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["overview"], queryFn: () => api<Overview>("/v1/admin/overview"), refetchInterval: 10_000 });
  if (isLoading) return <Skeleton className="h-80" />;
  if (error || !data) return <ErrorState detail={error?.message} onRetry={() => void refetch()} />;
  const pending = Object.values(data.queues).reduce((n, q) => n + q.waiting + q.active + q.delayed, 0);
  const beat = (name: string) => {
    const at = data.health.heartbeats[name];
    return at && Date.now() - new Date(at).getTime() < 120_000;
  };
  return (
    <div className="grid gap-6">
      {data.execution.blockedBy.length > 0 && (
        <Notice tone="warn" title="Execution is blocked">
          No campaign can spend right now: {data.execution.blockedBy.map((b) => b.toLowerCase().replace(/_/g, " ")).join(", ")}. Deposits are still recorded.
        </Notice>
      )}
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line md:grid-cols-4">
        {[
          ["Active campaigns", data.campaigns.active],
          ["Rounds in flight", data.campaigns.inFlight],
          ["Pending jobs", pending],
          ["Failed campaigns", data.campaigns.failed],
          ["Failed transactions, 24h", data.transactions.failedLast24h],
          ["Unresolved transactions", data.transactions.ambiguous],
          ["Reconciliation discrepancies", data.discrepancies.length],
          ["Network", data.execution.network],
          ["Vaults", data.recipientMode === "burn" ? "buy, lock and burn (seal / fracture)" : data.recipientMode === "holders" ? "pay all holders, by balance" : "pay enrolled wallets"],
          ["Vault funds", data.creatorRefunds ? "refundable to creator on close" : "stay in the coin"],
        ].map(([label, value]) => (
          <div key={label} className="bg-ink px-5 py-4">
            <Figure label={String(label)} value={value} />
          </div>
        ))}
      </dl>
      <div className="grid gap-4 md:grid-cols-2">
        <Panel className="p-5">
          <h2 className="mb-3 text-lg">Health</h2>
          <ul className="grid gap-2 text-sm">
            <li>{dot(data.health.database)}Database</li>
            <li>{dot(data.health.redis)}Redis</li>
            <li>{dot(data.health.rpc)}Solana RPC</li>
            <li>{dot(Boolean(beat("worker")))}Worker {data.health.heartbeats.worker ? `(heartbeat ${timeAgo(data.health.heartbeats.worker)})` : "(no heartbeat)"}</li>
            <li>{dot(Boolean(beat("indexer")))}Indexer {data.health.heartbeats.indexer ? `(heartbeat ${timeAgo(data.health.heartbeats.indexer)})` : "(no heartbeat)"}</li>
          </ul>
          {data.inactiveIntegrations.length > 0 && (
            <>
              <h3 className="mt-5 mb-2 text-sm font-medium">Inactive integrations</h3>
              <ul className="grid list-disc gap-1 pl-5 text-sm text-muted">{data.inactiveIntegrations.map((i) => <li key={i}>{i}</li>)}</ul>
            </>
          )}
        </Panel>
        <Panel className="p-5">
          <h2 className="mb-3 text-lg">Reconciliation discrepancies</h2>
          {data.discrepancies.length === 0 ? (
            <p className="text-sm text-muted">None recorded. Every completed round matched the chain.</p>
          ) : (
            <ul className="grid gap-3 text-sm">
              {data.discrepancies.map((d) => (
                <li key={d.id} className="rounded-md border border-bad/30 bg-bad/5 p-3">
                  <p className="tabular">Campaign {d.targetId}</p>
                  <p className="text-muted">{d.after?.problems?.join("; ")}</p>
                  <p className="text-xs text-muted">{fmtDate(d.createdAt)}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

function CampaignsTab({ canAct, isOwner }: { canAct: boolean; isOwner: boolean }) {
  const client = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["admin-campaigns"], queryFn: () => api<{ items: AdminCampaign[] }>("/v1/admin/campaigns"), refetchInterval: 15_000 });
  const accounting = useQuery({ queryKey: ["accounting", open], queryFn: () => api<Accounting>(`/v1/admin/campaigns/${open}/accounting`), enabled: Boolean(open) });
  const pause = useMutation({ mutationFn: (id: string) => api(`/v1/admin/campaigns/${id}/pause`, { method: "POST" }), onSuccess: () => client.invalidateQueries({ queryKey: ["admin-campaigns"] }) });
  // Shares the overview query: closing only exists where vault funds are refundable.
  const overview = useQuery({ queryKey: ["overview"], queryFn: () => api<Overview>("/v1/admin/overview"), refetchInterval: 10_000 });
  const listing = useMutation({ mutationFn: (input: { id: string; hidden: boolean }) => api(`/v1/admin/campaigns/${input.id}/listing`, { method: "POST", body: { hidden: input.hidden } }), onSuccess: () => client.invalidateQueries({ queryKey: ["admin-campaigns"] }) });
  const closeCampaign = useMutation({ mutationFn: (id: string) => api(`/v1/admin/campaigns/${id}/close`, { method: "POST" }), onSuccess: () => client.invalidateQueries({ queryKey: ["admin-campaigns"] }) });
  if (isLoading) return <Skeleton className="h-80" />;
  if (error || !data) return <ErrorState detail={error?.message} onRetry={() => void refetch()} />;
  if (data.items.length === 0) return <EmptyState title="No campaigns registered">Campaigns appear here as creators register tokens.</EmptyState>;
  return (
    <div className="grid gap-5">
      <Table>
        <thead>
          <tr>
            <Th>Token</Th>
            <Th>State</Th>
            <Th>Creator</Th>
            <Th className="text-right">Vault balance</Th>
            <Th>Eligibility rules</Th>
            <Th>Last round</Th>
            <Th>Actions</Th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((c) => (
            <tr key={c.id}>
              <Td>
                <span className="font-medium">{c.token.symbol ? `$${c.token.symbol}` : shortAddress(c.mint)}</span>
                <span className="tabular block text-xs text-muted">{c.id}</span>
                {c.hidden && <span className="mt-1 block text-xs text-warn">hidden from the site's lists</span>}
              </Td>
              <Td>
                <StatusBadge status={c.state} />
                {c.pauseRequested && c.state !== "PAUSED" && <span className="mt-1 block text-xs text-warn">pause requested</span>}
                {c.lastDeferReason && <span className="mt-1 block text-xs text-muted">{c.lastDeferReason.toLowerCase().replace(/_/g, " ")}</span>}
              </Td>
              <Td>
                <Address value={c.creatorWallet} href={solscanAccount(c.creatorWallet)} />
              </Td>
              <Td className="tabular text-right">{fmtSol(c.vault?.confirmedBalanceLamports)}</Td>
              <Td className="text-xs text-muted">{c.settings ? `≥${c.settings.minTransactionCount} tx, ≥${c.settings.minWalletAgeDays}d old, active ${c.settings.activeWithinDays || "any"}d` : "—"}</Td>
              <Td>
                {c.rounds[0] ? (
                  <>
                    <span className="tabular">#{c.rounds[0].number}</span> <StatusBadge status={c.rounds[0].status} />
                    {c.rounds[0].error && <span className="mt-1 block max-w-[30ch] text-xs text-muted">{c.rounds[0].error}</span>}
                  </>
                ) : (
                  "—"
                )}
              </Td>
              <Td>
                <div className="flex gap-2">
                  <Button size="sm" variant="secondary" onClick={() => setOpen(open === c.id ? null : c.id)}>
                    Accounting
                  </Button>
                  <Button size="sm" variant="danger" disabled={!canAct || c.state === "PAUSED" || c.state === "CLOSED" || pause.isPending} onClick={() => window.confirm(`Pause campaign ${c.id}? Only its creator can resume it.`) && pause.mutate(c.id)}>
                    Pause
                  </Button>
                  {isOwner && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={listing.isPending}
                      onClick={() =>
                        window.confirm(
                          c.hidden
                            ? `Show ${c.token.symbol ? `$${c.token.symbol}` : c.mint} in the Village, the feeds and the leaderboards again?`
                            : `Hide ${c.token.symbol ? `$${c.token.symbol}` : c.mint} from the Village, the feeds and the leaderboards? Its own page still opens with its link, its vault keeps running and the site's totals still count it.`,
                        ) && listing.mutate({ id: c.id, hidden: !c.hidden })
                      }
                    >
                      {c.hidden ? "Show on site" : "Hide from site"}
                    </Button>
                  )}
                  {isOwner && overview.data?.creatorRefunds && (
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={c.state === "CLOSED" || closeCampaign.isPending}
                      onClick={() => window.confirm(`Close campaign ${c.id} for good? Its remaining SOL and tokens are returned to the creator's wallet. This cannot be undone.`) && closeCampaign.mutate(c.id)}
                    >
                      Close and refund creator
                    </Button>
                  )}
                </div>
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {open && (
        <Panel className="p-5">
          <h2 className="text-lg">Accounting for {open}</h2>
          {accounting.isLoading ? (
            <Skeleton className="mt-3 h-32" />
          ) : accounting.error || !accounting.data ? (
            <ErrorState detail={accounting.error?.message} />
          ) : (
            <>
              <dl className="mt-4 grid gap-4 sm:grid-cols-4">
                <Figure label="Ledger SOL balance" value={fmtSol(accounting.data.book.sol, 9)} />
                <Figure label="On-chain SOL balance" value={fmtSol(accounting.data.onChainLamports, 9)} />
                <Figure label="Shortfall" value={fmtSol(accounting.data.shortfallLamports, 9)} sub={accounting.data.shortfallLamports === "0" ? "books are covered" : "chain holds less than the books"} />
                <Figure label="Ledger token balance" value={accounting.data.book.token} sub="base units" />
              </dl>
              <Table className="mt-4">
                <thead>
                  <tr>
                    <Th>Entry type</Th>
                    <Th>Asset</Th>
                    <Th className="text-right">Entries</Th>
                    <Th className="text-right">Total (base units, signed)</Th>
                  </tr>
                </thead>
                <tbody>
                  {accounting.data.byType.map((row) => (
                    <tr key={`${row.type}-${row.asset}`}>
                      <Td>{row.type.toLowerCase().replace(/_/g, " ")}</Td>
                      <Td>{row.asset}</Td>
                      <Td className="tabular text-right">{row.entries}</Td>
                      <Td className="tabular text-right">{row.total}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </>
          )}
        </Panel>
      )}
      <p className="text-xs text-muted">This console can inspect and pause, the owner can hide a coin from the public site's lists, and the owner can close a campaign, which returns its vault to the campaign's own creator. It has no function that sends funds anywhere else, changes a vault or edits the ledger.</p>
    </div>
  );
}

function WorkersTab() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["jobs"], queryFn: () => api<Jobs>("/v1/admin/jobs"), refetchInterval: 10_000 });
  if (isLoading) return <Skeleton className="h-80" />;
  if (error || !data) return <ErrorState detail={error?.message} onRetry={() => void refetch()} />;
  const rows = (items: Jobs["recent"]) => (
    <Table>
      <thead>
        <tr>
          <Th>Queue</Th>
          <Th>Status</Th>
          <Th className="text-right">Attempts</Th>
          <Th>Campaign</Th>
          <Th>Created</Th>
          <Th>Error</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((j) => (
          <tr key={j.id}>
            <Td className="tabular">{j.queue}</Td>
            <Td>
              <StatusBadge status={j.status === "DEAD" ? "FAILED" : j.status} />
            </Td>
            <Td className="tabular text-right">{j.attempts}</Td>
            <Td className="tabular text-xs">{j.campaignId ?? "—"}</Td>
            <Td className="text-muted">{timeAgo(j.createdAt)}</Td>
            <Td className="max-w-[40ch] text-xs text-muted">{j.error ?? ""}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
  return (
    <div className="grid gap-8">
      <div className="grid gap-4 md:grid-cols-2">
        {Object.entries(data.queues).length === 0 ? (
          <Notice tone="warn">Queue statistics are unavailable. Check the Redis connection.</Notice>
        ) : (
          Object.entries(data.queues).map(([name, q]) => (
            <Panel key={name} className="p-5">
              <h2 className="tabular mb-3 text-base">{name}</h2>
              <dl className="grid grid-cols-5 gap-3">
                {(["waiting", "active", "delayed", "completed", "failed"] as const).map((k) => (
                  <Figure key={k} label={k} value={q[k]} />
                ))}
              </dl>
            </Panel>
          ))
        )}
      </div>
      <section>
        <h2 className="mb-3 text-lg">Dead-letter queue</h2>
        {data.deadLetter.length === 0 ? <p className="text-sm text-muted">Empty. No job has exhausted its retries.</p> : rows(data.deadLetter)}
      </section>
      <section>
        <h2 className="mb-3 text-lg">Recent jobs</h2>
        {data.recent.length === 0 ? <p className="text-sm text-muted">No jobs recorded yet.</p> : rows(data.recent)}
      </section>
    </div>
  );
}

function SecurityTab() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["security"], queryFn: () => api<Security>("/v1/admin/security"), refetchInterval: 20_000 });
  if (isLoading) return <Skeleton className="h-80" />;
  if (error || !data) return <ErrorState detail={error?.message} onRetry={() => void refetch()} />;
  return (
    <div className="grid gap-8">
      <dl className="grid grid-cols-2 gap-4 md:grid-cols-3">
        <Figure label="Failed sign-ins, 24h" value={data.failedAuthenticationsLast24h} />
        <Figure label="Signer rejections" value={data.signerRejections.length} sub="a rejected signature stops its campaign" />
        <Figure label="Wallets flagged" value={data.walletsUnderReview.length} />
      </dl>
      {data.signerRejections.length > 0 && (
        <Notice tone="bad" title="The signing service refused to sign">
          <ul className="list-disc pl-4">
            {data.signerRejections.map((r) => (
              <li key={r.id}>
                Round {r.targetId}: {r.after?.error} ({fmtDate(r.createdAt)})
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <section>
        <h2 className="mb-3 text-lg">Audit log</h2>
        {data.audit.length === 0 ? (
          <p className="text-sm text-muted">No entries yet.</p>
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Action</Th>
                <Th>Actor</Th>
                <Th>Target</Th>
                <Th>IP</Th>
              </tr>
            </thead>
            <tbody>
              {data.audit.map((a) => (
                <tr key={a.id}>
                  <Td className="whitespace-nowrap text-muted">{fmtDate(a.createdAt)}</Td>
                  <Td className="tabular text-xs">{a.action}</Td>
                  <Td className="tabular text-xs">{a.actorWallet ? `${shortAddress(a.actorWallet)} ${a.actorRole ? `(${a.actorRole.toLowerCase()})` : ""}` : "system"}</Td>
                  <Td className="tabular text-xs">{a.targetType} {a.targetId ? shortAddress(a.targetId, 6) : ""}</Td>
                  <Td className="tabular text-xs text-muted">{a.ip ?? ""}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </section>
    </div>
  );
}

function EmergencyTab({ role }: { role: string }) {
  const client = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["switches"], queryFn: () => api<Switches>("/v1/admin/switches"), refetchInterval: 10_000 });
  const set = useMutation({
    mutationFn: (body: { key: string; value: boolean; reason: string }) => api<Switches>("/v1/admin/switches", { method: "POST", body }),
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ["switches"] }), client.invalidateQueries({ queryKey: ["overview"] })]),
  });
  if (isLoading) return <Skeleton className="h-64" />;
  if (error || !data) return <ErrorState detail={error?.message} onRetry={() => void refetch()} />;
  const canOperate = role === "OWNER" || role === "OPERATOR";
  const toggle = (key: string, current: boolean, label: string) => {
    const reason = window.prompt(`${current ? "Turn off" : "Turn on"}: ${label}\n\nReason (recorded in the audit log):`);
    if (reason && reason.trim().length >= 3) set.mutate({ key, value: !current, reason: reason.trim() });
  };
  const controls: Array<[string, boolean, string, string]> = [
    ["globalPause", data.globalPause, "Global execution pause", "No campaign buys or distributes. Rounds already broadcast are still reconciled. Deposits keep being recorded."],
    ["swapsDisabled", data.swapsDisabled, "Disable purchases", "No new purchase is started on any venue."],
    ["registrationsDisabled", data.registrationsDisabled, "Disable new registrations", "Existing campaigns continue; no new campaign can be created."],
  ];
  return (
    <div className="grid gap-5">
      <Notice tone="info" title="What these controls can and cannot do">
        They stop activity. None of them can move, redirect or withdraw campaign funds, and neither can anything else in this console. To stop signing at the source, halt the signing service itself (see the runbook).
      </Notice>
      {controls.map(([key, on, label, description]) => (
        <Panel key={key} className="flex flex-wrap items-center justify-between gap-4 p-5">
          <div>
            <h2 className="text-base font-medium">{label}</h2>
            <p className="mt-1 max-w-[62ch] text-sm text-muted">{description}</p>
          </div>
          <div className="flex items-center gap-3">
            <StatusBadge status={on ? "PAUSED" : "ACTIVE"} />
            <Button variant={on ? "secondary" : "danger"} size="sm" disabled={!canOperate || set.isPending} onClick={() => toggle(key, on, label)}>
              {on ? "Turn off" : "Turn on"}
            </Button>
          </div>
        </Panel>
      ))}
      <Panel className="flex flex-wrap items-center justify-between gap-4 p-5">
        <div>
          <h2 className="text-base font-medium">Mainnet execution authorization</h2>
          <p className="mt-1 max-w-[62ch] text-sm text-muted">
            Real SOL can only be spent on mainnet when the environment enables it and an owner has authorized it here. Currently: {data.mainnetAuthorizedBy ? `authorized by ${shortAddress(data.mainnetAuthorizedBy, 6)}` : "not authorized"}. This deployment runs on {NETWORK}.
          </p>
        </div>
        <Button variant="secondary" size="sm" disabled={role !== "OWNER" || set.isPending} onClick={() => toggle("mainnetAuthorized", Boolean(data.mainnetAuthorizedBy), "Mainnet execution authorization")}>
          {data.mainnetAuthorizedBy ? "Revoke authorization" : "Authorize (owner only)"}
        </Button>
      </Panel>
      {set.error && <p className="text-sm text-bad" role="alert">{(set.error as ApiError).message}</p>}
    </div>
  );
}

export function Console() {
  const client = useQueryClient();
  const [tab, setTab] = useState<Tab>("Overview");
  const session = useQuery({ queryKey: ["session"], queryFn: () => api<Session>("/v1/auth/session") });

  if (session.isLoading) return <div className="p-10"><Skeleton className="h-40" /></div>;
  if (session.error) return <div className="p-10"><ErrorState title="The API is unreachable" detail={session.error.message} onRetry={() => void session.refetch()} /></div>;
  const admin = session.data?.admin;
  if (!admin?.role) return <SignIn />;

  return (
    <div className="mx-auto max-w-[84rem] px-5 py-6 md:px-8">
      <header className="mb-6 flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2.5 font-semibold">
          <Logo size={24} /> Operator console
        </div>
        <span className="tabular rounded-sm border border-line px-2 py-0.5 text-xs text-muted">{NETWORK}</span>
        <span className="ml-auto text-sm text-muted">
          <span className="tabular">{shortAddress(admin.address, 6)}</span>, {admin.role.toLowerCase()}
        </span>
        <Button variant="ghost" size="sm" onClick={() => void api("/v1/auth/logout", { method: "POST" }).then(() => client.invalidateQueries({ queryKey: ["session"] }))}>
          Sign out
        </Button>
      </header>
      <nav className="mb-6 flex flex-wrap gap-1 border-b border-line" role="tablist" aria-label="Console sections">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn("-mb-px border-b-2 px-3.5 py-2.5 text-sm", tab === t ? "border-flow text-text" : "border-transparent text-muted hover:text-text")}>
            {t}
          </button>
        ))}
      </nav>
      {tab === "Overview" && <OverviewTab />}
      {tab === "Campaigns" && <CampaignsTab canAct={admin.role !== "VIEWER"} isOwner={admin.role === "OWNER"} />}
      {tab === "Workers" && <WorkersTab />}
      {tab === "Security" && <SecurityTab />}
      {tab === "Emergency controls" && <EmergencyTab role={admin.role} />}
    </div>
  );
}
