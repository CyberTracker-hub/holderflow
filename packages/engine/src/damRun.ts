import { PROGRAM_IDS, type PumpState } from "@holderflow/blockchain";
import { POLICY_DEFAULTS, WSOL, advance, recordFees, recordObservation, type DamChain, type DamConfig, type DamPolicy } from "@holderflow/dam";
import type { Db } from "@holderflow/database";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { LegacyDamSource, PgDamStore } from "./dam";
import type { DamVault } from "./damChain";

/**
 * One pass of the DAM engine over the coins the operator has put on it.
 *
 * For each coin: make sure its dam exists and shows what the chain shows, book the deposits
 * that reached its vault, take one price-impact measurement, and let the cycle runner advance.
 * Nothing here signs: the runner asks the chain adapter, and only when execution is on.
 *
 * A coin is on the DAM engine only when the operator lists it (DAM_ENGINE_MINTS) and its vault
 * has never run an Igloo round. A listed coin is skipped by the Igloo round runner, so the two
 * engines never spend from the same vault.
 */
export interface DamRunDeps {
  db: Db;
  store: PgDamStore;
  /** Builds a coin's configuration from its registration and from the chain. */
  source: Pick<LegacyDamSource, "getConfig">;
  chain: DamChain;
  /** The coins on the DAM engine. */
  mints: ReadonlySet<string>;
  /** DAM_EXECUTION_ENABLED and DAM_MAINNET_EXECUTION, as configured. */
  executionEnabled: boolean;
  mainnetExecution: boolean;
  /** Reasons spending is blocked for the whole deployment (the execution switches, the emergency stop). */
  executionBlocks(): Promise<string[]>;
  /** The vault that is a coin's dam (see damVaultOf). */
  vaultOf(mint: string): Promise<DamVault | null>;
  /** Identity of this worker, for the per-coin lease. */
  owner: string;
  policy?: Partial<DamPolicy>;
}

export interface DamTickReport {
  mint: string;
  /** Why the coin was left alone, when it was. */
  skipped: string | null;
  feesBooked: number;
  measured: boolean;
  steps: string[];
  waiting: Array<{ subject: string; code: string; reason: string }>;
  error: string | null;
}

/** The policy a real deployment runs with: the defaults, the pool program the engine accepts, and the two switches. */
export function livePolicy(deps: Pick<DamRunDeps, "executionEnabled" | "mainnetExecution" | "policy">, blocked: boolean): DamPolicy {
  return {
    ...POLICY_DEFAULTS,
    ...deps.policy,
    expectedPool: { allowedPrograms: [PROGRAM_IDS.PUMP_AMM], allowedTokenPrograms: [TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()] },
    executionEnabled: deps.executionEnabled && !blocked,
    mainnetExecution: deps.mainnetExecution,
  };
}

/** The vault that is a coin's dam, for the chain adapter. Null for a coin that is not registered. What the coin is paired with is read from the chain. */
export async function damVaultOf(deps: { db: Db; readPumpState(mint: string): Promise<Pick<PumpState, "quoteIsSol" | "quoteMint">> }, mint: string): Promise<DamVault | null> {
  const campaign = await deps.db.campaign.findUnique({ where: { mint }, include: { token: true, vault: true } });
  if (!campaign?.vault || campaign.state === "CLOSED") return null;
  const pump = await deps.readPumpState(mint);
  const quoteMint = pump.quoteIsSol || !pump.quoteMint ? WSOL : pump.quoteMint;
  return { campaignId: campaign.id, keyId: campaign.vault.signerKeyId, address: campaign.vault.address, mint, tokenProgram: campaign.token.tokenProgram, decimals: campaign.token.decimals, quoteMint };
}

const same = (a: DamConfig, b: DamConfig) => JSON.stringify(a, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)) === JSON.stringify(b, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));

async function tickOne(deps: DamRunDeps, policy: DamPolicy, mint: string): Promise<DamTickReport> {
  const report: DamTickReport = { mint, skipped: null, feesBooked: 0, measured: false, steps: [], waiting: [], error: null };
  const { db, store, chain } = deps;
  const campaign = await db.campaign.findUnique({ where: { mint }, include: { vault: true } });
  if (!campaign?.vault || campaign.state === "DRAFT" || campaign.state === "CLOSED") return { ...report, skipped: "not registered with a vault" };
  const vault = await deps.vaultOf(mint);
  if (!vault || vault.quoteMint !== WSOL) return { ...report, skipped: "paired with another token than SOL: not handled by the DAM engine" };
  const existing = await store.getConfig(mint);
  if (!existing && (await db.distributionRound.count({ where: { campaignId: campaign.id } })) > 0) {
    return { ...report, skipped: "this vault has run Igloo rounds: it stays on the Igloo engine" };
  }

  // The dam's configuration follows the registration and the chain: split, stage, pause, pool.
  const derived = await deps.source.getConfig(mint);
  if (!derived) return { ...report, skipped: "no configuration could be read" };
  const pool = await chain.pool(mint).catch(() => null);
  const config: DamConfig = { ...derived, engine: "DAM", pool: pool?.identity.address ?? existing?.pool ?? null, createdAtMs: existing?.createdAtMs ?? derived.createdAtMs };
  if (!existing || !same(existing, config)) await store.commit({ config });

  // Deposits that reached the vault and are final. Pump has already divided creator fees: they are booked as they arrived.
  const deposits = await db.feeDeposit.findMany({ where: { campaignId: campaign.id, commitment: "FINALIZED" }, orderBy: { slot: "asc" } });
  for (const deposit of deposits) {
    const booked = await recordFees(
      { store, chain, policy },
      { mint, key: deposit.signature, signature: deposit.signature, amount: deposit.amountLamports, source: deposit.source === "VERIFIED_CREATOR_FEE" ? "PUMP_DISTRIBUTED" : "DIRECT_DEPOSIT", atMs: (deposit.blockTime ?? deposit.processedAt).getTime() },
    );
    if (booked.booked) report.feesBooked += 1;
  }

  // One measurement of the reference order per pass, no closer together than the policy asks.
  if (pool) {
    const last = (await store.events(mint)).filter((e) => e.kind === "IMPACT_OBSERVED").at(-1);
    if (!last || chain.nowMs() - last.atMs >= policy.regime.minSpacingMs) {
      const quote = await chain.quoteBuy(mint, policy.regime.referenceOrder).catch(() => null);
      if (quote) {
        await recordObservation({ store, chain }, { mint, pool: pool.identity.address, order: policy.regime.referenceOrder, impactPpm: quote.impactPpm, source: "probe" });
        report.measured = true;
      }
    }
  }

  const advanced = await advance({ store, chain, policy, owner: deps.owner }, mint);
  report.steps = advanced.steps;
  report.waiting = advanced.waiting;
  return report;
}

/** Runs one pass. A coin that fails is reported and does not stop the others. */
export async function runDamTick(deps: DamRunDeps): Promise<DamTickReport[]> {
  if (deps.mints.size === 0) return [];
  const blocked = (await deps.executionBlocks()).length > 0;
  const policy = livePolicy(deps, blocked);
  const reports: DamTickReport[] = [];
  for (const mint of deps.mints) {
    try {
      reports.push(await tickOne(deps, policy, mint));
    } catch (error) {
      reports.push({ mint, skipped: null, feesBooked: 0, measured: false, steps: [], waiting: [], error: error instanceof Error ? error.message : String(error) });
    }
  }
  return reports;
}
