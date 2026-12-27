import type { Env } from "@holderflow/config";
import type { DamNetwork } from "@holderflow/dam";
import { getHiddenMints } from "@holderflow/database";
import type { Connection } from "@solana/web3.js";
import type { EngineContext } from "./context";
import { LegacyDamSource, PgDamStore, type LegacySplitReading } from "./dam";
import { LiveDamChain, PgPreparedStore } from "./damChain";
import { damVaultOf, type DamRunDeps } from "./damRun";

/** Whether the DAM engine may sign in this environment, from the settings alone. The deployment's own switches are checked on every pass as well. */
export const damExecutionConfigured = (env: Pick<Env, "DAM_EXECUTION_ENABLED" | "DAM_MAINNET_EXECUTION" | "MAINNET_EXECUTION_ENABLED" | "NEXT_PUBLIC_SOLANA_NETWORK">): boolean =>
  env.DAM_EXECUTION_ENABLED && (env.NEXT_PUBLIC_SOLANA_NETWORK !== "mainnet-beta" || (env.DAM_MAINNET_EXECUTION && env.MAINNET_EXECUTION_ENABLED));

/** A coin's fee receivers as Pump's fee-sharing account shows them. Null when they cannot be read. */
export function splitReader(readPumpState: EngineContext["readPumpState"]): (mint: string) => Promise<LegacySplitReading | null> {
  return async (mint) => {
    const pump = await readPumpState(mint).catch(() => null);
    if (!pump || pump.venue === "NOT_PUMP") return null;
    if (pump.feeSharing) return { shareholders: pump.feeSharing.shareholders, final: pump.feeSharing.adminRevoked };
    return pump.creator ? { shareholders: [{ address: pump.creator, shareBps: 10_000 }], final: false } : null;
  };
}

/** Wires the DAM engine for a real deployment: the stores, the chain adapter and the two switches. Signs nothing by being built. */
export function createLiveDam(input: { env: Env; ctx: EngineContext; connection: Connection; owner: string }): DamRunDeps {
  const { env, ctx } = input;
  const network = env.NEXT_PUBLIC_SOLANA_NETWORK as DamNetwork;
  const vaultOf = (mint: string) => damVaultOf({ db: ctx.db, readPumpState: ctx.readPumpState }, mint);
  const mainnetExecution = env.DAM_MAINNET_EXECUTION && env.MAINNET_EXECUTION_ENABLED;
  const chain = new LiveDamChain({
    network,
    reader: ctx.reader,
    connection: input.connection,
    signer: ctx.signer,
    adapters: ctx.adapters,
    readPumpState: ctx.readPumpState,
    vaultOf,
    prepared: new PgPreparedStore(ctx.db),
    fees: { slippageBps: Math.min(100, Number(ctx.limits.maxSlippageBps)), priorityFeeMicroLamports: ctx.limits.priorityFeeMicroLamports, maxPriorityFeeMicroLamports: ctx.limits.maxPriorityFeeMicroLamports, maxComputeUnits: ctx.limits.maxComputeUnits },
    mainnetExecution,
    now: () => ctx.now().getTime(),
  });
  return {
    db: ctx.db,
    store: new PgDamStore(ctx.db),
    source: new LegacyDamSource({ db: ctx.db, network, mainMint: ctx.central?.mainMint ?? null, readSplit: splitReader(ctx.readPumpState), hidden: () => getHiddenMints(ctx.db) }),
    chain,
    mints: new Set(env.DAM_ENGINE_MINTS),
    executionEnabled: env.DAM_EXECUTION_ENABLED,
    mainnetExecution,
    executionBlocks: ctx.executionBlocks,
    vaultOf,
    owner: input.owner,
  };
}
