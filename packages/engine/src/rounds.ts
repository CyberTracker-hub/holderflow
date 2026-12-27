import { createHash, randomUUID } from "node:crypto";
import {
  MAX_PAIR_TX_COST_LAMPORTS,
  amountFor,
  estimateFeeLamports,
  sendBurn,
  packBatches,
  readTokenBalances,
  reconcilePairSettlement,
  reconcileSwapSettlement,
  runPairSwap,
  runSwap,
  sendDistributionBatch,
  waitForConfirmation,
  type DistributionParams,
  type PairSettlement,
  type PairVenue,
  type PumpState,
  type Settlement,
  type SwapAdapter,
  type SwapRequest,
} from "@holderflow/blockchain";
import {
  allocateProRata,
  allocateTokens,
  capRoundBudget,
  computeSpendable,
  minBig,
  planHolderRound,
  planRound,
  selectRecipients,
  type CampaignState,
  type RoundPlan,
} from "@holderflow/core";
import {
  acquireCampaignLock,
  appendLedger,
  appendQuoteLedger,
  appendTokenBurn,
  bigToDec,
  decToBig,
  lamportsSpentSince,
  ledgerBalance,
  quoteBalance,
  releaseCampaignLock,
  transitionCampaign,
  writeAudit,
  type DbTx,
  Prisma,
} from "@holderflow/database";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { EngineContext } from "./context";
import { buildEligibleSet, buildHolderSet, optedOutWallets, type EligibleSet, type HolderSet } from "./eligibility";

export type RoundResult =
  | { outcome: "SKIPPED"; reason: string }
  | { outcome: "DEFERRED"; reason: string }
  | { outcome: "PENDING"; roundId: string; detail: string }
  | { outcome: "COMPLETED"; roundId: string; recipients: number }
  | { outcome: "FAILED"; roundId: string | null; error: string };

export interface RoundOptions {
  trigger: "DEPOSIT" | "SCHEDULE" | "RECOVERY" | "MANUAL";
  jobId: string;
}

const LOCK_TTL_MS = 10 * 60_000;
const MAX_STEPS = 60;
const MAX_EXPIRED_BATCHES = 3;
/** Recorded on rounds that burn what they bought: the whole locked block (Seal) or half of the new one (Fracture). */
/** How often a burn is offered to the signer when it is refused only because the vault's balance moved during the signer's cost check. */
const BURN_SIGN_ATTEMPTS = 3;
const BURN_SIGN_RETRY_MS = 4_000;
/** The signer's words for "this burn would cost the vault more than a network fee" (packages/blockchain/src/signer.ts). */
const BURN_COST_REFUSAL = "a burn would cost the vault more than a network fee";
export const SEAL_ALGORITHM = "igloo-seal-v1";
export const FRACTURE_ALGORITHM = "igloo-fracture-v1";
const BURN_CU_ESTIMATE = 60_000;

/** What a burn round records about itself. */
export interface BurnSnapshot {
  mode: "BURN";
  takenAt: string;
  candidatesExamined: 0;
  eligible: [];
  excluded: Record<string, never>;
  decision?: "SEAL" | "FRACTURE";
  /** The previous purchase the price is compared with; null on a campaign's first purchase. */
  line?: { round: number; lamports: string; tokens: string } | null;
  price?: { lamports: string; tokens: string };
  /** Tokens in the vault after the purchase, before the burn. */
  lockedBefore?: string;
  burnAmount?: string;
  /**
   * Set on a round of a coin paired with something other than SOL: the pair token and how much
   * of it the round set out to spend. Such a round spends no SOL on the purchase, so `line` and
   * `price` (which are in lamports) stay unset and the two fields below carry the same facts in
   * the pair token's base units.
   */
  pair?: { quoteMint: string; quoteTokenProgram: string; spend: string };
  pairLine?: { round: number; quote: string; tokens: string } | null;
  pairPrice?: { quote: string; tokens: string };
}

/** What a pair round decided at its start and needs for the purchase. Lives only in the worker that started the round. */
interface PairPlan {
  venue: PairVenue;
  quoteMint: PublicKey;
  quoteTokenProgram: PublicKey;
  spend: bigint;
  /** SOL the purchase transaction may cost the vault: network fee and account rent. */
  maxLamportsOut: bigint;
}

/** Recorded as the round's selection algorithm when holders are paid in proportion to their balance. */
export const HOLDER_ALGORITHM = "hf-holders-v1";
const DISTRIBUTION_CU_ESTIMATE = 300_000;
const SWAP_CU_ESTIMATE = 400_000;
/** Conservative number of recipients per transaction used to amortise network fees when planning. */
const FEE_AMORTISATION = 6n;

type LoadedCampaign = Prisma.CampaignGetPayload<{ include: { settings: true; vault: true; token: true } }>;
type LoadedRound = Prisma.DistributionRoundGetPayload<{ include: { swap: true } }>;

type PurchaseResolution =
  | { status: "REJECTED"; reason: string; adapter: string | null }
  | { status: "EXPIRED" | "FAILED" | "AMBIGUOUS"; signature: string }
  | { status: "CONFIRMED"; settlement: Settlement }
  | { status: "CONFIRMED_PAIR"; settlement: PairSettlement };

/**
 * Runs — or resumes — one distribution round for a campaign.
 *
 * The runner is a loop over the persisted campaign state: every step reads the state
 * from the database, performs exactly one stage, and commits the stage's writes together
 * with a compare-and-swap state transition. A worker that dies at any point leaves the
 * campaign in a state from which the next invocation continues. Anything that may have
 * been broadcast is reconciled from its persisted signature before anything new is sent.
 */
export async function runCampaignRound(ctx: EngineContext, campaignId: string, options: RoundOptions): Promise<RoundResult> {
  const blocks = await ctx.executionBlocks();
  if (blocks.length > 0) return { outcome: "SKIPPED", reason: `execution blocked: ${blocks.join(", ")}` };
  if (ctx.damMints?.size) {
    // Two engines must never spend from one vault: a coin on the DAM engine gets no Igloo round.
    const campaign = await ctx.db.campaign.findUnique({ where: { id: campaignId }, select: { mint: true } });
    if (campaign && ctx.damMints.has(campaign.mint)) return { outcome: "SKIPPED", reason: "this coin is run by the DAM engine" };
  }
  if (!(await acquireCampaignLock(ctx.db, campaignId, options.jobId, LOCK_TTL_MS, ctx.now()))) {
    return { outcome: "SKIPPED", reason: "another worker holds the campaign lock" };
  }
  try {
    return await new RoundRunner(ctx, campaignId, options).run();
  } finally {
    await releaseCampaignLock(ctx.db, campaignId, options.jobId);
  }
}

class RoundRunner {
  private freshRoundId: string | null = null;
  private plan: Extract<RoundPlan, { kind: "EXECUTE" }> | null = null;
  private adapter: SwapAdapter | null = null;
  private pairPlan: PairPlan | null = null;
  private finished: RoundResult | null = null;
  private readonly isolate = new Set<string>();
  private expiredBatches = 0;

  constructor(
    private readonly ctx: EngineContext,
    private readonly campaignId: string,
    private readonly options: RoundOptions,
  ) {}

  async run(): Promise<RoundResult> {
    for (let step = 0; step < MAX_STEPS; step++) {
      const campaign = await this.load();
      let result: RoundResult | null;
      switch (campaign.state) {
        case "AWAITING_FUNDS":
        case "READY":
        case "COMPLETED":
          if (this.finished) return this.finished;
          result = await this.startRound(campaign);
          break;
        case "QUOTING":
          result = await this.purchase(campaign);
          break;
        case "PURCHASING":
          result = await this.recoverPurchase(campaign);
          break;
        case "PURCHASE_CONFIRMED":
          await this.transition(campaign.state, "SELECTING_RECIPIENTS", "purchase settled");
          result = null;
          break;
        case "SELECTING_RECIPIENTS":
          result = await this.select(campaign);
          break;
        case "DISTRIBUTING":
          result = await this.distribute(campaign);
          break;
        case "RECONCILING":
          result = await this.reconcile(campaign);
          break;
        default:
          return this.finished ?? { outcome: "SKIPPED", reason: `campaign is ${campaign.state}` };
      }
      if (result) return result;
    }
    return { outcome: "FAILED", roundId: this.freshRoundId, error: "round did not converge" };
  }

  // ───────────────────────────── helpers ─────────────────────────────

  private async load(): Promise<LoadedCampaign> {
    return this.ctx.db.campaign.findUniqueOrThrow({ where: { id: this.campaignId }, include: { settings: true, vault: true, token: true } });
  }

  private async currentRound(): Promise<LoadedRound> {
    const round = await this.ctx.db.distributionRound.findFirst({ where: { campaignId: this.campaignId }, orderBy: { number: "desc" }, include: { swap: true } });
    if (!round) throw new Error(`Campaign ${this.campaignId} is in flight without a round`);
    return round;
  }

  private transition(from: CampaignState, to: CampaignState, trigger: string, extra?: (db: DbTx) => Promise<void>, roundId?: string, error?: string): Promise<void> {
    return this.ctx.db.$transaction(async (db) => {
      if (extra) await extra(db);
      await transitionCampaign(db, { campaignId: this.campaignId, from, to, trigger, jobId: this.options.jobId, roundId: roundId ?? null, error: error ?? null });
    });
  }

  private keys(c: LoadedCampaign) {
    const vault = new PublicKey(c.vault!.address);
    const mint = new PublicKey(c.mint);
    const tokenProgram = new PublicKey(c.token.tokenProgram);
    return { vault, mint, tokenProgram, vaultAta: getAssociatedTokenAddressSync(mint, vault, true, tokenProgram) };
  }

  private swapRequest(c: LoadedCampaign, inputLamports: bigint): SwapRequest {
    const { vault, mint, tokenProgram } = this.keys(c);
    const { limits } = this.ctx;
    return {
      vault,
      mint,
      tokenProgram,
      decimals: c.token.decimals,
      inputLamports,
      slippageBps: minBig(BigInt(c.settings!.slippageBps), limits.maxSlippageBps),
      maxPriorityFeeMicroLamports: limits.maxPriorityFeeMicroLamports,
      maxComputeUnits: limits.maxComputeUnits,
    };
  }

  private distributionParams(c: LoadedCampaign, amountPerRecipient: bigint): DistributionParams {
    const { vault, mint, tokenProgram } = this.keys(c);
    const { limits } = this.ctx;
    return {
      vault,
      mint,
      tokenProgram,
      decimals: c.token.decimals,
      amountPerRecipient,
      computeUnitPriceMicroLamports: limits.priorityFeeMicroLamports,
      maxPriorityFeeMicroLamports: limits.maxPriorityFeeMicroLamports,
      maxComputeUnits: limits.maxComputeUnits,
    };
  }

  private async defer(c: LoadedCampaign, reason: string, toAwaitingFunds: boolean): Promise<RoundResult> {
    const now = this.ctx.now();
    const data = { lastEvaluatedAt: now, lastDeferReason: reason, nextEligibleAt: new Date(now.getTime() + c.settings!.intervalSeconds * 1000) };
    if (toAwaitingFunds && c.state === "READY") {
      await this.transition("READY", "AWAITING_FUNDS", `deferred: ${reason}`, async (db) => void (await db.campaign.update({ where: { id: c.id }, data })));
    } else {
      await this.ctx.db.campaign.update({ where: { id: c.id }, data });
    }
    return { outcome: "DEFERRED", reason };
  }

  // ───────────────────────────── stage 1: plan ─────────────────────────────

  private async startRound(c: LoadedCampaign): Promise<RoundResult | null> {
    const { ctx } = this;
    const settings = c.settings;
    if (!settings || !c.vault) return { outcome: "SKIPPED", reason: "campaign is not fully configured" };
    const now = ctx.now();

    if (c.pauseRequested) {
      await this.transition(c.state, "PAUSED", "pause requested");
      return { outcome: "SKIPPED", reason: "campaign paused" };
    }
    if (c.state === "COMPLETED") {
      await this.transition("COMPLETED", "READY", "next round");
      return null;
    }
    if (settings.startAt && settings.startAt > now) return { outcome: "SKIPPED", reason: "campaign has not started yet" };
    if (settings.stopAt && settings.stopAt <= now) {
      await this.transition(c.state, "PAUSED", "stop time reached");
      return { outcome: "SKIPPED", reason: "campaign stop time reached" };
    }
    if (c.nextEligibleAt && c.nextEligibleAt > now && this.options.trigger !== "MANUAL") {
      return { outcome: "SKIPPED", reason: "distribution interval has not elapsed" };
    }
    if (settings.stopAfterTotalLamports !== null) {
      const total = await lamportsSpentSince(ctx.db, c.id, new Date(0));
      if (total >= settings.stopAfterTotalLamports) {
        await this.transition(c.state, "PAUSED", "total spend limit reached");
        return { outcome: "SKIPPED", reason: "campaign total spend limit reached" };
      }
    }

    // A coin paired with something other than SOL is bought with that token, not with SOL.
    const pump = await ctx.readPumpState(c.mint);
    if (pump.venue !== "NOT_PUMP" && !pump.quoteIsSol) return this.startPairRound(c, pump);

    const { vault, tokenProgram, vaultAta } = this.keys(c);
    const balance = await ctx.reader.getBalance(vault);
    await ctx.db.campaignVault.update({ where: { campaignId: c.id }, data: { confirmedBalanceLamports: balance, balanceObservedAt: now } });

    const spendable = computeSpendable({
      confirmedBalanceLamports: balance,
      reservedTransactionFeesLamports: 0n,
      accountCreationCostsLamports: 0n,
      pendingReservationsLamports: 0n, // the campaign lock guarantees no other round is in flight
      operationalReserveLamports: ctx.limits.operationalReserveLamports,
    });
    const spentToday = await lamportsSpentSince(ctx.db, c.id, new Date(now.getTime() - 86_400_000));
    const budget = capRoundBudget(spendable.spendableLamports, {
      maxRoundLamports: settings.maxRoundLamports,
      maxDailyLamports: settings.maxDailyLamports,
      spentTodayLamports: spentToday,
      globalMaxRoundLamports: ctx.limits.globalMaxRoundLamports,
      globalMaxDailyLamports: ctx.limits.globalMaxDailyLamports,
    });
    if (budget.budgetLamports < settings.minRoundLamports) {
      const daily = budget.limitedBy === "DAILY_LIMIT" || budget.limitedBy === "GLOBAL_DAILY_LIMIT";
      return this.defer(c, daily ? "DAILY_LIMIT_REACHED" : "BELOW_MINIMUM_BALANCE", !daily);
    }

    const adapter = ctx.adapters.find((a) => a.supports(pump));
    if (!adapter) return this.defer(c, "NO_SUPPORTED_ROUTE", false);

    const accountSize = tokenProgram.equals(TOKEN_2022_PROGRAM_ID) ? 170 : 165;
    const [rent, vaultAtaAccount] = await Promise.all([ctx.reader.getMinimumBalanceForRentExemption(accountSize), ctx.reader.getAccount(vaultAta)]);
    const feePerBatch = estimateFeeLamports(DISTRIBUTION_CU_ESTIMATE, ctx.limits.priorityFeeMicroLamports);
    const feePerRecipient = (feePerBatch + FEE_AMORTISATION - 1n) / FEE_AMORTISATION;
    const swapFeeReserveLamports = estimateFeeLamports(SWAP_CU_ESTIMATE, ctx.limits.maxPriorityFeeMicroLamports) + (vaultAtaAccount ? 0n : rent);

    let eligible: EligibleSet | HolderSet | BurnSnapshot;
    let plan: Extract<RoundPlan, { kind: "EXECUTE" }>;
    if (ctx.recipientMode === "BURN") {
      // Nobody receives anything: what is bought is locked in the vault and burned.
      if (!(await ctx.signer.supports?.("burn"))) return this.defer(c, "SIGNER_NEEDS_UPDATE", false);
      const burnFeeReserve = 2n * estimateFeeLamports(BURN_CU_ESTIMATE, ctx.limits.maxPriorityFeeMicroLamports);
      const purchaseLamports = budget.budgetLamports - swapFeeReserveLamports - burnFeeReserve;
      if (purchaseLamports <= 0n) return this.defer(c, "FEES_EXCEED_BUDGET", false);
      eligible = { mode: "BURN", takenAt: now.toISOString(), candidatesExamined: 0, eligible: [], excluded: {} };
      plan = { kind: "EXECUTE", recipients: 0, purchaseLamports, distributionReserveLamports: burnFeeReserve, swapFeeReserveLamports, valuePerRecipientLamports: 0n, limitedBy: "ELIGIBLE" };
    } else if (ctx.recipientMode === "HOLDERS") {
      // An older signing service would refuse the payout after the tokens were bought. Check first.
      if (!(await ctx.signer.supports?.("planned-amounts"))) return this.defer(c, "SIGNER_NEEDS_UPDATE", false);
      // Everyone holding the token right now, largest first. No sign-up is involved.
      const holders = await buildHolderSet(ctx, { mint: c.mint, tokenProgramId: c.token.tokenProgram, creatorWallet: c.creatorWallet, keep: settings.maxRecipientsPerRound });
      const holderPlan = planHolderRound({
        budgetLamports: budget.budgetLamports,
        minRoundLamports: settings.minRoundLamports,
        holders: holders.holders.map((h) => ({ wallet: h.wallet, balance: BigInt(h.balance), deliveryCostLamports: feePerRecipient + (h.hasTokenAccount ? 0n : rent) })),
        maxRecipients: settings.maxRecipientsPerRound,
        swapFeeReserveLamports,
        maxCostToValueBps: BigInt(settings.maxCostToValueBps),
      });
      if (holderPlan.kind === "DEFER") return this.defer(c, holderPlan.reason, holderPlan.reason === "BELOW_MINIMUM_BALANCE");
      const paid = new Set(holderPlan.holders.map((h) => h.wallet));
      eligible = { ...holders, eligible: holders.eligible.filter((w) => paid.has(w)), holders: holders.holders.filter((h) => paid.has(h.wallet)) };
      plan = {
        kind: "EXECUTE",
        recipients: holderPlan.holders.length,
        purchaseLamports: holderPlan.purchaseLamports,
        distributionReserveLamports: holderPlan.distributionReserveLamports,
        swapFeeReserveLamports,
        valuePerRecipientLamports: holderPlan.purchaseLamports / BigInt(holderPlan.holders.length),
        limitedBy: holderPlan.limitedBy,
      };
    } else {
      eligible = await buildEligibleSet(ctx, {
        id: c.id,
        mint: c.mint,
        tokenProgramId: c.token.tokenProgram,
        rules: { minTransactionCount: settings.minTransactionCount, minWalletAgeDays: settings.minWalletAgeDays, activeWithinDays: settings.activeWithinDays },
      });
      const enrolledPlan = planRound({
        budgetLamports: budget.budgetLamports,
        minRoundLamports: settings.minRoundLamports,
        eligibleCount: eligible.eligible.length,
        maxRecipients: settings.maxRecipientsPerRound,
        minValuePerRecipientLamports: settings.minValuePerRecipientLamports,
        perRecipientCostLamports: rent + feePerRecipient,
        swapFeeReserveLamports,
        maxCostToValueBps: BigInt(settings.maxCostToValueBps),
      });
      if (enrolledPlan.kind === "DEFER") return this.defer(c, enrolledPlan.reason, enrolledPlan.reason === "BELOW_MINIMUM_BALANCE");
      plan = enrolledPlan;
    }

    const round = await ctx.db.$transaction(async (db) => {
      if (c.state === "AWAITING_FUNDS") await transitionCampaign(db, { campaignId: c.id, from: "AWAITING_FUNDS", to: "READY", trigger: "funds available", jobId: this.options.jobId });
      const updated = await db.campaign.update({ where: { id: c.id }, data: { roundCount: { increment: 1 }, lastEvaluatedAt: now, lastDeferReason: null } });
      const created = await db.distributionRound.create({
        data: {
          campaignId: c.id,
          number: updated.roundCount,
          status: "PLANNED",
          trigger: this.options.trigger,
          availableLamports: spendable.spendableLamports,
          budgetLamports: budget.budgetLamports,
          purchaseLamports: plan.purchaseLamports,
          eligibleCount: eligible.eligible.length,
          plannedRecipients: plan.recipients,
          eligibleSnapshot: eligible as unknown as Prisma.InputJsonValue,
          startedAt: now,
        },
      });
      await transitionCampaign(db, { campaignId: c.id, from: "READY", to: "QUOTING", trigger: this.options.trigger, jobId: this.options.jobId, roundId: created.id });
      return created;
    });

    this.freshRoundId = round.id;
    this.plan = plan;
    this.adapter = adapter;
    await ctx.events.publish({ type: "round.started", campaignId: c.id, mint: c.mint, symbol: c.token.symbol, data: { round: round.number, plannedRecipients: plan.recipients } });
    return null;
  }

  // ───────────────────────────── paired coins ─────────────────────────────

  /**
   * Starts a round for a coin paired with something other than SOL. The round spends the pair
   * token the vault holds and has on its books, all of it, on the vault's own coin; SOL only
   * pays the network fees and the rent of token accounts. What follows the purchase (Seal or
   * Fracture, the burn, reconciliation) is the same path every round takes.
   *
   * The per-round and per-day SOL limits do not apply: they are in SOL and the purchase is not.
   * The price-impact and slippage limits apply as they do to a SOL purchase.
   */
  private async startPairRound(c: LoadedCampaign, pump: PumpState): Promise<RoundResult | null> {
    const { ctx } = this;
    const now = ctx.now();
    if (!ctx.pairingEnabled) return this.defer(c, "PAIRING_SWITCHED_OFF", false);
    if (ctx.recipientMode !== "BURN") return this.defer(c, "PAIR_NEEDS_BURN_MODE", false);
    if (!(await ctx.signer.supports?.("pair-tokens")) || !(await ctx.signer.supports?.("burn"))) return this.defer(c, "SIGNER_NEEDS_UPDATE", false);
    const venue = ctx.pairVenues?.find((v) => v.supports(pump));
    if (!pump.quoteMint || !venue) return this.defer(c, "NO_SUPPORTED_ROUTE", false);

    const { vault, tokenProgram, vaultAta } = this.keys(c);
    const quoteMint = new PublicKey(pump.quoteMint);
    const quoteMintAccount = await ctx.reader.getAccount(quoteMint);
    if (!quoteMintAccount || !(quoteMintAccount.owner.equals(TOKEN_PROGRAM_ID) || quoteMintAccount.owner.equals(TOKEN_2022_PROGRAM_ID))) return this.defer(c, "PAIR_TOKEN_NOT_READABLE", false);
    const quoteTokenProgram = quoteMintAccount.owner;

    const balance = await ctx.reader.getBalance(vault);
    await ctx.db.campaignVault.update({ where: { campaignId: c.id }, data: { confirmedBalanceLamports: balance, balanceObservedAt: now } });

    // Only what is both in the vault and on the books is spent: never a token that has not been booked.
    const held = (await readTokenBalances(ctx.reader, quoteMint, quoteTokenProgram, [vault.toBase58()])).get(vault.toBase58()) ?? 0n;
    const booked = await quoteBalance(ctx.db, c.id, quoteMint.toBase58());
    const spend = minBig(held, booked);
    if (spend <= 0n) return this.defer(c, "NO_PAIR_TOKENS_TO_SPEND", true);

    // SOL: the purchase's fee, the vault's own coin account if it is not open yet, two burns'
    // fees, and what the vault must keep to stay a live account.
    const accountSize = tokenProgram.equals(TOKEN_2022_PROGRAM_ID) ? 170 : 165;
    const [rent, vaultAtaAccount, keepAlive] = await Promise.all([ctx.reader.getMinimumBalanceForRentExemption(accountSize), ctx.reader.getAccount(vaultAta), ctx.reader.getMinimumBalanceForRentExemption(0)]);
    const purchaseFee = estimateFeeLamports(SWAP_CU_ESTIMATE, ctx.limits.maxPriorityFeeMicroLamports);
    const burnFeeReserve = 2n * estimateFeeLamports(BURN_CU_ESTIMATE, ctx.limits.maxPriorityFeeMicroLamports);
    const free = balance - burnFeeReserve - keepAlive;
    if (free < purchaseFee + (vaultAtaAccount ? 0n : rent)) return this.defer(c, "PAIR_VAULT_NEEDS_SOL", false);
    // The purchase may also have to open a pair-token account for Pump.fun's fee recipient. Whether
    // it does is seen in the simulation, which is held to this ceiling; the signer has its own.
    const maxLamportsOut = minBig(free, MAX_PAIR_TX_COST_LAMPORTS);

    const snapshot: BurnSnapshot = {
      mode: "BURN",
      takenAt: now.toISOString(),
      candidatesExamined: 0,
      eligible: [],
      excluded: {},
      pair: { quoteMint: quoteMint.toBase58(), quoteTokenProgram: quoteTokenProgram.toBase58(), spend: spend.toString() },
    };
    const round = await ctx.db.$transaction(async (db) => {
      if (c.state === "AWAITING_FUNDS") await transitionCampaign(db, { campaignId: c.id, from: "AWAITING_FUNDS", to: "READY", trigger: "pair tokens available", jobId: this.options.jobId });
      const updated = await db.campaign.update({ where: { id: c.id }, data: { roundCount: { increment: 1 }, lastEvaluatedAt: now, lastDeferReason: null } });
      const created = await db.distributionRound.create({
        data: {
          campaignId: c.id,
          number: updated.roundCount,
          status: "PLANNED",
          trigger: this.options.trigger,
          // SOL figures of this round: what the vault can pay costs with. No SOL goes to the purchase.
          availableLamports: free,
          budgetLamports: maxLamportsOut + burnFeeReserve,
          purchaseLamports: 0n,
          eligibleCount: 0,
          plannedRecipients: 0,
          eligibleSnapshot: snapshot as unknown as Prisma.InputJsonValue,
          startedAt: now,
        },
      });
      await transitionCampaign(db, { campaignId: c.id, from: "READY", to: "QUOTING", trigger: this.options.trigger, jobId: this.options.jobId, roundId: created.id });
      return created;
    });

    this.freshRoundId = round.id;
    this.pairPlan = { venue, quoteMint, quoteTokenProgram, spend, maxLamportsOut };
    await ctx.events.publish({ type: "round.started", campaignId: c.id, mint: c.mint, symbol: c.token.symbol, data: { round: round.number, plannedRecipients: 0 } });
    return null;
  }

  /** The purchase of a pair round. Same order as the SOL purchase: the signature is stored before anything is sent. */
  private async purchasePair(c: LoadedCampaign, round: LoadedRound, plan: PairPlan): Promise<RoundResult | null> {
    const { ctx } = this;
    const settings = c.settings!;
    const { vault, mint, tokenProgram } = this.keys(c);
    const maxSlippageBps = minBig(BigInt(settings.slippageBps), ctx.limits.maxSlippageBps);

    const outcome = await runPairSwap({
      runtime: { reader: ctx.reader, signer: ctx.signer, ...(ctx.sleep ? { sleep: ctx.sleep } : {}) },
      venue: plan.venue,
      request: { vault, mint, tokenProgram, quoteMint: plan.quoteMint, spend: plan.spend, slippageBps: maxSlippageBps, maxPriorityFeeMicroLamports: ctx.limits.maxPriorityFeeMicroLamports, maxComputeUnits: ctx.limits.maxComputeUnits },
      policy: { maxPriceImpactBps: minBig(BigInt(settings.maxPriceImpactBps), ctx.limits.maxPriceImpactBps), maxSlippageBps, maxQuoteAgeMs: ctx.limits.maxQuoteAgeMs },
      keyId: c.vault!.signerKeyId,
      campaignId: c.id,
      roundId: round.id,
      maxLamportsOut: plan.maxLamportsOut,
      now: () => ctx.now().getTime(),
      onQuoted: async (quote) => {
        await ctx.db.swapExecution.create({
          data: {
            campaignId: c.id,
            roundId: round.id,
            adapter: quote.venue,
            // No SOL is spent on this purchase; what it spends is in routeSummary and, once it lands, in the pair-token books.
            inputLamports: 0n,
            expectedOut: bigToDec(quote.expectedOut),
            minOut: bigToDec(quote.minOut),
            priceImpactBps: quote.priceImpactBps === null ? null : Number(quote.priceImpactBps),
            slippageBps: Number(maxSlippageBps),
            quoteFetchedAt: new Date(quote.fetchedAtMs),
            routeSummary: { hops: 1, venues: quote.venue, quoteMint: quote.quoteMint.toBase58(), quoteSpend: quote.spend.toString() },
            status: "QUOTED",
          },
        });
      },
      onSigned: async (signature, lastValidBlockHeight) => {
        await this.transition("QUOTING", "PURCHASING", "purchase signed", async (db) => {
          await db.swapExecution.update({ where: { roundId: round.id }, data: { status: "SUBMITTED", signature } });
          await db.blockchainTransaction.create({
            data: { signature, campaignId: c.id, roundId: round.id, kind: "SWAP", status: "SUBMITTED", lastValidBlockHeight: BigInt(lastValidBlockHeight), submittedAt: ctx.now() },
          });
          await db.distributionRound.update({ where: { id: round.id }, data: { status: "PURCHASING" } });
        }, round.id);
        await ctx.checkpoint?.("purchase:signed");
      },
    });
    await ctx.checkpoint?.("purchase:broadcast");

    if (outcome.status === "REJECTED") return this.resolvePurchase(c, round, { status: "REJECTED", reason: outcome.reason, adapter: plan.venue.name });
    if (outcome.status === "CONFIRMED") return this.resolvePurchase(c, round, { status: "CONFIRMED_PAIR", settlement: outcome.settlement });
    return this.resolvePurchase(c, round, { status: outcome.status, signature: outcome.signature });
  }

  // ───────────────────────────── stage 2: purchase ─────────────────────────────

  private async purchase(c: LoadedCampaign): Promise<RoundResult | null> {
    const { ctx } = this;
    const round = await this.currentRound();

    if (round.id === this.freshRoundId && this.pairPlan) return this.purchasePair(c, round, this.pairPlan);

    if (round.id !== this.freshRoundId || !this.plan || !this.adapter) {
      // A previous worker died while quoting. The signature is persisted in the same
      // transaction that leaves QUOTING, so nothing can have been broadcast.
      await this.transition("QUOTING", "READY", "recovered: interrupted before purchase", async (db) => {
        await db.distributionRound.update({ where: { id: round.id }, data: { status: "FAILED", error: "Interrupted before the purchase was signed; nothing was spent.", completedAt: ctx.now() } });
      }, round.id);
      return null;
    }

    const plan = this.plan;
    const adapter = this.adapter;
    const settings = c.settings!;
    const request = this.swapRequest(c, plan.purchaseLamports);

    const outcome = await runSwap({
      adapter,
      request,
      policy: {
        maxPriceImpactBps: minBig(BigInt(settings.maxPriceImpactBps), ctx.limits.maxPriceImpactBps),
        maxSlippageBps: minBig(BigInt(settings.slippageBps), ctx.limits.maxSlippageBps),
        maxQuoteAgeMs: ctx.limits.maxQuoteAgeMs,
        requirePriceImpact: true,
      },
      keyId: c.vault!.signerKeyId,
      campaignId: c.id,
      roundId: round.id,
      maxLamportsOut: plan.purchaseLamports + plan.swapFeeReserveLamports,
      now: () => ctx.now().getTime(),
      onQuoted: async (quote) => {
        await ctx.db.swapExecution.create({
          data: {
            campaignId: c.id,
            roundId: round.id,
            adapter: quote.quote.adapter,
            inputLamports: quote.quote.inputLamports,
            expectedOut: bigToDec(quote.quote.expectedOut),
            minOut: bigToDec(quote.quote.minOut),
            priceImpactBps: quote.quote.priceImpactBps === null ? null : Number(quote.quote.priceImpactBps),
            slippageBps: Number(quote.quote.slippageBps),
            quoteFetchedAt: new Date(quote.quote.fetchedAtMs),
            routeSummary: quote.routeSummary,
            status: "QUOTED",
          },
        });
      },
      onSigned: async (signature, lastValidBlockHeight) => {
        await this.transition("QUOTING", "PURCHASING", "purchase signed", async (db) => {
          await db.swapExecution.update({ where: { roundId: round.id }, data: { status: "SUBMITTED", signature } });
          await db.blockchainTransaction.create({
            data: { signature, campaignId: c.id, roundId: round.id, kind: "SWAP", status: "SUBMITTED", lastValidBlockHeight: BigInt(lastValidBlockHeight), submittedAt: ctx.now() },
          });
          await db.distributionRound.update({ where: { id: round.id }, data: { status: "PURCHASING" } });
        }, round.id);
        await ctx.checkpoint?.("purchase:signed");
      },
    });
    await ctx.checkpoint?.("purchase:broadcast");

    if (outcome.status === "REJECTED") {
      const detail = [outcome.reason, ...outcome.quoteRejections, ...outcome.violations.map((v) => v.rule)].join("; ");
      return this.resolvePurchase(c, round, { status: "REJECTED", reason: detail, adapter: outcome.quote?.quote.adapter ?? adapter.name });
    }
    if (outcome.status === "CONFIRMED") return this.resolvePurchase(c, round, { status: "CONFIRMED", settlement: outcome.settlement });
    return this.resolvePurchase(c, round, { status: outcome.status, signature: outcome.signature });
  }

  /** A previous worker died after the purchase was signed. Resolve it from the persisted signature. */
  private async recoverPurchase(c: LoadedCampaign): Promise<RoundResult | null> {
    const { ctx } = this;
    const round = await this.currentRound();
    const signature = round.swap?.signature;
    if (!signature) throw new Error(`Round ${round.id} is PURCHASING without a persisted signature`);
    const txRow = await ctx.db.blockchainTransaction.findUniqueOrThrow({ where: { signature } });
    const confirmation = await waitForConfirmation({ reader: ctx.reader, sleep: ctx.sleep, confirmTimeoutMs: 20_000 }, signature, Number(txRow.lastValidBlockHeight ?? 0n));
    if (confirmation === "UNKNOWN") return this.resolvePurchase(c, round, { status: "AMBIGUOUS", signature });
    if (confirmation !== "CONFIRMED") return this.resolvePurchase(c, round, { status: confirmation, signature });
    const pair = (round.eligibleSnapshot as unknown as BurnSnapshot | null)?.pair;
    if (pair) {
      const paid = await reconcilePairSettlement(ctx.reader, signature, { ...this.keys(c), quoteMint: new PublicKey(pair.quoteMint), quoteTokenProgram: new PublicKey(pair.quoteTokenProgram) });
      return this.resolvePurchase(c, round, paid ? { status: "CONFIRMED_PAIR", settlement: paid } : { status: "AMBIGUOUS", signature });
    }
    const settlement = await reconcileSwapSettlement(ctx.reader, signature, this.keys(c));
    return this.resolvePurchase(c, round, settlement ? { status: "CONFIRMED", settlement } : { status: "AMBIGUOUS", signature });
  }

  private async resolvePurchase(c: LoadedCampaign, round: LoadedRound, resolution: PurchaseResolution): Promise<RoundResult | null> {
    const { ctx } = this;
    const now = ctx.now();
    const retryAt = new Date(now.getTime() + c.settings!.intervalSeconds * 1000);

    if (resolution.status === "REJECTED") {
      await this.transition("QUOTING", "READY", "purchase rejected", async (db) => {
        const existing = await db.swapExecution.findUnique({ where: { roundId: round.id } });
        if (existing) await db.swapExecution.update({ where: { roundId: round.id }, data: { status: "REJECTED", rejection: resolution.reason } });
        await db.distributionRound.update({ where: { id: round.id }, data: { status: "FAILED", error: `Purchase rejected: ${resolution.reason}`, completedAt: now } });
        await db.campaign.update({ where: { id: c.id }, data: { nextEligibleAt: retryAt, lastDeferReason: "PURCHASE_REJECTED" } });
      }, round.id);
      return { outcome: "DEFERRED", reason: `purchase rejected: ${resolution.reason}` };
    }

    if (resolution.status === "AMBIGUOUS") {
      await ctx.db.blockchainTransaction.update({ where: { signature: resolution.signature }, data: { status: "AMBIGUOUS" } });
      await ctx.db.swapExecution.update({ where: { roundId: round.id }, data: { status: "AMBIGUOUS" } });
      return { outcome: "PENDING", roundId: round.id, detail: "purchase outcome not yet known; it will be reconciled, not resent" };
    }

    if (resolution.status === "EXPIRED") {
      await this.transition("PURCHASING", "READY", "purchase expired", async (db) => {
        await db.blockchainTransaction.update({ where: { signature: resolution.signature }, data: { status: "EXPIRED" } });
        await db.swapExecution.update({ where: { roundId: round.id }, data: { status: "FAILED", rejection: "blockhash expired before the transaction landed" } });
        await db.distributionRound.update({ where: { id: round.id }, data: { status: "FAILED", error: "Purchase never landed; nothing was spent.", completedAt: now } });
        await db.campaign.update({ where: { id: c.id }, data: { nextEligibleAt: retryAt } });
      }, round.id);
      return { outcome: "DEFERRED", reason: "purchase transaction expired without landing" };
    }

    if (resolution.status === "FAILED") {
      const facts = await ctx.reader.getTransaction(resolution.signature);
      const fee = facts?.feeLamports ?? 0n;
      await this.transition("PURCHASING", "READY", "purchase failed on-chain", async (db) => {
        await appendLedger(db, [{ campaignId: c.id, roundId: round.id, type: "NETWORK_FEE", asset: "SOL", amount: -fee, signature: resolution.signature, idempotencyKey: `fee:${resolution.signature}` }]);
        await db.blockchainTransaction.update({ where: { signature: resolution.signature }, data: { status: "FAILED", feeLamports: fee, error: String(facts?.err ?? "failed") } });
        await db.swapExecution.update({ where: { roundId: round.id }, data: { status: "FAILED", rejection: "transaction failed on-chain" } });
        await db.distributionRound.update({ where: { id: round.id }, data: { status: "FAILED", feesLamports: fee, error: "Purchase transaction failed on-chain; only the network fee was spent.", completedAt: now } });
        await db.campaign.update({ where: { id: c.id }, data: { nextEligibleAt: retryAt } });
      }, round.id);
      return { outcome: "FAILED", roundId: round.id, error: "purchase transaction failed on-chain" };
    }

    if (resolution.status === "CONFIRMED_PAIR") {
      // Paid with the pair token: no SOL went to the purchase. The pair token leaves the pair-token
      // books, the coins enter the token books, and SOL is booked only for the fee and for rent.
      const p = resolution.settlement;
      await this.transition("PURCHASING", "PURCHASE_CONFIRMED", "purchase confirmed", async (db) => {
        await appendLedger(db, [
          { campaignId: c.id, roundId: round.id, type: "SWAP_TOKEN_IN", asset: "TOKEN", amount: p.tokensReceived, signature: p.signature, idempotencyKey: `swap:${p.signature}:token` },
          { campaignId: c.id, roundId: round.id, type: "NETWORK_FEE", asset: "SOL", amount: -p.feeLamports, signature: p.signature, idempotencyKey: `fee:${p.signature}` },
          { campaignId: c.id, roundId: round.id, type: "ACCOUNT_RENT", asset: "SOL", amount: -p.rentLamports, signature: p.signature, idempotencyKey: `rent:${p.signature}`, memo: "token accounts opened by the purchase" },
        ]);
        await appendQuoteLedger(db, [{ campaignId: c.id, roundId: round.id, type: "SWAP_OUT", mint: p.quoteMint, amount: -p.quoteSpent, signature: p.signature, idempotencyKey: `qswap:${p.signature}` }]);
        await db.swapExecution.update({ where: { roundId: round.id }, data: { status: "CONFIRMED", actualOut: bigToDec(p.tokensReceived) } });
        await db.blockchainTransaction.update({
          where: { signature: p.signature },
          data: { status: "CONFIRMED", slot: BigInt(p.slot), blockTime: p.blockTime ? new Date(p.blockTime * 1000) : null, feeLamports: p.feeLamports, confirmedAt: now },
        });
        await db.distributionRound.update({
          where: { id: round.id },
          data: { status: "PURCHASED", solSpentLamports: 0n, tokensPurchased: bigToDec(p.tokensReceived), feesLamports: { increment: p.feeLamports }, rentLamports: { increment: p.rentLamports } },
        });
      }, round.id);
      // No event: the site does not show pair-token amounts yet (see docs/PAIRING.md, step 7).
      await ctx.checkpoint?.("purchase:settled");
      return null;
    }

    if (resolution.status !== "CONFIRMED") throw new Error(`Unhandled purchase resolution ${resolution.status}`);
    const s = resolution.settlement;
    await this.transition("PURCHASING", "PURCHASE_CONFIRMED", "purchase confirmed", async (db) => {
      await appendLedger(db, [
        { campaignId: c.id, roundId: round.id, type: "SWAP_SOL_OUT", asset: "SOL", amount: -s.solSpentLamports, signature: s.signature, idempotencyKey: `swap:${s.signature}:sol` },
        { campaignId: c.id, roundId: round.id, type: "SWAP_TOKEN_IN", asset: "TOKEN", amount: s.tokensReceived, signature: s.signature, idempotencyKey: `swap:${s.signature}:token` },
        { campaignId: c.id, roundId: round.id, type: "NETWORK_FEE", asset: "SOL", amount: -s.feeLamports, signature: s.signature, idempotencyKey: `fee:${s.signature}` },
        { campaignId: c.id, roundId: round.id, type: "ACCOUNT_RENT", asset: "SOL", amount: -s.rentLamports, signature: s.signature, idempotencyKey: `rent:${s.signature}`, memo: "vault token account" },
      ]);
      await db.swapExecution.update({ where: { roundId: round.id }, data: { status: "CONFIRMED", actualOut: bigToDec(s.tokensReceived) } });
      await db.blockchainTransaction.update({
        where: { signature: s.signature },
        data: { status: "CONFIRMED", slot: BigInt(s.slot), blockTime: s.blockTime ? new Date(s.blockTime * 1000) : null, feeLamports: s.feeLamports, confirmedAt: now },
      });
      await db.distributionRound.update({
        where: { id: round.id },
        data: { status: "PURCHASED", solSpentLamports: s.solSpentLamports, tokensPurchased: bigToDec(s.tokensReceived), feesLamports: { increment: s.feeLamports }, rentLamports: { increment: s.rentLamports } },
      });
    }, round.id);
    await ctx.events.publish({ type: "swap.confirmed", campaignId: c.id, mint: c.mint, symbol: c.token.symbol, signature: s.signature, amount: s.solSpentLamports.toString(), amountKind: "LAMPORTS", data: { tokensReceived: s.tokensReceived.toString() } });
    await ctx.checkpoint?.("purchase:settled");
    return null;
  }

  // ───────────────────────────── stage 3: select ─────────────────────────────

  private async select(c: LoadedCampaign): Promise<RoundResult | null> {
    const { ctx } = this;
    const round = await this.currentRound();
    const existing = await ctx.db.distributionRecipient.count({ where: { roundId: round.id } });
    if (existing > 0) {
      await this.transition("SELECTING_RECIPIENTS", "DISTRIBUTING", "resume distribution", undefined, round.id);
      return null;
    }

    const snapshot = round.eligibleSnapshot as unknown as EligibleSet | HolderSet | BurnSnapshot | null;
    const { vault, mint, tokenProgram } = this.keys(c);
    const available = (await readTokenBalances(ctx.reader, mint, tokenProgram, [vault.toBase58()])).get(vault.toBase58()) ?? 0n;
    if (snapshot && "mode" in snapshot && snapshot.mode === "BURN") return this.decideFreeze(c, round, snapshot, available);
    if (snapshot && "mode" in snapshot && snapshot.mode === "HOLDERS") return this.selectHolders(c, round, snapshot, available);

    // Consent is re-checked at selection time: anyone who opted out since the snapshot is dropped.
    const stillConsenting = snapshot?.eligible.length
      ? new Set((await ctx.db.walletConsent.findMany({ where: { walletAddress: { in: snapshot.eligible }, status: "ACTIVE", expiresAt: { gt: ctx.now() } }, select: { walletAddress: true } })).map((r) => r.walletAddress))
      : new Set<string>();
    const pool = (snapshot?.eligible ?? []).filter((w) => stillConsenting.has(w));
    const count = Math.min(round.plannedRecipients, pool.length);

    if (count === 0 || available === 0n || !round.swap?.signature) {
      await this.transition("SELECTING_RECIPIENTS", "RECONCILING", "nothing to distribute", async (db) => {
        await db.distributionRound.update({ where: { id: round.id }, data: { plannedRecipients: 0, deferReason: "No eligible recipient at selection time; purchased tokens carry over." } });
      }, round.id);
      return null;
    }

    const selection = selectRecipients({ campaignId: c.id, roundId: round.id, entropy: round.swap.signature, eligibleWallets: pool, count });
    const allocation = allocateTokens(available, selection.selected.length);

    await this.transition("SELECTING_RECIPIENTS", "DISTRIBUTING", "recipients selected", async (db) => {
      // An enrolled wallet receives at most once per campaign. The eligible set already left out
      // earlier recipients and this is a second look inside the transaction; the database's
      // unique index on (campaignId, wallet) is the final guard against double allocation.
      const earlier = new Set((await db.distributionRecipient.findMany({ where: { campaignId: c.id, wallet: { in: selection.selected } }, select: { wallet: true } })).map((r) => r.wallet));
      const inserted = await db.distributionRecipient.createMany({
        data: selection.selected.filter((wallet) => !earlier.has(wallet)).map((wallet) => ({ campaignId: c.id, roundId: round.id, wallet, amount: bigToDec(allocation.amountPerRecipient) })),
        skipDuplicates: true,
      });
      await db.distributionRound.update({
        where: { id: round.id },
        data: {
          status: "DISTRIBUTING",
          plannedRecipients: inserted.count,
          amountPerRecipient: bigToDec(allocation.amountPerRecipient),
          selectionAlgorithm: selection.algorithm,
          selectionSeed: selection.seed,
          eligibleSetHash: selection.eligibleSetHash,
          eligibleSnapshot: { ...(snapshot as object), eligibleAtSelection: pool } as Prisma.InputJsonValue,
        },
      });
    }, round.id);
    return null;
  }

  /**
   * Holder rounds: every holder in the snapshot is paid in proportion to the balance recorded
   * in that snapshot (taken before the purchase, so the purchase itself cannot shift shares).
   * There is no random draw. Wallets that opted out since the snapshot are dropped.
   */
  private async selectHolders(c: LoadedCampaign, round: LoadedRound, snapshot: HolderSet, available: bigint): Promise<RoundResult | null> {
    const { ctx } = this;
    const optedOut = await optedOutWallets(ctx, snapshot.holders.map((h) => h.wallet));
    const pool = snapshot.holders.filter((h) => !optedOut.has(h.wallet) && BigInt(h.balance) > 0n);

    const shares = pool.length > 0 && available > 0n ? allocateProRata(available, pool.map((h) => BigInt(h.balance))) : null;
    const paid = shares ? pool.map((h, index) => ({ wallet: h.wallet, amount: shares.amounts[index]! })).filter((r) => r.amount > 0n) : [];

    if (paid.length === 0 || !round.swap?.signature) {
      await this.transition("SELECTING_RECIPIENTS", "RECONCILING", "nothing to distribute", async (db) => {
        await db.distributionRound.update({ where: { id: round.id }, data: { plannedRecipients: 0, deferReason: "No holder to pay at selection time; purchased tokens carry over." } });
      }, round.id);
      return null;
    }

    const eligibleSetHash = createHash("sha256").update(pool.map((h) => `${h.wallet}:${h.balance}`).join("\n")).digest("hex");
    await this.transition("SELECTING_RECIPIENTS", "DISTRIBUTING", "holders allocated", async (db) => {
      // Written as "repeatable": the same wallet may be paid again next round, but the unique
      // index on (roundId, wallet) still makes a second row in this round impossible.
      let inserted = 0;
      for (let i = 0; i < paid.length; i += 1_000) {
        const values = paid.slice(i, i + 1_000).map((r) => Prisma.sql`(${`hr_${randomUUID()}`}, ${c.id}, ${round.id}, ${r.wallet}, ${r.amount.toString()}::numeric, true, NOW())`);
        inserted += await db.$executeRaw(Prisma.sql`INSERT INTO "DistributionRecipient" ("id", "campaignId", "roundId", "wallet", "amount", "repeatable", "updatedAt") VALUES ${Prisma.join(values)} ON CONFLICT DO NOTHING`);
      }
      await db.distributionRound.update({
        where: { id: round.id },
        data: {
          status: "DISTRIBUTING",
          plannedRecipients: inserted,
          // Holders are paid different amounts; each recipient row carries its own.
          amountPerRecipient: null,
          selectionAlgorithm: HOLDER_ALGORITHM,
          selectionSeed: null,
          eligibleSetHash,
          eligibleSnapshot: { ...(snapshot as object), eligibleAtSelection: pool.map((h) => h.wallet) } as Prisma.InputJsonValue,
        },
      });
    }, round.id);
    return null;
  }

  /**
   * Burn rounds, step one: Seal or Fracture. The line is the price the vault paid at its
   * previous purchase. At or above it (or on the first purchase) the block is sealed: everything
   * locked in the vault is burned. Below it the block fractures: half of what was just bought
   * is burned, the rest stays locked in the vault until the next Seal.
   *
   * Prices are compared as fractions (lamports spent / tokens received) with integers only.
   */
  private async decideFreeze(c: LoadedCampaign, round: LoadedRound, snapshot: BurnSnapshot, available: bigint): Promise<RoundResult | null> {
    const { ctx } = this;
    const bought = decToBig(round.tokensPurchased) ?? 0n;
    // What this purchase cost and what the previous one cost, in the same unit: lamports for a
    // SOL-paired coin, the pair token's base units for a paired one. A coin's pair never changes.
    let spent: bigint;
    let line: { round: number; lamports: bigint; tokens: bigint } | null;
    if (snapshot.pair) {
      const mint = snapshot.pair.quoteMint;
      const [mine] = await ctx.db.$queryRaw<Array<{ spent: string | null }>>(
        Prisma.sql`SELECT SUM(-"amount")::text AS spent FROM "QuoteLedgerEntry" WHERE "roundId" = ${round.id} AND "type" = 'SWAP_OUT' AND "mint" = ${mint}`,
      );
      spent = BigInt(mine?.spent ?? "0");
      const [before] = await ctx.db.$queryRaw<Array<{ number: number; spent: string; tokens: string }>>(
        Prisma.sql`SELECT r."number", SUM(-q."amount")::text AS spent, r."tokensPurchased"::text AS tokens
                   FROM "DistributionRound" r JOIN "QuoteLedgerEntry" q ON q."roundId" = r."id" AND q."type" = 'SWAP_OUT' AND q."mint" = ${mint}
                   WHERE r."campaignId" = ${c.id} AND r."number" < ${round.number} AND r."status"::text = 'COMPLETED' AND r."tokensPurchased" > 0
                   GROUP BY r."id" HAVING SUM(-q."amount") > 0 ORDER BY r."number" DESC LIMIT 1`,
      );
      line = before ? { round: before.number, lamports: BigInt(before.spent), tokens: BigInt(before.tokens) } : null;
    } else {
      spent = round.solSpentLamports ?? 0n;
      const previous = await ctx.db.distributionRound.findFirst({
        where: { campaignId: c.id, number: { lt: round.number }, status: "COMPLETED", tokensPurchased: { gt: 0 }, solSpentLamports: { gt: 0n } },
        orderBy: { number: "desc" },
        select: { number: true, solSpentLamports: true, tokensPurchased: true },
      });
      line = previous ? { round: previous.number, lamports: previous.solSpentLamports!, tokens: decToBig(previous.tokensPurchased)! } : null;
    }
    // price now >= line  <=>  spent / bought >= line.lamports / line.tokens
    const sealed = !line || spent * line.tokens >= line.lamports * bought;
    const burnAmount = minBig(available, sealed ? available : bought / 2n);

    const decision = {
      ...snapshot,
      decision: sealed ? "SEAL" : "FRACTURE",
      ...(snapshot.pair
        ? { pairLine: line ? { round: line.round, quote: line.lamports.toString(), tokens: line.tokens.toString() } : null, pairPrice: { quote: spent.toString(), tokens: bought.toString() } }
        : { line: line ? { round: line.round, lamports: line.lamports.toString(), tokens: line.tokens.toString() } : null, price: { lamports: spent.toString(), tokens: bought.toString() } }),
      lockedBefore: available.toString(),
      burnAmount: burnAmount.toString(),
    } satisfies BurnSnapshot;
    const nothing = burnAmount <= 0n || !round.swap?.signature;
    await this.transition("SELECTING_RECIPIENTS", nothing ? "RECONCILING" : "DISTRIBUTING", nothing ? "nothing to burn" : sealed ? "block sealed" : "block fractured", async (db) => {
      await db.distributionRound.update({
        where: { id: round.id },
        data: { ...(nothing ? {} : { status: "DISTRIBUTING" }), plannedRecipients: 0, amountPerRecipient: null, selectionAlgorithm: sealed ? SEAL_ALGORITHM : FRACTURE_ALGORITHM, selectionSeed: null, eligibleSnapshot: decision as unknown as Prisma.InputJsonValue },
      });
    }, round.id);
    return null;
  }

  /** Burn rounds, step two: destroy the decided amount, exactly once. */
  private async freeze(c: LoadedCampaign, round: LoadedRound): Promise<RoundResult | null> {
    const { ctx } = this;
    const snapshot = round.eligibleSnapshot as unknown as BurnSnapshot;
    const amount = BigInt(snapshot.burnAmount ?? "0");
    const { vault, mint, tokenProgram } = this.keys(c);
    const toReconciling = async (note: string | null) => {
      await this.transition("DISTRIBUTING", "RECONCILING", note ? "burn not completed" : "burn confirmed", async (db) => {
        await db.distributionRound.update({ where: { id: round.id }, data: { status: "RECONCILING", ...(note ? { deferReason: note.slice(0, 500) } : {}) } });
      }, round.id);
      return null;
    };

    // Anything already signed for this round is resolved from its signature before anything new is sent.
    const earlier = await ctx.db.$queryRaw<Array<{ signature: string; status: string; lastValidBlockHeight: bigint | null }>>(
      Prisma.sql`SELECT "signature", "status"::text AS status, "lastValidBlockHeight" FROM "BlockchainTransaction" WHERE "roundId" = ${round.id} AND "kind"::text = 'BURN' ORDER BY "createdAt" ASC`,
    );
    if (earlier.some((row) => row.status === "CONFIRMED")) return toReconciling(null);
    for (const row of earlier.filter((r) => r.status === "SUBMITTED" || r.status === "AMBIGUOUS")) {
      const outcome = await waitForConfirmation({ reader: ctx.reader, sleep: ctx.sleep, confirmTimeoutMs: 20_000 }, row.signature, Number(row.lastValidBlockHeight ?? 0n));
      const settled = await this.settleBurn(c, round, amount, row.signature, outcome);
      if (settled === "BURNED") return toReconciling(null);
      if (settled === "FAILED") return toReconciling("The burn failed on-chain; the tokens stay locked in the vault and are burned at the next Seal.");
      if (settled !== "RETRY") return settled;
    }
    if (amount <= 0n) return toReconciling(null);

    const send = () =>
      sendBurn({
      runtime: { reader: ctx.reader, signer: ctx.signer, sleep: ctx.sleep },
      params: { vault, mint, tokenProgram, decimals: c.token.decimals, amount, computeUnitPriceMicroLamports: ctx.limits.priorityFeeMicroLamports, maxPriorityFeeMicroLamports: ctx.limits.maxPriorityFeeMicroLamports, maxComputeUnits: ctx.limits.maxComputeUnits },
      keyId: c.vault!.signerKeyId,
      campaignId: c.id,
      roundId: round.id,
      onSigned: async ({ signature, lastValidBlockHeight }) => {
        await ctx.db.$executeRaw(
          Prisma.sql`INSERT INTO "BlockchainTransaction" ("id", "signature", "campaignId", "roundId", "kind", "status", "lastValidBlockHeight", "submittedAt", "updatedAt") VALUES (${`bn_${randomUUID()}`}, ${signature}, ${c.id}, ${round.id}, 'BURN'::"TxKind", 'SUBMITTED'::"TxStatus", ${BigInt(lastValidBlockHeight)}, ${ctx.now()}, ${ctx.now()})`,
        );
        await ctx.checkpoint?.("burn:signed");
      },
    });
    // The signer checks what a burn costs the vault by reading the balance and then simulating,
    // two separate reads. When the vault's balance moves between them (the purchase settling, or
    // another coin's fee share arriving in the Central Igloo's vault), the burn looks costly when
    // it is not, and the signer refuses. Nothing was signed, so asking again a few seconds later,
    // with a fresh transaction, is safe. A refusal that persists still stops the coin, as before.
    let sent = await send();
    for (let attempt = 1; attempt < BURN_SIGN_ATTEMPTS && sent.status === "SIGNING_REJECTED" && sent.error.includes(BURN_COST_REFUSAL); attempt++) {
      ctx.logger.warn({ campaignId: c.id, roundId: round.id, attempt }, "burn refused on cost while the vault balance was moving; asking again");
      await (ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(BURN_SIGN_RETRY_MS);
      sent = await send();
    }
    await ctx.checkpoint?.("burn:broadcast");
    if (sent.status === "SIGNING_REJECTED") {
      await this.transition("DISTRIBUTING", "FAILED", "signer rejected burn", async (db) => {
        await db.distributionRound.update({ where: { id: round.id }, data: { status: "FAILED", error: `Signer rejected the burn: ${sent.error}` } });
        await writeAudit(db, { action: "SIGNER_REJECTED_BURN", targetType: "DistributionRound", targetId: round.id, after: { error: sent.error } });
      }, round.id, sent.error);
      return { outcome: "FAILED", roundId: round.id, error: sent.error };
    }
    if (sent.status === "SIMULATION_FAILED") return toReconciling(`The burn could not be simulated (${sent.error}); the tokens stay locked in the vault.`);
    const settled = await this.settleBurn(c, round, amount, sent.signature, sent.status);
    if (settled === "BURNED") return toReconciling(null);
    if (settled === "FAILED") return toReconciling("The burn failed on-chain; the tokens stay locked in the vault and are burned at the next Seal.");
    if (settled === "RETRY") return { outcome: "PENDING", roundId: round.id, detail: "the burn expired before it landed; it is rebuilt on the next run" };
    return settled;
  }

  /** Books a burn from the landed transaction itself. */
  private async settleBurn(c: LoadedCampaign, round: LoadedRound, amount: bigint, signature: string, outcome: "CONFIRMED" | "FAILED" | "EXPIRED" | "UNKNOWN"): Promise<"BURNED" | "FAILED" | "RETRY" | RoundResult> {
    const { ctx } = this;
    const mark = (data: Prisma.BlockchainTransactionUpdateManyMutationInput) => ctx.db.blockchainTransaction.updateMany({ where: { signature }, data });
    if (outcome === "UNKNOWN") {
      await mark({ status: "AMBIGUOUS" });
      return { outcome: "PENDING", roundId: round.id, detail: "the burn is unconfirmed; it will be reconciled, not resent" };
    }
    if (outcome === "EXPIRED") {
      // The blockhash expired and the signature never appeared: nothing was burned, nothing was paid.
      await mark({ status: "EXPIRED" });
      return "RETRY";
    }
    const facts = await ctx.reader.getTransaction(signature);
    if (!facts) {
      await mark({ status: "AMBIGUOUS" });
      return { outcome: "PENDING", roundId: round.id, detail: "the confirmed burn is not yet readable from RPC" };
    }
    const now = ctx.now();
    const blockTime = facts.blockTime ? new Date(facts.blockTime * 1000) : now;
    const fee = facts.feeLamports;
    if (outcome === "FAILED" || facts.err) {
      await ctx.db.$transaction(async (db) => {
        await appendLedger(db, [{ campaignId: c.id, roundId: round.id, type: "NETWORK_FEE", asset: "SOL", amount: -fee, signature, idempotencyKey: `fee:${signature}` }]);
        await db.blockchainTransaction.updateMany({ where: { signature }, data: { status: "FAILED", slot: BigInt(facts.slot), blockTime, feeLamports: fee, error: String(JSON.stringify(facts.err)).slice(0, 500) } });
        await db.distributionRound.update({ where: { id: round.id }, data: { feesLamports: { increment: fee } } });
      });
      return "FAILED";
    }
    // What left the vault's token account in this transaction is what was burned.
    const { vault, mint, tokenProgram } = this.keys(c);
    const vaultAta = getAssociatedTokenAddressSync(mint, vault, true, tokenProgram).toBase58();
    const pre = facts.preTokenBalances.find((b) => b.account === vaultAta)?.amount ?? 0n;
    const post = facts.postTokenBalances.find((b) => b.account === vaultAta)?.amount ?? 0n;
    const burned = pre - post;
    if (burned !== amount) throw new Error(`Burn ${signature} destroyed ${burned} tokens, not the planned ${amount}`);
    await ctx.db.$transaction(async (db) => {
      await appendTokenBurn(db, { campaignId: c.id, roundId: round.id, amount: burned, signature });
      await appendLedger(db, [{ campaignId: c.id, roundId: round.id, type: "NETWORK_FEE", asset: "SOL", amount: -fee, signature, idempotencyKey: `fee:${signature}` }]);
      const updated = await db.blockchainTransaction.updateMany({ where: { signature, status: { not: "CONFIRMED" } }, data: { status: "CONFIRMED", slot: BigInt(facts.slot), blockTime, feeLamports: fee, confirmedAt: now } });
      if (updated.count > 0) await db.distributionRound.update({ where: { id: round.id }, data: { feesLamports: { increment: fee } } });
    });
    await ctx.events.publish({ type: "burn.confirmed", campaignId: c.id, mint: c.mint, symbol: c.token.symbol, signature, amount: burned.toString(), amountKind: "TOKEN_BASE_UNITS", data: { round: round.number, decision: round.selectionAlgorithm === SEAL_ALGORITHM ? "SEAL" : "FRACTURE" } });
    await ctx.checkpoint?.("burn:settled");
    return "BURNED";
  }

  // ───────────────────────────── stage 4: distribute ─────────────────────────────

  private async distribute(c: LoadedCampaign): Promise<RoundResult | null> {
    const { ctx } = this;
    const round = await this.currentRound();
    if (round.selectionAlgorithm === SEAL_ALGORITHM || round.selectionAlgorithm === FRACTURE_ALGORITHM) return this.freeze(c, round);
    let params: DistributionParams;
    if (round.selectionAlgorithm === HOLDER_ALGORITHM) {
      const rows = await ctx.db.distributionRecipient.findMany({ where: { roundId: round.id }, select: { wallet: true, amount: true } });
      const amounts = new Map(rows.map((r) => [r.wallet, decToBig(r.amount)]));
      if (amounts.size === 0) {
        await this.transition("DISTRIBUTING", "RECONCILING", "no allocation", undefined, round.id);
        return null;
      }
      params = { ...this.distributionParams(c, 0n), amounts };
    } else {
      const amount = decToBig(round.amountPerRecipient);
      if (!amount) {
        await this.transition("DISTRIBUTING", "RECONCILING", "no allocation", undefined, round.id);
        return null;
      }
      params = this.distributionParams(c, amount);
    }

    // 1. Anything already signed must be resolved from its signature before sending more.
    const submitted = await ctx.db.distributionRecipient.findMany({ where: { roundId: round.id, status: "SUBMITTED" } });
    const bySignature = new Map<string, string[]>();
    for (const r of submitted) if (r.signature) bySignature.set(r.signature, [...(bySignature.get(r.signature) ?? []), r.wallet]);
    for (const [signature, wallets] of bySignature) {
      const txRow = await ctx.db.blockchainTransaction.findUniqueOrThrow({ where: { signature } });
      const outcome = await waitForConfirmation({ reader: ctx.reader, sleep: ctx.sleep, confirmTimeoutMs: 20_000 }, signature, Number(txRow.lastValidBlockHeight ?? 0n));
      const pending = await this.applyBatchOutcome(c, round, params, wallets, outcome, signature);
      if (pending) return pending;
    }

    // 2. Send what is still unsent, one batch at a time.
    for (;;) {
      const remaining = (await ctx.db.distributionRecipient.findMany({ where: { roundId: round.id, status: "SELECTED" }, orderBy: { id: "asc" }, select: { wallet: true } })).map((r) => r.wallet);
      if (remaining.length === 0) break;
      const first = remaining[0]!;
      const batch = this.isolate.has(first) ? [first] : packBatches(params, remaining.filter((w) => !this.isolate.has(w)))[0]!;
      const batchIndex = await ctx.db.blockchainTransaction.count({ where: { roundId: round.id, kind: "DISTRIBUTION_BATCH" } });

      const outcome = await sendDistributionBatch({
        runtime: { reader: ctx.reader, signer: ctx.signer, sleep: ctx.sleep },
        params,
        recipients: batch,
        keyId: c.vault!.signerKeyId,
        campaignId: c.id,
        roundId: round.id,
        onSigned: async ({ signature, lastValidBlockHeight }) => {
          await ctx.db.$transaction(async (db) => {
            await db.blockchainTransaction.create({
              data: { signature, campaignId: c.id, roundId: round.id, kind: "DISTRIBUTION_BATCH", status: "SUBMITTED", batchIndex, lastValidBlockHeight: BigInt(lastValidBlockHeight), submittedAt: ctx.now() },
            });
            await db.distributionRecipient.updateMany({ where: { roundId: round.id, wallet: { in: batch }, status: "SELECTED" }, data: { status: "SUBMITTED", signature, batchIndex } });
          });
          await ctx.checkpoint?.("distribution:signed");
        },
      });
      await ctx.checkpoint?.("distribution:broadcast");

      if (outcome.status === "SIGNING_REJECTED") {
        await this.transition("DISTRIBUTING", "FAILED", "signer rejected distribution", async (db) => {
          await db.distributionRound.update({ where: { id: round.id }, data: { status: "FAILED", error: `Signer rejected a distribution batch: ${outcome.error}` } });
          await writeAudit(db, { action: "SIGNER_REJECTED_DISTRIBUTION", targetType: "DistributionRound", targetId: round.id, after: { error: outcome.error } });
        }, round.id, outcome.error);
        return { outcome: "FAILED", roundId: round.id, error: outcome.error };
      }
      if (outcome.status === "SIMULATION_FAILED") {
        await this.failOrIsolate(round, batch, `simulation failed: ${outcome.error}`);
        continue;
      }
      const pending = await this.applyBatchOutcome(c, round, params, batch, outcome.status, outcome.signature);
      if (pending) return pending;
    }

    await this.transition("DISTRIBUTING", "RECONCILING", "all batches resolved", async (db) => {
      await db.distributionRound.update({ where: { id: round.id }, data: { status: "RECONCILING" } });
    }, round.id);
    return null;
  }

  /** Marks a batch that cannot be delivered: split it up, or fail the single recipient. */
  private async failOrIsolate(round: LoadedRound, wallets: string[], reason: string): Promise<void> {
    if (wallets.length > 1) {
      for (const wallet of wallets) this.isolate.add(wallet);
      await this.ctx.db.distributionRecipient.updateMany({ where: { roundId: round.id, wallet: { in: wallets } }, data: { status: "SELECTED", signature: null, batchIndex: null } });
      return;
    }
    await this.ctx.db.distributionRecipient.updateMany({ where: { roundId: round.id, wallet: { in: wallets } }, data: { status: "FAILED", failure: reason.slice(0, 500) } });
  }

  private async applyBatchOutcome(c: LoadedCampaign, round: LoadedRound, params: DistributionParams, wallets: string[], outcome: "CONFIRMED" | "FAILED" | "EXPIRED" | "UNKNOWN", signature: string): Promise<RoundResult | null> {
    const { ctx } = this;
    if (outcome === "UNKNOWN") {
      await ctx.db.blockchainTransaction.update({ where: { signature }, data: { status: "AMBIGUOUS" } });
      return { outcome: "PENDING", roundId: round.id, detail: "a distribution batch is unconfirmed; it will be reconciled, not resent" };
    }
    if (outcome === "EXPIRED") {
      // Definitely dead: the blockhash expired and the signature never appeared. Safe to rebuild.
      await ctx.db.$transaction(async (db) => {
        await db.blockchainTransaction.update({ where: { signature }, data: { status: "EXPIRED" } });
        await db.distributionRecipient.updateMany({ where: { roundId: round.id, signature, status: "SUBMITTED" }, data: { status: "SELECTED", signature: null, batchIndex: null } });
      });
      if (++this.expiredBatches > MAX_EXPIRED_BATCHES) {
        return { outcome: "PENDING", roundId: round.id, detail: "distribution batches keep expiring; will retry on the next run" };
      }
      return null;
    }

    const facts = await ctx.reader.getTransaction(signature);
    if (!facts) {
      await ctx.db.blockchainTransaction.update({ where: { signature }, data: { status: "AMBIGUOUS" } });
      return { outcome: "PENDING", roundId: round.id, detail: "confirmed batch not yet readable from RPC" };
    }
    const vaultIndex = facts.accountKeys.indexOf(params.vault.toBase58());
    const lamportsOut = vaultIndex === -1 ? 0n : (facts.preBalances[vaultIndex] ?? 0n) - (facts.postBalances[vaultIndex] ?? 0n);
    const rent = lamportsOut > facts.feeLamports ? lamportsOut - facts.feeLamports : 0n;
    const now = ctx.now();
    const blockTime = facts.blockTime ? new Date(facts.blockTime * 1000) : now;

    if (outcome === "FAILED" || facts.err) {
      await ctx.db.$transaction(async (db) => {
        await appendLedger(db, [{ campaignId: c.id, roundId: round.id, type: "NETWORK_FEE", asset: "SOL", amount: -facts.feeLamports, signature, idempotencyKey: `fee:${signature}` }]);
        await db.blockchainTransaction.update({ where: { signature }, data: { status: "FAILED", feeLamports: facts.feeLamports, slot: BigInt(facts.slot), error: String(facts.err) } });
        await db.distributionRound.update({ where: { id: round.id }, data: { feesLamports: { increment: facts.feeLamports } } });
      });
      await this.failOrIsolate(round, wallets, `transaction failed on-chain: ${String(facts.err)}`);
      return null;
    }

    // Verify every recipient from the landed transaction's own token balances.
    const delivered: string[] = [];
    const postBalances = new Map<string, bigint>();
    for (const wallet of wallets) {
      const ata = getAssociatedTokenAddressSync(params.mint, new PublicKey(wallet), false, params.tokenProgram).toBase58();
      const pre = facts.preTokenBalances.find((b) => b.account === ata)?.amount ?? 0n;
      const post = facts.postTokenBalances.find((b) => b.account === ata)?.amount ?? 0n;
      if (post - pre === amountFor(params, wallet)) {
        delivered.push(wallet);
        postBalances.set(wallet, post);
      }
    }
    const tokensOut = delivered.reduce((sum, wallet) => sum + amountFor(params, wallet), 0n);

    await ctx.db.$transaction(async (db) => {
      await appendLedger(db, [
        { campaignId: c.id, roundId: round.id, type: "DISTRIBUTION_TOKEN_OUT", asset: "TOKEN", amount: -tokensOut, signature, idempotencyKey: `distribution:${signature}`, memo: `${delivered.length} recipients` },
        { campaignId: c.id, roundId: round.id, type: "NETWORK_FEE", asset: "SOL", amount: -facts.feeLamports, signature, idempotencyKey: `fee:${signature}` },
        { campaignId: c.id, roundId: round.id, type: "ACCOUNT_RENT", asset: "SOL", amount: -rent, signature, idempotencyKey: `rent:${signature}`, memo: "recipient token accounts" },
      ]);
      const updated = await db.distributionRecipient.updateMany({ where: { roundId: round.id, wallet: { in: delivered }, status: "SUBMITTED", signature }, data: { status: "CONFIRMED", confirmedAt: blockTime } });
      await db.blockchainTransaction.update({ where: { signature }, data: { status: "CONFIRMED", slot: BigInt(facts.slot), blockTime, feeLamports: facts.feeLamports, confirmedAt: now } });
      // `updated.count` is zero when this batch was already settled by an earlier run: counters stay untouched.
      if (updated.count > 0) {
        await db.distributionRound.update({
          where: { id: round.id },
          data: { confirmedRecipients: { increment: updated.count }, tokensDistributed: { increment: bigToDec(params.amounts ? tokensOut : params.amountPerRecipient * BigInt(updated.count)) }, feesLamports: { increment: facts.feeLamports }, rentLamports: { increment: rent } },
        });
        await db.tokenBalanceSnapshot.createMany({ data: delivered.map((wallet) => ({ mint: c.mint, wallet, balance: bigToDec(postBalances.get(wallet) ?? 0n), slot: BigInt(facts.slot), observedAt: blockTime })) });
      }
    });
    const undelivered = wallets.filter((w) => !delivered.includes(w));
    if (undelivered.length) await this.failOrIsolate(round, undelivered, "transfer not observed in the confirmed transaction");

    await ctx.events.publish({ type: "distribution.confirmed", campaignId: c.id, mint: c.mint, symbol: c.token.symbol, signature, amount: tokensOut.toString(), amountKind: "TOKEN_BASE_UNITS", data: { recipients: delivered.length, round: round.number } });
    await ctx.checkpoint?.("distribution:settled");
    return null;
  }

  // ───────────────────────────── stage 5: reconcile ─────────────────────────────

  private async reconcile(c: LoadedCampaign): Promise<RoundResult | null> {
    const { ctx } = this;
    const round = await this.currentRound();
    const now = ctx.now();

    // A purchase whose outcome was ambiguous re-enters here; resolve it first.
    if (round.swap && (round.swap.status === "SUBMITTED" || round.swap.status === "AMBIGUOUS")) {
      throw new Error(`Round ${round.id} reached RECONCILING with an unresolved purchase`);
    }

    const unresolved = await ctx.db.distributionRecipient.count({ where: { roundId: round.id, status: { in: ["SELECTED", "SUBMITTED"] } } });
    if (unresolved > 0) {
      await this.transition("RECONCILING", "DISTRIBUTING", "unresolved recipients", undefined, round.id);
      return null;
    }

    // Recipients that could not be paid received nothing; release them so a later round may select them.
    const failed = await ctx.db.distributionRecipient.findMany({ where: { roundId: round.id, status: "FAILED" } });
    const { vault, mint, tokenProgram } = this.keys(c);
    const [lamports, tokenBalances, book] = await Promise.all([
      ctx.reader.getBalance(vault),
      readTokenBalances(ctx.reader, mint, tokenProgram, [vault.toBase58()]),
      ledgerBalance(ctx.db, c.id),
    ]);
    const tokens = tokenBalances.get(vault.toBase58()) ?? 0n;

    // On-chain may exceed the books (a deposit not ingested yet, an unsolicited token transfer).
    // It must never be LESS than the books: that would mean funds left without a ledger entry.
    const problems: string[] = [];
    if (lamports < book.sol) problems.push(`vault holds ${lamports} lamports but the ledger expects at least ${book.sol}`);
    if (tokens < book.token) problems.push(`vault holds ${tokens} token units but the ledger expects at least ${book.token}`);
    // A pair round also answers for the pair token: the vault must hold at least what its books say.
    const pair = (round.eligibleSnapshot as unknown as BurnSnapshot | null)?.pair;
    if (pair) {
      const [heldPair, bookedPair] = await Promise.all([
        readTokenBalances(ctx.reader, new PublicKey(pair.quoteMint), new PublicKey(pair.quoteTokenProgram), [vault.toBase58()]).then((m) => m.get(vault.toBase58()) ?? 0n),
        quoteBalance(ctx.db, c.id, pair.quoteMint),
      ]);
      if (heldPair < bookedPair) problems.push(`vault holds ${heldPair} units of pair token ${pair.quoteMint} but its books expect at least ${bookedPair}`);
    }

    if (problems.length) {
      const error = `Reconciliation discrepancy: ${problems.join("; ")}`;
      await this.transition("RECONCILING", "FAILED", "reconciliation discrepancy", async (db) => {
        await db.distributionRound.update({ where: { id: round.id }, data: { status: "FAILED", error, completedAt: now } });
        await writeAudit(db, { action: "RECONCILIATION_DISCREPANCY", targetType: "Campaign", targetId: c.id, after: { roundId: round.id, problems } });
      }, round.id, error);
      ctx.logger.error({ campaignId: c.id, roundId: round.id, problems }, "reconciliation discrepancy");
      return { outcome: "FAILED", roundId: round.id, error };
    }

    const confirmed = await ctx.db.distributionRecipient.count({ where: { roundId: round.id, status: "CONFIRMED" } });
    await this.transition("RECONCILING", "COMPLETED", "round reconciled", async (db) => {
      if (failed.length) await db.distributionRecipient.deleteMany({ where: { roundId: round.id, status: "FAILED" } });
      await db.distributionRound.update({
        where: { id: round.id },
        data: {
          status: "COMPLETED",
          completedAt: now,
          error: failed.length ? `${failed.length} recipient(s) could not be paid and were released: ${failed.map((f) => `${f.wallet} (${f.failure ?? "unknown"})`).join(", ").slice(0, 1_500)}` : null,
        },
      });
      await db.campaign.update({ where: { id: c.id }, data: { lastRoundAt: now, nextEligibleAt: new Date(now.getTime() + c.settings!.intervalSeconds * 1000) } });
      await db.campaignVault.update({ where: { campaignId: c.id }, data: { confirmedBalanceLamports: lamports, balanceObservedAt: now } });
    }, round.id);

    const available = lamports > ctx.limits.operationalReserveLamports ? lamports - ctx.limits.operationalReserveLamports : 0n;
    const next: CampaignState = c.pauseRequested ? "PAUSED" : available >= c.settings!.minRoundLamports ? "READY" : "AWAITING_FUNDS";
    await this.transition("COMPLETED", next, "round complete");

    await ctx.events.publish({ type: "round.completed", campaignId: c.id, mint: c.mint, symbol: c.token.symbol, data: { round: round.number, recipients: confirmed } });
    this.finished = { outcome: "COMPLETED", roundId: round.id, recipients: confirmed };
    return this.finished;
  }
}
