import { evaluateCreatorEvidence, evaluateFeeRouting, inspectMint, type CreatorEvidence, type FeeRouting, type MintReport, type PumpState } from "@holderflow/blockchain";
import { solToLamports } from "@holderflow/core";
import { bigToDec, getSwitches, transitionCampaign, writeAudit, type Prisma } from "@holderflow/database";
import type { CampaignSettingsInput } from "@holderflow/types";
import type { EngineContext } from "./context";
import { PAIR_TEST_PHASE_MESSAGE, mayUsePairs, pairVerdict } from "./pairs";

export class RegistrationError extends Error {
  constructor(
    public readonly code:
      | "REGISTRATIONS_DISABLED"
      | "UNSUPPORTED_TOKEN"
      | "UNSUPPORTED_VENUE"
      | "ALREADY_REGISTERED"
      | "CREATOR_NOT_VERIFIED"
      | "INVALID_SETTINGS",
    message: string,
    public readonly details: string[] = [],
  ) {
    super(message);
    this.name = "RegistrationError";
  }
}

export interface TokenPreview {
  mint: MintReport;
  pump: PumpState;
  /** Whether HOLDERFLOW has a verified purchase route for this token. */
  routeSupported: boolean;
  blocking: string[];
  warnings: string[];
  existingCampaignId: string | null;
}

/** Why a coin paired with `quoteMint` cannot be registered, or null when it can. */
async function refusePair(ctx: EngineContext, quoteMint: string | null): Promise<string | null> {
  if (!ctx.pairingEnabled || !quoteMint) return "Only SOL-paired Pump.fun coins are supported.";
  const verdict = await pairVerdict(ctx, quoteMint);
  return verdict.allowed ? null : verdict.message;
}

/** Everything step 1–2 of the registration wizard shows, read live from chain. */
export async function previewToken(ctx: EngineContext, mintAddress: string): Promise<TokenPreview> {
  const mint = await inspectMint(ctx.reader, mintAddress);
  const blocking = mint.issues.filter((i) => i.severity === "BLOCKING").map((i) => i.message);
  const warnings = mint.issues.filter((i) => i.severity === "WARNING").map((i) => i.message);
  let pump: PumpState = { venue: "NOT_PUMP", bondingCurve: null, migrated: false, quoteIsSol: false, quoteMint: null, creator: null, pool: null, feeSharing: null, virtualTokenReserves: null, virtualQuoteReserves: null };
  if (mint.tokenProgram) pump = await ctx.readPumpState(mintAddress);

  let routeSupported = false;
  let pairRefusal: string | null = null;
  if (mint.tokenProgram) {
    if (pump.venue === "NOT_PUMP") blocking.push("Only tokens launched on Pump.fun are supported at the moment.");
    else if (!pump.quoteIsSol && (pairRefusal = await refusePair(ctx, pump.quoteMint))) blocking.push(pairRefusal);
    // A paired coin is bought with its pair token, so its route is one of the pair venues, never a SOL adapter.
    else if (!(pump.quoteIsSol ? ctx.adapters.some((a) => a.supports(pump)) : (ctx.pairVenues ?? []).some((v) => v.supports(pump)))) blocking.push("No verified purchase route is configured for this token on this deployment.");
    else routeSupported = true;
  }
  const existing = mint.tokenProgram ? await ctx.db.campaign.findUnique({ where: { mint: mintAddress }, select: { id: true } }) : null;
  if (existing) blocking.push("A campaign is already registered for this token.");
  return { mint, pump, routeSupported, blocking, warnings, existingCampaignId: existing?.id ?? null };
}

export interface NormalizedSettings {
  feeAllocationBps: number;
  minRoundLamports: bigint;
  minValuePerRecipientLamports: bigint;
  maxRecipientsPerRound: number;
  maxRoundLamports: bigint;
  maxDailyLamports: bigint | null;
  maxPriceImpactBps: number;
  slippageBps: number;
  maxCostToValueBps: number;
  intervalSeconds: number;
  minTransactionCount: number;
  minWalletAgeDays: number;
  activeWithinDays: number;
  startAt: Date | null;
  stopAt: Date | null;
  stopAfterTotalLamports: bigint | null;
}

/** Converts validated API input into integer settings and checks them against operator ceilings. */
export function normalizeSettings(ctx: EngineContext, input: CampaignSettingsInput): NormalizedSettings {
  const settings: NormalizedSettings = {
    feeAllocationBps: input.feeAllocationBps,
    minRoundLamports: solToLamports(input.minRoundSol),
    minValuePerRecipientLamports: solToLamports(input.minValuePerRecipientSol),
    maxRecipientsPerRound: input.maxRecipientsPerRound,
    maxRoundLamports: solToLamports(input.maxRoundSol),
    maxDailyLamports: input.maxDailySol ? solToLamports(input.maxDailySol) : null,
    maxPriceImpactBps: input.maxPriceImpactBps,
    slippageBps: input.slippageBps,
    maxCostToValueBps: input.maxCostToValueBps,
    intervalSeconds: input.intervalSeconds,
    minTransactionCount: input.eligibility.minTransactionCount,
    minWalletAgeDays: input.eligibility.minWalletAgeDays,
    activeWithinDays: input.eligibility.activeWithinDays,
    startAt: input.startAt ? new Date(input.startAt) : null,
    stopAt: input.stopAt ? new Date(input.stopAt) : null,
    stopAfterTotalLamports: input.stopAfterTotalSol ? solToLamports(input.stopAfterTotalSol) : null,
  };
  const problems: string[] = [];
  const { limits } = ctx;
  if (settings.minRoundLamports <= 0n) problems.push("Minimum round size must be greater than zero.");
  if (settings.minValuePerRecipientLamports <= 0n) problems.push("Minimum value per recipient must be greater than zero.");
  if (settings.maxRoundLamports < settings.minRoundLamports) problems.push("Maximum round size is below the minimum round size.");
  if (settings.maxDailyLamports !== null && settings.maxDailyLamports < settings.maxRoundLamports) problems.push("Daily limit is below the per-round limit.");
  if (settings.maxRoundLamports > limits.globalMaxRoundLamports) problems.push("Per-round limit exceeds this deployment's maximum.");
  if (limits.globalMaxDailyLamports !== null && settings.maxDailyLamports !== null && settings.maxDailyLamports > limits.globalMaxDailyLamports) problems.push("Daily limit exceeds this deployment's maximum.");
  if (BigInt(settings.slippageBps) > limits.maxSlippageBps) problems.push("Slippage tolerance exceeds this deployment's maximum.");
  if (BigInt(settings.maxPriceImpactBps) > limits.maxPriceImpactBps) problems.push("Price-impact limit exceeds this deployment's maximum.");
  if (problems.length) throw new RegistrationError("INVALID_SETTINGS", "Campaign settings are not acceptable.", problems);
  return settings;
}

export interface RegisterInput {
  mint: string;
  /** Wallet that signed the REGISTER_CAMPAIGN challenge bound to this mint. */
  creatorWallet: string;
  settings: CampaignSettingsInput;
  riskDisclosureVersion: string;
  ip?: string | null;
}

export interface RegisterResult {
  campaignId: string;
  vaultAddress: string;
  evidence: CreatorEvidence;
  feeRouting: FeeRouting;
}

/**
 * Registers a campaign. Wallet control was proven by the signed challenge; this function
 * establishes — from chain state only — that the wallet is the token's creator of record,
 * then asks the signing service for a dedicated vault.
 */
export async function registerCampaign(ctx: EngineContext, input: RegisterInput): Promise<RegisterResult> {
  if ((await getSwitches(ctx.db)).registrationsDisabled) throw new RegistrationError("REGISTRATIONS_DISABLED", "New registrations are temporarily disabled.");

  const preview = await previewToken(ctx, input.mint);
  if (preview.existingCampaignId) throw new RegistrationError("ALREADY_REGISTERED", "A campaign is already registered for this token.");
  if (!preview.mint.supported) throw new RegistrationError("UNSUPPORTED_TOKEN", "This token configuration is not supported.", preview.blocking);
  if (!preview.routeSupported) throw new RegistrationError("UNSUPPORTED_VENUE", "No supported purchase route for this token.", preview.blocking);
  // A lock of creator fees is permanent, so during the test phase a paired coin is registered only by the wallets named for it.
  if (preview.pump.venue !== "NOT_PUMP" && !preview.pump.quoteIsSol && !mayUsePairs(ctx, input.creatorWallet)) throw new RegistrationError("UNSUPPORTED_VENUE", PAIR_TEST_PHASE_MESSAGE, [PAIR_TEST_PHASE_MESSAGE]);

  const evidence = evaluateCreatorEvidence(input.creatorWallet, preview.pump, preview.mint.mintAuthority);
  if (!evidence.verified) throw new RegistrationError("CREATOR_NOT_VERIFIED", evidence.detail);

  const settings = normalizeSettings(ctx, input.settings);
  // The verified creator wallet is bound to the vault key inside the signing service. It is
  // the only address the vault's remaining funds can ever be returned to.
  const vault = await ctx.signer.createVault(`campaign-${input.mint.slice(0, 8)}`, input.creatorWallet);
  const now = ctx.now();

  let campaignId: string;
  try {
    campaignId = await ctx.db.$transaction(async (db) => {
      await db.token.upsert({
        where: { mint: input.mint },
        create: {
          mint: input.mint,
          name: preview.mint.name,
          symbol: preview.mint.symbol,
          decimals: preview.mint.decimals!,
          tokenProgram: preview.mint.tokenProgramId!,
          supply: bigToDec(preview.mint.supply ?? 0n),
          metadataUri: preview.mint.metadataUri,
          mintAuthority: preview.mint.mintAuthority,
          freezeAuthority: preview.mint.freezeAuthority,
          extensions: preview.mint.extensions,
          venue: preview.pump.venue,
          warnings: preview.warnings,
          validatedAt: now,
        },
        update: { venue: preview.pump.venue, validatedAt: now, warnings: preview.warnings },
      });
      const campaign = await db.campaign.create({
        data: {
          mint: input.mint,
          creatorWallet: input.creatorWallet,
          state: "DRAFT",
          creatorEvidence: evidence as unknown as Prisma.InputJsonValue,
          riskDisclosureVersion: input.riskDisclosureVersion,
          settings: { create: settings },
          vault: { create: { address: vault.address, custody: "CUSTODIAL_ISOLATED_SIGNER", signerKeyId: vault.keyId } },
        },
      });
      await transitionCampaign(db, { campaignId: campaign.id, from: "DRAFT", to: "VERIFYING", trigger: "registration" });
      await transitionCampaign(db, { campaignId: campaign.id, from: "VERIFYING", to: "AWAITING_FUNDS", trigger: `creator verified: ${evidence.kind}` });
      await writeAudit(db, {
        actorWallet: input.creatorWallet,
        actorRole: "CREATOR",
        action: "CAMPAIGN_REGISTERED",
        targetType: "Campaign",
        targetId: campaign.id,
        after: { mint: input.mint, vault: vault.address, evidence: evidence.kind, riskDisclosureVersion: input.riskDisclosureVersion },
        ip: input.ip ?? null,
      });
      return campaign.id;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") throw new RegistrationError("ALREADY_REGISTERED", "A campaign is already registered for this token.");
    throw error;
  }

  await ctx.events.publish({ type: "campaign.registered", campaignId, mint: input.mint, symbol: preview.mint.symbol });
  return { campaignId, vaultAddress: vault.address, evidence, feeRouting: evaluateFeeRouting(preview.pump, vault.address) };
}

export type CreatorAction = "pause" | "resume" | "close";

export class CampaignActionError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "FORBIDDEN" | "INVALID_STATE" | "CLOSING_DISABLED", message: string) {
    super(message);
    this.name = "CampaignActionError";
  }
}

/**
 * Pause / resume / close. Pausing never interrupts a round that has already broadcast a
 * purchase: it sets `pauseRequested`, and the runner parks the campaign at the next
 * round boundary. Closing is final; what the vault still holds is then returned to the
 * creator (see refunds.ts). Every change is written to the audit log.
 */
export async function applyCampaignAction(ctx: EngineContext, campaignId: string, action: CreatorAction, actor: { wallet: string; role: "CREATOR" | "OWNER" | "OPERATOR"; ip?: string | null }): Promise<{ state: string; pauseRequested: boolean }> {
  const campaign = await ctx.db.campaign.findUnique({ where: { id: campaignId } });
  if (!campaign) throw new CampaignActionError("NOT_FOUND", "Campaign not found.");
  if (actor.role === "CREATOR" && campaign.creatorWallet !== actor.wallet) throw new CampaignActionError("FORBIDDEN", "Only the campaign creator can do this.");
  // Operators may pause unsafe execution; they may not resume on a creator's behalf. The OWNER
  // may also close a campaign to wind it down: closing can only ever send the vault's funds to
  // the campaign's own creator, never anywhere an administrator chooses.
  const allowed = actor.role === "CREATOR" || action === "pause" || (action === "close" && actor.role === "OWNER");
  if (!allowed) throw new CampaignActionError("FORBIDDEN", actor.role === "OWNER" ? "The owner can pause or close campaigns, not resume them." : "Operators can only pause campaigns.");

  const idle = ["AWAITING_FUNDS", "READY", "COMPLETED", "FAILED"].includes(campaign.state);
  const result = await ctx.db.$transaction(async (db) => {
    let state = campaign.state;
    let pauseRequested = campaign.pauseRequested;
    if (action === "pause") {
      if (campaign.state === "CLOSED" || campaign.state === "DRAFT") throw new CampaignActionError("INVALID_STATE", `Cannot pause a campaign that is ${campaign.state}.`);
      pauseRequested = true;
      await db.campaign.update({ where: { id: campaignId }, data: { pauseRequested: true, pausedBy: actor.wallet } });
      if (idle) {
        await transitionCampaign(db, { campaignId, from: campaign.state, to: "PAUSED", trigger: `paused by ${actor.role}` });
        state = "PAUSED";
      }
    } else if (action === "resume") {
      if (campaign.state === "CLOSED") throw new CampaignActionError("INVALID_STATE", "A closed campaign cannot be resumed.");
      if (campaign.state !== "PAUSED" && !campaign.pauseRequested) throw new CampaignActionError("INVALID_STATE", "Campaign is not paused.");
      pauseRequested = false;
      await db.campaign.update({ where: { id: campaignId }, data: { pauseRequested: false, pausedBy: null, nextEligibleAt: null } });
      if (campaign.state === "PAUSED") {
        await transitionCampaign(db, { campaignId, from: "PAUSED", to: "AWAITING_FUNDS", trigger: "resumed by creator" });
        state = "AWAITING_FUNDS";
      }
    } else {
      if (!ctx.refundsEnabled) throw new CampaignActionError("CLOSING_DISABLED", "Campaigns cannot be closed here: what enters a vault stays in the coin and is never paid back. You can pause the campaign instead.");
      if (campaign.state === "CLOSED") throw new CampaignActionError("INVALID_STATE", "Campaign is already closed.");
      if (!idle && campaign.state !== "PAUSED") throw new CampaignActionError("INVALID_STATE", "A round is in progress. Pause the campaign and close it once the round has been reconciled.");
      await transitionCampaign(db, { campaignId, from: campaign.state, to: "CLOSED", trigger: `closed by ${actor.role === "CREATOR" ? "creator" : "owner"}` });
      await db.campaign.update({ where: { id: campaignId }, data: { closedAt: ctx.now(), pauseRequested: true } });
      state = "CLOSED";
      pauseRequested = true;
    }
    await writeAudit(db, { actorWallet: actor.wallet, actorRole: actor.role, action: `CAMPAIGN_${action.toUpperCase()}`, targetType: "Campaign", targetId: campaignId, before: { state: campaign.state, pauseRequested: campaign.pauseRequested }, after: { state, pauseRequested }, ip: actor.ip ?? null });
    return { state, pauseRequested };
  });

  await ctx.events.publish({ type: action === "pause" ? "campaign.paused" : "campaign.updated", campaignId, mint: campaign.mint, data: { state: result.state } });
  return result;
}
