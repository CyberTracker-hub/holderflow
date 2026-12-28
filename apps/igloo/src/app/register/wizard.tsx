"use client";

import { CampaignSettingsInput, DEFAULT_CAMPAIGN_SETTINGS, RISK_DISCLOSURE_VERSION } from "@holderflow/types";
import { Address, Button, ErrorState, Field, Input, Notice, Panel, Skeleton, StatusBadge, cn } from "@holderflow/ui-igloo";
import { buttonStyles } from "@holderflow/ui-igloo/variants";
import { useWallet } from "@solana/wallet-adapter-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import Link from "next/link";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { create } from "zustand";
import type { ApiError} from "@/lib/api";
import { MAIN_TOKEN_MINT, CENTRAL_SHARE_BPS, BURNS, CREATOR_REFUNDS, NETWORK, PAYS_HOLDERS, api, solscanAccount } from "@/lib/api";
import { fmtBps, fmtSol, fmtToken } from "@/lib/format";
import { useProof, useSession } from "@/lib/hooks";
import { LockFees } from "@/components/lock-fees";
import type { CampaignDetail, TokenPreview } from "@/lib/types";

const STEPS = ["Contract address", "Token preview", "Creator verification", "Campaign settings", "Review and confirm", "Vault and fee routing"] as const;

interface Registered {
  campaignId: string;
  vaultAddress: string;
  feeRouting: { status: string; vaultShareBps: number };
}

interface WizardState {
  step: number;
  mint: string;
  settings: CampaignSettingsInput;
  accepted: boolean;
  registered: Registered | null;
  set: (patch: Partial<Omit<WizardState, "set">>) => void;
}

/** The steps before anything has been entered. */
const FRESH = { step: 0, mint: "", settings: DEFAULT_CAMPAIGN_SETTINGS, accepted: false, registered: null } satisfies Omit<WizardState, "set">;

const useWizard = create<WizardState>((set) => ({
  ...FRESH,
  set: (patch) => set(patch),
}));

function Stepper({ step }: { step: number }) {
  return (
    <ol className="mb-8 grid gap-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
      {STEPS.map((label, i) => (
        <li key={label} aria-current={i === step ? "step" : undefined} className={cn("flex items-center gap-2 rounded-md border px-3 py-2", i === step ? "border-flow/50 bg-flow/5 text-text" : i < step ? "border-line text-text" : "border-line-soft text-muted")}>
          <span className={cn("tabular grid size-5 shrink-0 place-items-center rounded-full border text-xs", i < step ? "border-flow bg-flow text-white" : i === step ? "border-flow text-flow" : "border-line")}>{i < step ? <Check className="size-3" /> : i + 1}</span>
          <span className="truncate">{label}</span>
        </li>
      ))}
    </ol>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line-soft py-2.5 text-sm last:border-0">
      <dt className="text-muted">{label}</dt>
      <dd className="tabular min-w-0 text-right">{children}</dd>
    </div>
  );
}

function Nav({ back, next, nextLabel = "Continue", disabled, loading }: { back?: () => void; next?: () => void; nextLabel?: string; disabled?: boolean; loading?: boolean }) {
  return (
    <div className="mt-6 flex justify-between gap-3">
      {back ? (
        <Button variant="ghost" onClick={back}>
          Back
        </Button>
      ) : (
        <span />
      )}
      {next && (
        <Button onClick={next} disabled={disabled} loading={loading}>
          {nextLabel}
        </Button>
      )}
    </div>
  );
}

const usePreview = (mint: string, enabled: boolean) => useQuery({ queryKey: ["preview", mint], queryFn: () => api<TokenPreview>(`/v1/campaigns/preview/${mint}`), enabled, staleTime: 15_000 });

const NUMERIC: Array<{ key: keyof CampaignSettingsInput; label: string; hint: string; kind: "sol" | "int" | "bps" | "seconds"; optional?: boolean }> = [
  { key: "feeAllocationBps", label: "Share of creator fees to route to the vault (%)", hint: "The share you intend to give the vault in Pump.fun fee sharing. The site compares it with what the chain shows.", kind: "bps" },
  { key: "minRoundSol", label: "Minimum SOL before a round runs", hint: "Smaller amounts accumulate until a round is worth its fees.", kind: "sol" },
  { key: "minValuePerRecipientSol", label: "Minimum value per recipient (SOL)", hint: "No wallet receives tokens bought with less than this.", kind: "sol" },
  { key: "maxRecipientsPerRound", label: "Maximum recipients per round", hint: "Upper bound; the economic rules usually bind first.", kind: "int" },
  { key: "maxRoundSol", label: "Maximum SOL per round", hint: "Hard ceiling on one round's total spend.", kind: "sol" },
  { key: "maxDailySol", label: "Maximum SOL per 24 hours (optional)", hint: "Rolling limit across all rounds. Leave empty for no daily limit.", kind: "sol", optional: true },
  { key: "maxPriceImpactBps", label: "Maximum price impact (%)", hint: "A purchase that would move the price more than this is not made.", kind: "bps" },
  { key: "slippageBps", label: "Slippage tolerance (%)", hint: "The purchase fails on-chain if it would receive less than quoted minus this.", kind: "bps" },
  { key: "maxCostToValueBps", label: "Maximum delivery cost relative to value (%)", hint: "100% means: never pay more in rent and fees to deliver a drop than the drop is worth.", kind: "bps" },
  { key: "intervalSeconds", label: "Minimum time between rounds (seconds)", hint: "At least 60.", kind: "seconds" },
];

function SettingsForm({ value, onChange, problems }: { value: CampaignSettingsInput; onChange: (next: CampaignSettingsInput) => void; problems: Map<string, string> }) {
  const text = (field: (typeof NUMERIC)[number]): string => {
    const raw = value[field.key];
    return field.kind === "bps" ? String(Number(raw) / 100) : String(raw ?? "");
  };
  const update = (field: (typeof NUMERIC)[number], input: string) => {
    const cleaned = input.replace(/[^\d.]/g, "");
    const parsed = field.kind === "sol" ? cleaned : field.kind === "bps" ? Math.round(Number(cleaned || 0) * 100) : Number(cleaned.replace(/\..*/, "") || 0);
    onChange({ ...value, [field.key]: field.optional && cleaned === "" ? null : parsed });
  };
  // With buy-lock-burn there are no recipients, so the settings about them are not asked for; their defaults are kept and unused.
  const hidden = new Set<string>(BURNS ? ["feeAllocationBps", "minValuePerRecipientSol", "maxRecipientsPerRound", "maxCostToValueBps"] : PAYS_HOLDERS ? ["minValuePerRecipientSol"] : []);
  const label = (field: (typeof NUMERIC)[number]) => (BURNS ? field.label.replace("before a round runs", "before a purchase is made").replace("per round", "per purchase").replace("between rounds", "between purchases") : field.label);
  const eligibility = (key: keyof CampaignSettingsInput["eligibility"], input: string) => onChange({ ...value, eligibility: { ...value.eligibility, [key]: Number(input.replace(/\D/g, "") || 0) } });
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      {NUMERIC.filter((field) => !hidden.has(field.key)).map((field) => (
        <Field key={field.key} label={label(field)} hint={BURNS ? field.hint.replace("a round is worth its fees", "a purchase is worth its fees").replace("one round's total spend", "one purchase").replace("across all rounds", "across all purchases") : field.hint} error={problems.get(field.key)} htmlFor={field.key}>
          <Input id={field.key} inputMode="decimal" className="tabular" defaultValue={text(field)} onChange={(e) => update(field, e.target.value)} />
        </Field>
      ))}
      {PAYS_HOLDERS && (
        <div className="rounded-md border border-line p-4 text-sm sm:col-span-2">
          <p className="font-medium">Who receives</p>
          <p className="mt-1 text-muted">Every wallet that holds your token when a round is planned, in proportion to how much it holds. If more wallets hold it than the maximum per round, the largest holders are paid. Always left out: your own creator wallet, the vault, pools and other program addresses, wallets that opted out, and any holder whose share would be worth less than it costs to send.</p>
        </div>
      )}
      {BURNS && (
        <div className="rounded-md border border-line p-4 text-sm sm:col-span-2">
          <p className="font-medium">What happens to what the vault buys</p>
          <p className="mt-1 text-muted">Nobody receives it. If the vault paid the same or more per token than at its previous purchase, everything it holds is burned (seal). If it paid less, half of the new purchase is burned and the other half stays locked in the vault until the next seal (fracture). This rule is the same for every coin and cannot be changed here.</p>
        </div>
      )}
      <fieldset hidden={PAYS_HOLDERS || BURNS} className="grid gap-5 rounded-md border border-line p-4 sm:col-span-2 sm:grid-cols-3">
        <legend className="px-1.5 text-sm font-medium">Eligibility rules for recipients</legend>
        <Field label="Minimum observed transactions" htmlFor="minTx" hint="Of the enrolled wallet's own history.">
          <Input id="minTx" inputMode="numeric" className="tabular" defaultValue={value.eligibility.minTransactionCount} onChange={(e) => eligibility("minTransactionCount", e.target.value)} />
        </Field>
        <Field label="Minimum wallet age (days)" htmlFor="minAge">
          <Input id="minAge" inputMode="numeric" className="tabular" defaultValue={value.eligibility.minWalletAgeDays} onChange={(e) => eligibility("minWalletAgeDays", e.target.value)} />
        </Field>
        <Field label="Active within (days)" htmlFor="active" hint="0 turns this off.">
          <Input id="active" inputMode="numeric" className="tabular" defaultValue={value.eligibility.activeWithinDays} onChange={(e) => eligibility("activeWithinDays", e.target.value)} />
        </Field>
        <p className="text-xs text-muted sm:col-span-3">Always enforced, whatever you set: the wallet opted in, does not hold your token, has not received it from this campaign, and is a plain wallet rather than a program, pool or vault.</p>
      </fieldset>
      <Field label="Start at (optional)" htmlFor="startAt">
        <Input id="startAt" type="datetime-local" onChange={(e) => onChange({ ...value, startAt: e.target.value ? new Date(e.target.value).toISOString() : null })} />
      </Field>
      <Field label="Stop at (optional)" htmlFor="stopAt" error={problems.get("")}>
        <Input id="stopAt" type="datetime-local" onChange={(e) => onChange({ ...value, stopAt: e.target.value ? new Date(e.target.value).toISOString() : null })} />
      </Field>
      <Field label="Stop after spending in total (SOL, optional)" htmlFor="stopAfter" error={problems.get("stopAfterTotalSol")}>
        <Input id="stopAfter" inputMode="decimal" className="tabular" onChange={(e) => onChange({ ...value, stopAfterTotalSol: e.target.value.trim() || null })} />
      </Field>
    </div>
  );
}


function VaultStep({ registered, mint }: { registered: Registered; mint: string }) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    QRCode.toDataURL(registered.vaultAddress, { margin: 1, width: 180, color: { dark: "#07090d", light: "#f4f7fa" } }).then(setQr).catch(() => setQr(null));
  }, [registered.vaultAddress]);
  // Asked often while the lock is the thing being waited for, so the page moves on by itself once it has landed.
  const live = useQuery({ queryKey: ["token", mint], queryFn: () => api<CampaignDetail>(`/v1/tokens/${mint}`), refetchInterval: 8_000 });
  const c = live.data;
  const routing = c?.feeRouting ?? registered.feeRouting;
  const locked = routing.status === "ACTIVE";
  const balance = c?.vault ? BigInt(c.vault.confirmedBalanceLamports) : null;
  // What the lock sends when the vault holds less than `below`: 0.01 SOL, or 0.03 SOL for a paired coin.
  const VAULT_STARTER_LAMPORTS = BigInt(c?.vaultStarter?.lamports ?? "10000000");
  const hasStarter = balance !== null && balance >= BigInt(c?.vaultStarter?.below ?? "5000000");
  // The lock can only be made here while the coin is on its curve and the central vault exists. Otherwise there is nothing to wait for on this page.
  const cannotLockHere = Boolean(c?.bondingCurve?.migrated) || Boolean(c?.feePlan?.notReady) || routing.status === "FEE_SHARING_WITHOUT_VAULT" || routing.status === "NOT_PUMP";
  const mayContinue = !BURNS || locked || cannotLockHere;
  const split = CENTRAL_SHARE_BPS > 0 && !(MAIN_TOKEN_MINT && mint === MAIN_TOKEN_MINT);
  return (
    <div className="grid gap-6">
      <Notice tone="good" title="Campaign registered">
        Your campaign exists and has its own vault. {BURNS ? (locked ? "Its creator fees are locked. You are done here." : "One thing is left: lock the creator fees, below.") : "Nothing happens until SOL arrives in it."}
      </Notice>

      {BURNS && (
        <Panel className="border-flow p-5">
          <h3 className="text-xl">{locked ? "Creator fees are locked" : "Last step: lock the creator fees"}</h3>
          {locked ? (
            <p className="mt-2 text-sm">
              <StatusBadge status="ACTIVE" /> {fmtBps(routing.vaultShareBps)} of this coin&apos;s creator fees go to this vault{split ? `, ${fmtBps(CENTRAL_SHARE_BPS)} to the central igloo` : ""}. Pump.fun has locked the split.
            </p>
          ) : (
            <>
              <dl className="mt-3">
                <Row label="SOL the vault needs to start">{fmtSol(VAULT_STARTER_LAMPORTS.toString())}</Row>
                <Row label="In the vault now">{balance === null ? "…" : fmtSol(balance.toString())}</Row>
                <Row label="What you have to send yourself">
                  {hasStarter ? "Nothing. The vault already holds enough to start." : `Nothing by hand. The lock button sends ${fmtSol(VAULT_STARTER_LAMPORTS.toString())} from your wallet to the vault in the same signature.`}
                </Row>
              </dl>
              <div className="mt-4">{c ? <LockFees c={c} prominent /> : <Skeleton className="h-40" />}</div>
              {cannotLockHere && c?.bondingCurve?.migrated && (
                <p className="mt-3 text-sm text-muted">This coin has left its bonding curve, so the lock cannot be made from this site. Set the fee sharing up on Pump.fun with the vault address below.</p>
              )}
            </>
          )}
        </Panel>
      )}

      <Panel className="grid gap-5 p-5 sm:grid-cols-[auto_1fr]">
        {qr ? <img src={qr} alt="QR code of the vault address" width={180} height={180} className="rounded-md" /> : <Skeleton className="size-[180px]" />}
        <dl>
          <Row label="Vault address">
            <Address value={registered.vaultAddress} href={solscanAccount(registered.vaultAddress)} chars={8} />
          </Row>
          <Row label="Campaign ID">{registered.campaignId}</Row>
          <Row label="Finalized SOL balance">{balance === null ? "…" : fmtSol(balance.toString())}</Row>
          <Row label="Creator-fee sharing">
            <StatusBadge status={locked ? "ACTIVE" : "AWAITING_FUNDS"} /> {locked ? `${fmtBps(routing.vaultShareBps)} to vault` : "not routed yet"}
          </Row>
        </dl>
      </Panel>
      <Notice tone="warn" title="This vault is custodial">
        {BURNS
          ? "The vault is an ordinary Solana account whose key is held by the platform's isolated signing service. Here it is only used to collect this coin's creator fees, buy your token and burn it, inside the limits you set — but that is enforced by the platform's software, not by an on-chain program. Nothing sent to it can be taken out again."
          : "The vault is an ordinary Solana account whose key is held by the platform's isolated signing service. The service only signs purchases of your token and transfers of it to selected recipients, inside the limits you set — but that is enforced by the platform's software, not by an on-chain program. Only send what you intend to be distributed."}
      </Notice>
      {!BURNS && (
      <Panel className="p-5">
        <h3 className="text-lg">Route creator fees to the vault</h3>
        <p className="mt-3 text-sm text-muted">
          The quick way: on <Link href={`/coin/${mint}`} className="text-sky hover:underline">your campaign page</Link>, press “Lock 100% of creator fees to the vault” and approve it in your wallet. That sends every creator fee of this coin to the vault, permanently. It works while the coin is still on its bonding curve.
        </p>
        <p className="mt-3 text-sm text-muted">Or do it on Pump.fun yourself, for example to give the vault less than 100%:</p>
        <ol className="mt-3 grid list-decimal gap-2 pl-5 text-sm text-muted">
          <li>Open your coin on Pump.fun with the creator wallet and open creator-fee sharing.</li>
          <li>Add the vault address above as a shareholder and give it the share you chose. All shares must add up to 100%, with at most 10 shareholders.</li>
          <li>Confirm in your wallet. This page shows the routing as active once the change is on-chain.</li>
        </ol>
        <Notice tone="warn" title="Read before you confirm on Pump.fun">
          <span className="block">According to Pump's published program documentation, the shareholder list can be set once: after the update the configuration's admin is revoked and the split can no longer be edited. This site cannot change or undo it.</span>
        </Notice>
        <p className="mt-3 text-sm text-muted">Prefer not to share fees? You can also send SOL to the vault directly at any time. Direct deposits are used the same way and are labeled as direct deposits, not creator fees.</p>
      </Panel>
      )}
      <div className="grid justify-items-start gap-2">
        {mayContinue ? (
          <Link href={`/coin/${mint}`} className={buttonStyles({})}>
            Open your coin&apos;s page
          </Link>
        ) : (
          <>
            <Button disabled>Open your coin&apos;s page</Button>
            <p className="text-sm text-muted">Lock the creator fees first. This button opens as soon as the lock is confirmed, usually within a minute of signing.</p>
          </>
        )}
      </div>
    </div>
  );
}

export function RegisterWizard({ initialMint }: { initialMint: string }) {
  const w = useWizard();
  const wallet = useWallet();
  const session = useSession();
  const prove = useProof();
  const [input, setInput] = useState(initialMint || w.mint);
  // The steps are kept while the visitor moves around the site, so that a half-done registration
  // is not lost. A link that names another coin (the launch form sends one after every launch)
  // must start them again, or the page keeps showing the previous coin's last step.
  useEffect(() => {
    const state = useWizard.getState();
    if (initialMint && initialMint !== state.mint) {
      state.set({ ...FRESH });
      setInput(initialMint);
    }
  }, [initialMint]);
  const startOver = () => {
    w.set({ ...FRESH });
    setInput("");
  };
  const validMint = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w.mint);
  const preview = usePreview(w.mint, validMint && w.step >= 1 && w.step < 5);
  const address = wallet.publicKey?.toBase58() ?? null;
  const p = preview.data;

  const parsed = CampaignSettingsInput.safeParse(w.settings);
  const problems = new Map(parsed.success ? [] : parsed.error.issues.map((i) => [String(i.path[0] ?? ""), i.message]));

  const register = useMutation({
    mutationFn: async () => {
      // Signed here, not earlier: the challenge is bound to this mint and expires in five minutes.
      const proof = await prove("REGISTER_CAMPAIGN", w.mint);
      return api<Registered>("/v1/campaigns", { method: "POST", body: { mint: w.mint, settings: w.settings, acceptedRiskDisclosureVersion: RISK_DISCLOSURE_VERSION, proof } });
    },
    onSuccess: (registered) => w.set({ registered, step: 5 }),
  });

  const creatorOfRecord = p?.pump.creator ?? null;
  const viaSharing = Boolean(p?.pump.feeSharing);

  return (
    <div>
      <Stepper step={w.step} />

      {w.step === 0 && (
        <Panel className="p-6">
          <h2 className="text-xl">Paste the token's mint address</h2>
          <p className="mt-1.5 mb-5 text-sm text-muted">The address is checked live on {NETWORK}. Nothing is registered at this step.</p>
          <Field label="Mint address" htmlFor="mint" error={input && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input.trim()) ? "Not a Solana address: expected 32–44 base58 characters." : null}>
            <Input id="mint" className="tabular" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Token mint address" autoComplete="off" spellCheck={false} />
          </Field>
          <Nav next={() => w.set({ mint: input.trim(), step: 1 })} nextLabel="Check token" disabled={!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input.trim())} />
        </Panel>
      )}

      {w.step === 1 && (
        <Panel className="p-6">
          <h2 className="text-xl">Token preview</h2>
          {preview.isLoading ? (
            <div className="mt-5 grid gap-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>
          ) : preview.error || !p ? (
            <div className="mt-5">
              <ErrorState detail={preview.error?.message} onRetry={() => void preview.refetch()} />
            </div>
          ) : (
            <>
              <dl className="mt-4">
                <Row label="Name">{p.mint.name ?? "No on-chain metadata"}</Row>
                <Row label="Symbol">{p.mint.symbol ? `$${p.mint.symbol}` : "—"}</Row>
                <Row label="Mint">
                  <Address value={p.mint.address} href={solscanAccount(p.mint.address)} chars={8} />
                </Row>
                <Row label="Token program">{p.mint.tokenProgram === "TOKEN_2022" ? "Token-2022" : p.mint.tokenProgram === "TOKEN" ? "SPL Token" : "—"}</Row>
                <Row label="Decimals / supply">{p.mint.decimals !== null && p.mint.supply !== null ? `${p.mint.decimals} / ${fmtToken(p.mint.supply, p.mint.decimals, 0)}` : "—"}</Row>
                <Row label="Mint authority">{p.mint.mintAuthority ?? "None"}</Row>
                <Row label="Freeze authority">{p.mint.freezeAuthority ?? "None"}</Row>
                <Row label="Token-2022 extensions">{p.mint.extensions.length ? p.mint.extensions.join(", ") : "None"}</Row>
                <Row label="Venue">{p.pump.venue === "PUMP_BONDING_CURVE" ? "Pump.fun bonding curve" : p.pump.venue === "PUMP_SWAP" ? "PumpSwap (migrated)" : "Not a Pump.fun coin"}</Row>
                <Row label="Purchase route">{p.routeSupported ? "Verified route available" : "No supported route"}</Row>
                <Row label="Price, market cap, liquidity, volume">Not indexed by this deployment</Row>
              </dl>
              {p.blocking.length > 0 && (
                <div className="mt-5">
                  <Notice tone="bad" title="This token cannot be registered">
                    <ul className="list-disc pl-4">{p.blocking.map((b) => <li key={b}>{b}</li>)}</ul>
                    {p.existingCampaignId && (
                      <Link href={`/coin/${w.mint}`} className="mt-2 inline-block text-sky hover:underline">
                        Open the existing campaign
                      </Link>
                    )}
                  </Notice>
                </div>
              )}
              {p.warnings.length > 0 && (
                <div className="mt-4">
                  <Notice tone="warn" title="Warnings">
                    <ul className="list-disc pl-4">{p.warnings.map((x) => <li key={x}>{x}</li>)}</ul>
                  </Notice>
                </div>
              )}
            </>
          )}
          <Nav back={() => w.set({ step: 0 })} next={() => w.set({ step: 2 })} disabled={!p?.registrable} />
        </Panel>
      )}

      {w.step === 2 && (
        <Panel className="p-6">
          <h2 className="text-xl">Verify that you are the creator</h2>
          <p className="mt-1.5 max-w-[70ch] text-sm text-muted">Two things are checked. A signed message proves you control a wallet. The chain decides whether that wallet is this token's creator: a signature alone proves nothing about the token.</p>
          <dl className="mt-5">
            <Row label={viaSharing ? "Fee-sharing config (creator of record)" : "Creator of record on Pump"}>{creatorOfRecord ? <Address value={creatorOfRecord} chars={8} /> : "—"}</Row>
            <Row label="Connected wallet">{address ? <Address value={address} chars={8} /> : "Not connected"}</Row>
            <Row label="Wallet control">{session.address && session.address === address ? "Verified by signature" : "Not verified yet"}</Row>
          </dl>
          {!address ? (
            <Notice tone="info">Connect the creator wallet with the button in the top bar.</Notice>
          ) : !viaSharing && creatorOfRecord && creatorOfRecord !== address ? (
            <Notice tone="bad" title="This wallet is not the creator of record">
              Pump's on-chain records name a different wallet as this coin's creator. Switch to that wallet. Registration with any other wallet is refused.
            </Notice>
          ) : viaSharing ? (
            <Notice tone="info">Fee sharing is enabled for this coin, so the creator of record is the fee-sharing configuration. Registration succeeds only if your wallet is that configuration's admin; this is checked when you confirm.</Notice>
          ) : (
            <Notice tone="good">The connected wallet matches the creator of record.</Notice>
          )}
          {address && session.address !== address && (
            <Button className="mt-5" onClick={() => void session.signIn()}>
              Sign message to verify wallet
            </Button>
          )}
          <Nav back={() => w.set({ step: 1 })} next={() => w.set({ step: 3 })} disabled={!address || session.address !== address} />
        </Panel>
      )}

      {w.step === 3 && (
        <Panel className="p-6">
          <h2 className="text-xl">Campaign settings</h2>
          <p className="mt-1.5 mb-6 text-sm text-muted">These are limits, not targets. The deployment's own ceilings apply on top and cannot be raised from here.</p>
          <SettingsForm value={w.settings} onChange={(settings) => w.set({ settings })} problems={problems} />
          <Nav back={() => w.set({ step: 2 })} next={() => w.set({ step: 4 })} disabled={!parsed.success} />
        </Panel>
      )}

      {w.step === 4 && (
        <Panel className="p-6">
          <h2 className="text-xl">Review and confirm</h2>
          <dl className="mt-4">
            <Row label="Token">{p?.mint.symbol ? `$${p.mint.symbol}` : w.mint}</Row>
            <Row label={BURNS ? "A purchase is made when the vault holds at least" : "Round runs when vault holds at least"}>{w.settings.minRoundSol} SOL</Row>
            <Row label={BURNS ? "Per purchase / per 24 hours, at most" : "Per round / per 24 hours, at most"}>{`${w.settings.maxRoundSol} SOL / ${w.settings.maxDailySol ? `${w.settings.maxDailySol} SOL` : "no daily limit"}`}</Row>
            {BURNS ? <Row label="What is bought">Burned. All of it when the price is at or above the previous purchase; half now and half at the next seal when it is below</Row> : PAYS_HOLDERS ? <Row label="Who receives">Every holder of the token except you, in proportion to its balance, in every round</Row> : <Row label="Each recipient receives at least">{w.settings.minValuePerRecipientSol} SOL of tokens</Row>}
            <Row label="Price impact / slippage limits">{`${fmtBps(w.settings.maxPriceImpactBps)} / ${fmtBps(w.settings.slippageBps)}`}</Row>
            <Row label="Protocol fee taken from the vault">None. 100% of vault funds go to purchases and the costs below.</Row>
            {BURNS && CENTRAL_SHARE_BPS > 0 && <Row label="Creator fees, once you lock them">{MAIN_TOKEN_MINT && w.mint === MAIN_TOKEN_MINT ? "100% to this vault, which is the central igloo" : `${fmtBps(10_000 - CENTRAL_SHARE_BPS)} to this coin's vault, ${fmtBps(CENTRAL_SHARE_BPS)} to the central igloo. Permanent`}</Row>}
            <Row label="Costs paid from the vault">{BURNS ? "Network fees for collecting, buying and burning" : PAYS_HOLDERS ? "Network fees. Holders already have a token account, so rent is rarely needed" : "Network fees, and about 0.002 SOL rent per new recipient token account"}</Row>
            <Row label="Kept in the vault as operating reserve">0.02 SOL</Row>
            <Row label="Taking SOL back out of the vault">{CREATOR_REFUNDS ? "Only by closing the campaign, which is final: what is left is sent to your creator wallet" : BURNS ? "Not possible. The campaign cannot be closed, and what enters the vault is only ever spent on buying this token, which is then burned" : "Not possible. The campaign cannot be closed, and what enters the vault is only ever spent on buying this token and delivering it"}</Row>
          </dl>
          <div className="mt-5 grid gap-3">
            <Notice tone="warn" title={`Risk disclosure, version ${RISK_DISCLOSURE_VERSION}`}>
              <ul className="list-disc pl-4">
                <li>{BURNS ? "Buying and burning does not guarantee a price, a floor or any return. A burn removes tokens; it does not add value to the rest." : "Distribution does not guarantee trading activity, holders or price. Recipients may sell immediately."}</li>
                <li>The vault is custodial: its key is held by the platform's signing service, restricted by software rather than by an on-chain program.</li>
                <li>Purchases and transfers are irreversible. Fees and rent reduce what is distributed.</li>
                <li>Fee sharing on Pump.fun may be impossible to change once set.</li>
                <li>You are responsible for whether running a token distribution is lawful where you and your recipients are.</li>
              </ul>
            </Notice>
            <Notice tone="info" title="What you are permitting">
              By confirming you sign one message. It authorizes this site to create a campaign for this token under your wallet, and nothing else: it cannot move funds from your wallet and grants no token approvals.
            </Notice>
            <label className="flex items-start gap-2.5 text-sm">
              <input type="checkbox" className="mt-1 size-4 accent-[#3d93c6]" checked={w.accepted} onChange={(e) => w.set({ accepted: e.target.checked })} />
              <span>I have read and accept the risk disclosure, and I understand the vault is custodial.</span>
            </label>
          </div>
          {register.error && (
            <div className="mt-4">
              <Notice tone="bad" title="Registration failed">
                {(register.error as ApiError).message}
                {Array.isArray((register.error as ApiError).details) && <ul className="mt-1 list-disc pl-4">{((register.error as ApiError).details as string[]).map((d) => <li key={String(d)}>{String(d)}</li>)}</ul>}
              </Notice>
            </div>
          )}
          <Nav back={() => w.set({ step: 3 })} next={() => register.mutate()} nextLabel="Sign and register campaign" disabled={!w.accepted || !address} loading={register.isPending} />
        </Panel>
      )}

      {w.step === 5 && w.registered && (
        <>
          <VaultStep registered={w.registered} mint={w.mint} />
          <p className="mt-6 text-sm text-muted">
            Have another coin?{" "}
            <button type="button" onClick={startOver} className="font-semibold text-sky underline-offset-2 hover:underline">
              Register another token
            </button>
            . This coin stays registered, and its lock button is also on its own page.
          </p>
        </>
      )}
    </div>
  );
}
