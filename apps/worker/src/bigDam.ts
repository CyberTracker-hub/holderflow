import type { Env } from "@holderflow/config";
import type { PrismaClient } from "@holderflow/database";
import { remoteVaultSigner, rpcVaultChain, runBuybackPass, type BuybackConfig, type PassResult, type VaultStore } from "@holderflow/xlayer/vault";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { parseEther } from "viem";

/**
 * The Big DAM's vault on X Layer, run from the worker: on a timer it settles what it sent
 * before, burns any main token the vault holds, and buys more with the OKB that has come in.
 * At most one transaction per look. The key is in the signing service; this process only asks
 * it for a signature on a buy or a burn, and sends what it gets to X Layer.
 */
const LOCK_KEY = "hf:xlayer:big-dam:lock";

export function vaultStore(db: PrismaClient): VaultStore {
  type Row = { id: string; kind: string; token: string; okbWei: string; tokens: string; txHash: string; status: string; createdAt: Date };
  const toAction = (row: Row) => ({ id: row.id, kind: row.kind as "BUY" | "BURN", token: row.token, okbWei: BigInt(row.okbWei), tokens: BigInt(row.tokens), txHash: row.txHash, status: row.status as "SENT" | "LANDED" | "FAILED", atMs: row.createdAt.getTime() });
  return {
    open: async () => (await db.xLayerVaultAction.findMany({ where: { status: "SENT" }, orderBy: { createdAt: "asc" } })).map(toAction),
    record: async (action) => toAction(await db.xLayerVaultAction.create({ data: { kind: action.kind, token: action.token, okbWei: action.okbWei.toString(), tokens: action.tokens.toString(), txHash: action.txHash, status: action.status, createdAt: new Date(action.atMs) } })),
    settle: async (id, status) => {
      await db.xLayerVaultAction.update({ where: { id }, data: { status, settledAt: new Date() } });
    },
    spentWei: async () => (await db.xLayerVaultAction.findMany({ where: { kind: "BUY", status: { not: "FAILED" } }, select: { okbWei: true } })).reduce((sum, row) => sum + BigInt(row.okbWei), 0n),
  };
}

export function buybackConfig(env: Env): BuybackConfig {
  return {
    mainToken: env.XLAYER_MAIN_TOKEN_ADDRESS ?? null,
    gasReserveWei: parseEther(env.XLAYER_GAS_RESERVE_OKB),
    minBuyWei: parseEther(env.XLAYER_BUYBACK_MIN_OKB),
    maxBuyWei: parseEther(env.XLAYER_BUYBACK_MAX_OKB),
    slippageBps: env.XLAYER_BUYBACK_SLIPPAGE_BPS,
    shareBps: env.XLAYER_BUYBACK_SHARE_BPS,
  };
}

/** Starts the timer when the buyback is switched on. Returns the timer, or null when it is off. */
export function startBigDam(deps: { env: Env; db: PrismaClient; redis: Redis; logger: Logger }): NodeJS.Timeout | null {
  const { env, db, redis, logger } = deps;
  if (!env.XLAYER_BUYBACK_ENABLED) {
    logger.info("X Layer buyback is off (XLAYER_BUYBACK_ENABLED)");
    return null;
  }
  const signer = remoteVaultSigner(env.SIGNER_SERVICE_URL!, env.SIGNER_AUTH_TOKEN!);
  const chain = rpcVaultChain(env.XLAYER_RPC_URL);
  const store = vaultStore(db);
  const config = buybackConfig(env);
  const intervalMs = env.XLAYER_BUYBACK_INTERVAL_SECONDS * 1_000;
  let last = "";

  const look = async (): Promise<void> => {
    // One look at a time, across every worker process.
    if ((await redis.set(LOCK_KEY, String(process.pid), "PX", intervalMs - 5_000, "NX")) !== "OK") return;
    try {
      // The vault the signer holds must be the address the tokens pay their share to. If it is not,
      // something is set up wrong, and nothing is spent until a person has looked.
      const address = await signer.address();
      if (address && address.toLowerCase() !== env.XLAYER_BIG_DAM_ADDRESS!.toLowerCase()) {
        logger.error({ vault: address, configured: env.XLAYER_BIG_DAM_ADDRESS }, "The signer's X Layer vault is not XLAYER_BIG_DAM_ADDRESS. The buyback does nothing until they are the same.");
        return;
      }
      const result: PassResult = await runBuybackPass({ chain, signer, store, config, now: () => Date.now() });
      const line = JSON.stringify(result, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));
      // The same "nothing to do" every two minutes is not news; anything sent always is.
      if (result.did !== "NOTHING" || line !== last) logger.info({ bigDam: JSON.parse(line) as unknown }, "big dam pass");
      last = line;
    } catch (error) {
      logger.warn({ error: String(error) }, "big dam pass failed; nothing is retried until the next look");
    }
  };
  void look();
  return setInterval(() => void look(), intervalMs);
}
