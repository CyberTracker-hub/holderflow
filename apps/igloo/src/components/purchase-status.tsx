"use client";

import { Check, Clock, Hourglass } from "lucide-react";
import { fmtSol, timeAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import type { CampaignDetail, PurchaseState } from "@/lib/types";

const LABEL: Record<PurchaseState, string> = {
  GATHERING_FEES: "Gathering fees",
  COOLDOWN_ACTIVE: "Cooldown active",
  WAITING_FOR_NEXT_CHECK: "Waiting for the next check",
  READY_FOR_EVALUATION: "Ready for evaluation",
  PURCHASE_SUBMITTED: "Purchase submitted",
  PURCHASE_CONFIRMED: "Purchase confirmed",
  BURN_CONFIRMED: "Burn confirmed",
  TEMPORARILY_UNAVAILABLE: "Temporarily unavailable",
  CLOSED: "Closed",
};
const TONE: Partial<Record<PurchaseState, string>> = { TEMPORARILY_UNAVAILABLE: "border-fracture text-fracture", CLOSED: "border-line text-muted" };

const clock = (seconds: number): string => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h > 0 ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s).padStart(2, "0")}`;
};

function Condition({ met, title, children }: { met: boolean | null; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border-2 ${met ? "border-flow bg-flow text-white" : "border-line text-muted"}`} aria-hidden>
        {met ? <Check className="size-3" strokeWidth={3} /> : met === false ? <Hourglass className="size-2.5" /> : null}
      </span>
      <div className="min-w-0">
        <p className="font-semibold">
          {title}
          <span className="sr-only">{met ? ": met" : met === false ? ": not met yet" : ""}</span>
        </p>
        <p className="text-sm text-muted">{children}</p>
      </div>
    </li>
  );
}

/**
 * Where the vault is on the way to its next purchase: one status, the reason no purchase has
 * happened yet, and each condition with what is still missing. It never names a time at which a
 * purchase will happen, because none is guaranteed: the wait is the earliest a check may buy.
 */
export function PurchaseStatusPanel({ c, compact = false }: { c: CampaignDetail; compact?: boolean }) {
  const now = useNow(1_000);
  const p = c.purchaseStatus;
  if (!p || p.status === "CLOSED") return null;
  const cooldownLeft = p.cooldownEndsAt ? Math.max(0, Math.ceil((new Date(p.cooldownEndsAt).getTime() - now) / 1000)) : 0;
  const minutes = p.cooldownSeconds ? Math.round(p.cooldownSeconds / 60) : null;
  const percent = p.requiredBalanceLamports && p.balanceLamports ? Math.min(100, Number((BigInt(p.balanceLamports) * 100n) / BigInt(p.requiredBalanceLamports || "1"))) : null;
  const pairSymbol = c.pair?.symbol ?? null;
  return (
    <div className="mt-3 rounded-lg border border-line bg-ink px-4 py-3" aria-label="Next purchase">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Clock className="size-5 shrink-0 text-sky" aria-hidden />
        <p className="font-bold">Next purchase</p>
        <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONE[p.status] ?? "border-flow text-sky"}`} role="status">
          {LABEL[p.status]}
        </span>
      </div>
      <p className="mt-1.5 text-sm">{p.reason}</p>
      {!compact && p.status !== "TEMPORARILY_UNAVAILABLE" && (
        <ul className="mt-3 grid gap-2.5 border-t border-line-soft pt-3">
          {p.requiredBalanceLamports !== null ? (
            <Condition met={p.minimumReached} title="Minimum balance">
              <span className="tabular">
                {fmtSol(p.balanceLamports)} of {fmtSol(p.requiredBalanceLamports)}
              </span>{" "}
              in the vault{p.remainingLamports && p.remainingLamports !== "0" ? <>, <span className="tabular">{fmtSol(p.remainingLamports)}</span> to go</> : ""}. That is the round minimum plus the reserve the vault keeps for network fees.
              {percent !== null && (
                <span className="mt-1.5 block h-2 overflow-hidden rounded-full bg-line-soft" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Vault balance against what a block needs">
                  <span className="block h-full rounded-full bg-[var(--color-ice-edge)]" style={{ width: `${percent}%` }} />
                </span>
              )}
            </Condition>
          ) : (
            <Condition met={null} title={pairSymbol ? `Fees in ${pairSymbol}` : "Fees in the pair token"}>
              This coin trades against {pairSymbol ?? "another token"}, so the vault buys with {pairSymbol ?? "that token"} as it arrives from creator fees. Its {fmtSol(p.balanceLamports)} pays network fees only.
            </Condition>
          )}
          <Condition met={cooldownLeft === 0} title="Cooldown">
            {cooldownLeft > 0 ? (
              <>
                <span className="tabular font-semibold text-sky" role="timer">
                  {clock(cooldownLeft)}
                </span>{" "}
                left. This is the earliest the vault may buy, not a time at which it will.
              </>
            ) : (
              "Over."
            )}{" "}
            {minutes ? `The vault waits at least ${minutes} minutes after a purchase or a check. ` : ""}
            {p.lastPurchaseAt ? `Last purchase ${timeAgo(p.lastPurchaseAt, now)}.` : "No purchase yet."}
          </Condition>
          <Condition met={!p.serviceSilent} title="Checks">
            The service that checks every vault was last seen {timeAgo(p.serviceSeenAt, now)}. It looks about twice a minute; the time of the next look is not known in advance.
            {p.lastEvaluatedAt ? ` This vault was last evaluated ${timeAgo(p.lastEvaluatedAt, now)}.` : ""}
          </Condition>
        </ul>
      )}
    </div>
  );
}
