import type { EngineContext } from "./context";

/**
 * Where a coin's creator fees are to go once its creator locks them from the site.
 *
 * The main token routes 100% to its own vault, which is the central vault. Every other coin
 * routes a fixed share to the central vault and the rest to its own. The plan is derived from
 * the deployment's settings and the database only — never from anything a caller sends — and
 * Pump.fun makes the resulting split permanent, so a plan that cannot be fulfilled yet is
 * reported as not ready instead of falling back to something else.
 */
export interface FeePlan {
  /** True for the platform's main token. */
  isMain: boolean;
  /** Basis points to the coin's own vault. */
  ownShareBps: number;
  /** Basis points to the central vault (0 when there is no central share). */
  centralShareBps: number;
  /** The central vault and the main token it belongs to, once it exists. */
  central: { address: string; mint: string; campaignId: string } | null;
  /** Why fees cannot be locked right now, or null when they can. */
  notReady: string | null;
}

const ALL_BPS = 10_000;

export async function feePlanFor(ctx: Pick<EngineContext, "db" | "central">, campaign: { mint: string }): Promise<FeePlan> {
  const shareBps = ctx.central?.shareBps ?? 0;
  if (shareBps <= 0) return { isMain: false, ownShareBps: ALL_BPS, centralShareBps: 0, central: null, notReady: null };
  const mainMint = ctx.central?.mainMint ?? null;
  const main = mainMint ? await ctx.db.campaign.findFirst({ where: { mint: mainMint, state: { not: "CLOSED" } }, include: { vault: true } }) : null;
  const central = main?.vault && mainMint ? { address: main.vault.address, mint: mainMint, campaignId: main.id } : null;
  if (mainMint && campaign.mint === mainMint) return { isMain: true, ownShareBps: ALL_BPS, centralShareBps: 0, central, notReady: null };
  const notReady = !mainMint
    ? "The main token is not set yet, so the central vault does not exist. Fees cannot be locked until it does, because a lock is permanent."
    : !central
      ? "The main token has no campaign vault yet, so the central vault does not exist. Fees cannot be locked until it does, because a lock is permanent."
      : null;
  return { isMain: false, ownShareBps: ALL_BPS - shareBps, centralShareBps: shareBps, central, notReady };
}

/** The `central` argument of the fee-routing builder and relay check for a plan. */
export function centralOf(plan: FeePlan): { address: string; shareBps: number } | null {
  return plan.central && plan.centralShareBps > 0 && !plan.isMain ? { address: plan.central.address, shareBps: plan.centralShareBps } : null;
}
