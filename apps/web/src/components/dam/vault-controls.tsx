"use client";

import { Address, Button, Notice, Panel } from "@holderflow/ui";
import { buttonStyles } from "@holderflow/ui/variants";
import { useWallet } from "@solana/wallet-adapter-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { VerifyBox } from "@/components/vault-extras";
import { LockFees } from "@/components/lock-fees";
import { API_URL, ApiError, BURNS, CREATOR_REFUNDS, api, solscanAccount } from "@/lib/api";
import { fmtBps, fmtSol, timeAgo } from "@/lib/format";
import { useSession } from "@/lib/hooks";
import type { CampaignDetail } from "@/lib/types";
import { Beaver } from "./art";

/**
 * What a token's creator can do with its dam account, and the on-chain check anyone can run.
 * These talk to the endpoints from before the rebuild, which are unchanged; only the wording is DAM's.
 */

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
      <h2 className="text-xl">Creator controls</h2>
      {!signedIn ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted">Sign in with the creator wallet to manage this dam.</p>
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
                Resume buybacks
              </Button>
            ) : (
              <Button size="sm" variant="secondary" loading={action.isPending} onClick={() => action.mutate("pause")}>
                Pause future buybacks
              </Button>
            )}
            <a className={buttonStyles({ variant: "secondary", size: "sm" })} href={`${API_URL}/v1/campaigns/${c.campaignId}/ledger?format=csv`}>
              Export the dam account's ledger (CSV)
            </a>
            {CREATOR_REFUNDS && <Button size="sm" variant="danger" disabled={action.isPending || closed} onClick={() => window.confirm("Close this dam? No further buybacks will run, and the SOL and tokens left in its account are sent to your creator wallet. This cannot be undone.") && action.mutate("close")}>
              Close this dam
            </Button>}
          </div>
          {action.isSuccess && action.variables === "refund" && <p className="mt-3 text-sm text-river-deep">Refund queued. It appears in the activity list once the transaction is confirmed.</p>}
          <p className="mt-3 text-xs text-muted">
            {closed
              ? "This dam is closed. SOL and tokens left in the vault are returned to the creator wallet, and so is SOL that arrives later. Amounts under 0.002 SOL wait until you ask for them here."
              : CREATOR_REFUNDS
                ? "Pausing takes effect at the next round boundary: a round that has already bought tokens always finishes and reconciles. Closing stops the campaign for good and returns the SOL and tokens left in the vault to the creator wallet — the only address they can be sent to. Every change is written to the audit log."
                : BURNS
                  ? "Pausing takes effect before the next purchase: a purchase that has already been made is always sealed or fractured and reconciled. Pausing does not stop fees from arriving; they wait in the dam account. A dam cannot be closed, and nothing in it can be paid back to you or anyone else. Every change is written to the audit log."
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
    ACTIVE: [`The dam account receives ${fmtBps(routing?.vaultShareBps ?? 0)} of this coin's creator fees on Pump.fun.`, "good"],
    NOT_CONFIGURED: ["Creator-fee sharing is not set up on Pump.fun for this coin. The dam account only receives SOL sent to it directly.", "warn"],
    FEE_SHARING_WITHOUT_VAULT: ["Creator-fee sharing is on for this coin, but the dam account is not one of the receivers.", "warn"],
    NOT_PUMP: ["This token is not a Pump.fun coin; there are no creator fees to route.", "info"],
  };
  const [message, tone] = text[routing?.status ?? ""] ?? ["Fee routing could not be read from chain right now.", "info"];
  const plan = c.feePlan;
  const others = (routing?.shareholders ?? []).filter((s) => s.address !== c.vault?.address);
  return (
    <Panel className="grid gap-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl">Dam account</h2>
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
                {plan?.centralVault === s.address && <span>(The Big DAM)</span>}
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


export function VaultControls({ mint }: { mint: string }) {
  const { data: c, isLoading, error, refetch } = useQuery({ queryKey: ["token", mint], queryFn: () => api<CampaignDetail>(`/v1/tokens/${mint}`), refetchInterval: 30_000, retry: false });
  if (isLoading) return <div className="h-72 animate-pulse rounded-lg bg-paper-2" aria-busy />;
  if (!c) {
    const missing = error instanceof ApiError && error.status === 404;
    return (
      <div className="sheet flex flex-wrap items-center gap-6 p-8">
        <Beaver pose="survey" className="h-28 w-auto" />
        <div>
          <h2 className="text-2xl">{missing ? "Nothing to manage here" : "The controls could not be loaded"}</h2>
          <p className="mt-2 max-w-[54ch]">{missing ? "This token has no dam account on this network. Simulated tokens have no controls: there is no wallet and nothing to sign in the simulation." : "The API did not answer. Nothing was changed."}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            {!missing && (
              <button onClick={() => void refetch()} className={buttonStyles({ variant: "secondary" })}>
                Try again
              </button>
            )}
            <Link href={`/dam/${mint}`} className={buttonStyles({ variant: "secondary" })}>
              Back to the dam
            </Link>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      {c.warnings.length > 0 && (
        <Notice tone="warn" title="Token warnings">
          <ul className="list-disc pl-4">{c.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </Notice>
      )}
      {c.lastDeferReason && c.state !== "CLOSED" && (
        <Notice tone="info" title="Why no buyback is running">
          Last check {timeAgo(c.lastEvaluatedAt)}: {c.lastDeferReason.toLowerCase().replace(/_/g, " ")}. Funds stay in the dam account and carry over.
        </Notice>
      )}
      <CreatorControls c={c} />
      <FeeRouting c={c} />
      <VerifyBox c={c} />
      <p className="text-sm text-muted">
        Creator of record: <span className="tabular break-all">{c.creatorWallet}</span>. {c.creatorEvidence.detail}{" "}
        <Link href={`/creator/${c.creatorWallet}`} className="font-semibold text-river-deep underline underline-offset-4">
          Every token this wallet registered
        </Link>
      </p>
    </div>
  );
}
