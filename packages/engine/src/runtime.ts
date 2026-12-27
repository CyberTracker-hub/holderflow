import { JupiterAdapter, JupiterPairConverter, PumpCreatorFeeSource, PumpCurveAdapter, PumpPairCurveVenue, PumpPairPoolVenue, RemoteSigner, Web3ChainReader, readPumpState, readSupportedQuotes, type SignRequest, type SwapAdapter, type VaultSigner } from "@holderflow/blockchain";
import { executionBlocks, parseAdminWallets, type Env } from "@holderflow/config";
import { createDb, getSwitches, type Db } from "@holderflow/database";
import { Redis } from "ioredis";
import { DEFAULT_LIMITS, type EngineContext, type Logger } from "./context";
import { DexScreenerPairMarket, parsePairCatalogue, type PairCatalogue } from "./pairs";
import { RedisEventPublisher } from "./redis";

/** Where the worker stores the checked pair list for the API to read. */
export const PAIR_CATALOGUE_KEY = "hf:pairs:catalogue";

/** Stands in when no signing service is configured: reads work, anything that needs a key fails loudly. */
class DisabledSigner implements VaultSigner {
  async createVault(_label: string, _refundAddress: string): Promise<{ keyId: string; address: string }> {
    throw new Error("No signing service is configured (SIGNER_PROVIDER=disabled). Campaign vaults cannot be created.");
  }
  async sign(_request: SignRequest): Promise<string> {
    throw new Error("No signing service is configured (SIGNER_PROVIDER=disabled).");
  }
}

export interface Runtime {
  ctx: EngineContext;
  db: Db;
  redis: Redis;
  reader: Web3ChainReader;
  /** Human-readable list of integrations that are not active in this process, for /health and logs. */
  inactive: string[];
  close(): Promise<void>;
}

/** Wires the production engine context from the validated environment. */
export function createRuntime(env: Env, logger: Logger): Runtime {
  const db = createDb(env.DATABASE_URL);
  // maxRetriesPerRequest must be null for BullMQ's blocking connections.
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const reader = new Web3ChainReader(env.SOLANA_RPC_URL, env.SOLANA_RPC_FALLBACK_URL);
  const inactive: string[] = [];

  const signer: VaultSigner = env.SIGNER_PROVIDER === "remote" ? new RemoteSigner(env.SIGNER_SERVICE_URL!, env.SIGNER_AUTH_TOKEN!) : new DisabledSigner();
  if (env.SIGNER_PROVIDER !== "remote") inactive.push("signing service (SIGNER_PROVIDER=disabled): vault creation and execution unavailable");

  const adapterRuntime = { reader, signer };
  const adapters: SwapAdapter[] = [new PumpCurveAdapter(adapterRuntime, reader.connection)];
  if (env.JUPITER_API_KEY) adapters.push(new JupiterAdapter(adapterRuntime, { baseUrl: env.JUPITER_API_URL, apiKey: env.JUPITER_API_KEY }));
  else inactive.push("Jupiter (JUPITER_API_KEY missing): migrated tokens have no purchase route");
  if (env.PAIRING_ENABLED && !env.JUPITER_API_KEY) inactive.push("Jupiter (JUPITER_API_KEY missing): pair tokens cannot be exchanged for SOL");
  // Pump.fun's own list of pair tokens, read from chain and kept for ten minutes.
  let pairListCache: { at: number; mints: ReadonlySet<string> } | null = null;
  const pairList = async (): Promise<ReadonlySet<string>> => {
    if (pairListCache && Date.now() - pairListCache.at < 600_000) return pairListCache.mints;
    pairListCache = { at: Date.now(), mints: new Set((await readSupportedQuotes(reader)).map((q) => q.mint)) };
    return pairListCache.mints;
  };
  // The checked pair list is built by the worker and shared through Redis; kept here for half a minute.
  let catalogueCache: { at: number; value: PairCatalogue | null } | null = null;
  const pairCatalogue = async (): Promise<PairCatalogue | null> => {
    if (catalogueCache && Date.now() - catalogueCache.at < 30_000) return catalogueCache.value;
    catalogueCache = { at: Date.now(), value: parsePairCatalogue(await redis.get(PAIR_CATALOGUE_KEY), new Date()) };
    return catalogueCache.value;
  };
  // The test phase: only the owner wallets may launch or register a paired coin until pairing is opened to everyone.
  const pairCreators = env.PAIRING_ACCESS === "public" ? null : new Set([...parseAdminWallets(env.ADMIN_WALLETS)].filter(([, role]) => role === "OWNER").map(([wallet]) => wallet));
  if (env.PAIRING_ENABLED && pairCreators) inactive.push(`paired coins for everyone (PAIRING_ACCESS=owner): only ${pairCreators.size} owner wallet(s) can launch or register one`);
  if (!env.HELIUS_WEBHOOK_SECRET) inactive.push("Helius webhooks (HELIUS_WEBHOOK_SECRET missing): deposits are found by RPC polling only");

  const ctx: EngineContext = {
    db,
    reader,
    signer,
    adapters,
    events: new RedisEventPublisher(redis),
    limits: {
      ...DEFAULT_LIMITS,
      operationalReserveLamports: env.OPERATIONAL_RESERVE_SOL,
      globalMaxRoundLamports: env.MAX_ROUND_SOL,
      globalMaxDailyLamports: env.MAX_DAILY_SOL,
      maxSlippageBps: env.MAX_SLIPPAGE_BPS,
      maxPriceImpactBps: env.MAX_PRICE_IMPACT_BPS,
      maxPriorityFeeMicroLamports: BigInt(env.MAX_PRIORITY_FEE_MICROLAMPORTS),
      priorityFeeMicroLamports: BigInt(Math.min(10_000, env.MAX_PRIORITY_FEE_MICROLAMPORTS)),
    },
    recipientMode: env.RECIPIENT_MODE === "holders" ? "HOLDERS" : env.RECIPIENT_MODE === "burn" ? "BURN" : "ENROLLED",
    feeSource: new PumpCreatorFeeSource(reader.connection, { pairing: env.PAIRING_ENABLED }),
    refundsEnabled: env.CREATOR_REFUNDS_ENABLED,
    pairingEnabled: env.PAIRING_ENABLED,
    ...(env.PAIRING_ENABLED ? { pairVenues: [new PumpPairCurveVenue(reader.connection), new PumpPairPoolVenue(reader.connection)], pairList, pairCatalogue, pairCreators, ...(env.PAIR_MARKET_DATA === "dexscreener" ? { pairMarket: new DexScreenerPairMarket() } : {}) } : {}),
    ...(env.PAIRING_ENABLED && env.JUPITER_API_KEY ? { pairConverter: new JupiterPairConverter({ baseUrl: env.JUPITER_API_URL, apiKey: env.JUPITER_API_KEY }) } : {}),
    central: { mainMint: env.MAIN_TOKEN_MINT ?? null, shareBps: env.CENTRAL_FEE_SHARE_BPS },
    damMints: new Set(env.DAM_ENGINE_MINTS),
    network: env.NEXT_PUBLIC_SOLANA_NETWORK,
    executionBlocks: async () => executionBlocks(env, await getSwitches(db)),
    readPumpState: (mint) => readPumpState(reader, mint),
    now: () => new Date(),
    logger,
  };

  return {
    ctx,
    db,
    redis,
    reader,
    inactive,
    close: async () => {
      await db.$disconnect();
      redis.disconnect();
    },
  };
}
