import { DEFAULT_PAIR_VENUE_PROGRAMS, DEFAULT_VENUE_PROGRAMS, Web3ChainReader } from "@holderflow/blockchain";
import { solToLamports } from "@holderflow/core";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildSignerApp } from "./app";
import { EncryptedFileKeyStore, FileSpendLog, LocalAesEncryptor } from "./keystore";
import { readSecret } from "./secrets";
import { XLayerVault } from "./xlayer";

const MAINNET_ACK = "I_UNDERSTAND_THIS_SIGNS_REAL_SOL";

// The signer has its own, deliberately separate environment: it shares no database,
// Redis or session secret with the rest of the system.
const Env = z.object({
  SIGNER_PORT: z.coerce.number().int().default(4100),
  SIGNER_HOST: z.string().default("127.0.0.1"),
  SIGNER_AUTH_TOKEN: z.string().min(32, "SIGNER_AUTH_TOKEN must be at least 32 characters"),
  SIGNER_MASTER_KEY: z.string().min(40, "SIGNER_MASTER_KEY must be 32 random bytes, base64"),
  SIGNER_DATA_DIR: z.string().default("./data/signer"),
  SIGNER_NETWORK: z.enum(["localnet", "devnet", "mainnet-beta"]).default("devnet"),
  SIGNER_MAINNET_ACK: z.string().optional(),
  // Off unless set to "true": this signer then never signs a payout from a vault to its creator.
  SIGNER_REFUNDS_ENABLED: z.string().optional(),
  // "true": this signer never signs a transfer of a vault's tokens to another wallet; they can only be burned.
  SIGNER_BURN_ONLY: z.string().optional(),
  SOLANA_RPC_URL: z.string().url(),
  SIGNER_MAX_TX_SOL: z.string().default("0.5"),
  /** Rolling 24-hour ceiling per vault. "unlimited" (the default) switches it off. */
  SIGNER_MAX_DAILY_SOL: z.string().default("unlimited"),
  SIGNER_MAX_PRIORITY_FEE_MICROLAMPORTS: z.coerce.number().int().default(200_000),
  SIGNER_ALLOWED_VENUE_PROGRAMS: z.string().default(DEFAULT_VENUE_PROGRAMS.join(",")),
  /** Venue programs accepted for pair-token purchases and exchanges. */
  SIGNER_ALLOWED_PAIR_VENUE_PROGRAMS: z.string().default(DEFAULT_PAIR_VENUE_PROGRAMS.join(",")),
  /*
   * The Big DAM's vault on X Layer. The vault can be made and paid into with everything below
   * left as it is; it signs nothing until SIGNER_XLAYER_SIGNING is "true" and the main token is set.
   */
  SIGNER_XLAYER_SIGNING: z.string().optional(),
  /** The only token the vault may buy and burn: DAM.FUN's main token on X Layer. */
  SIGNER_XLAYER_MAIN_TOKEN: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().or(z.literal("").transform(() => undefined)),
  /** Largest single buy, in OKB. */
  SIGNER_XLAYER_MAX_BUY_OKB: z.string().regex(/^\d+(\.\d{1,18})?$/).default("1"),
  /** Rolling 24-hour ceiling on buys, in OKB. "unlimited" switches it off. */
  SIGNER_XLAYER_MAX_DAILY_OKB: z.string().default("unlimited"),
  /** Ceiling on the gas price the vault pays, in gwei. With the gas ceiling below, the most a transaction's fee can be. */
  SIGNER_XLAYER_MAX_GAS_PRICE_GWEI: z.coerce.number().positive().max(100_000).default(100),
});
const okbToWei = (text: string): bigint => {
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole!) * 10n ** 18n + BigInt(fraction.padEnd(18, "0") || "0");
};

// SIGNER_MASTER_KEY_FILE / SIGNER_AUTH_TOKEN_FILE take precedence over the plain variables.
const env = Env.parse({ ...process.env, SIGNER_MASTER_KEY: readSecret("SIGNER_MASTER_KEY"), SIGNER_AUTH_TOKEN: readSecret("SIGNER_AUTH_TOKEN") });
if (env.SIGNER_NETWORK === "mainnet-beta" && env.SIGNER_MAINNET_ACK !== MAINNET_ACK) {
  throw new Error(`Refusing to start on mainnet without SIGNER_MAINNET_ACK=${MAINNET_ACK}`);
}

mkdirSync(env.SIGNER_DATA_DIR, { recursive: true, mode: 0o700 });
const keys = new EncryptedFileKeyStore(join(env.SIGNER_DATA_DIR, "keys"), new LocalAesEncryptor(env.SIGNER_MASTER_KEY));
// Refuse to run with a master key that does not open the keys on disk: better to fail here
// than to discover it when a round — or a refund — needs a signature.
const check = await keys.verifyAll();
if (check.failed.length > 0) {
  throw new Error(`${check.failed.length} of ${check.total} vault keys cannot be decrypted with this master key (${check.failed.slice(0, 3).join(", ")}…). Refusing to start.`);
}

const auditFile = join(env.SIGNER_DATA_DIR, "audit.jsonl");
const xDaily = env.SIGNER_XLAYER_MAX_DAILY_OKB.trim().toLowerCase();
const xlayer = new XLayerVault(
  join(env.SIGNER_DATA_DIR, "xlayer"),
  new LocalAesEncryptor(env.SIGNER_MASTER_KEY),
  {
    mainToken: env.SIGNER_XLAYER_MAIN_TOKEN ?? null,
    signingEnabled: env.SIGNER_XLAYER_SIGNING?.trim().toLowerCase() === "true",
    maxBuyWei: okbToWei(env.SIGNER_XLAYER_MAX_BUY_OKB),
    maxDailyWei: ["", "unlimited", "none"].includes(xDaily) ? null : okbToWei(xDaily),
    maxGas: 1_500_000n,
    maxGasPriceWei: BigInt(Math.round(env.SIGNER_XLAYER_MAX_GAS_PRICE_GWEI * 1e9)),
  },
  (entry) => appendFileSync(auditFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 }),
);
// The same rule as for the Solana keys: a master key that does not open the vault's key stops the start.
if (!(await xlayer.verify())) throw new Error("The X Layer vault's key cannot be decrypted with this master key. Refusing to start.");

const app = buildSignerApp({
  xlayer,
  reader: new Web3ChainReader(env.SOLANA_RPC_URL),
  keys,
  spendLog: new FileSpendLog(join(env.SIGNER_DATA_DIR, "spend.jsonl")),
  limits: {
    maxLamportsPerTransaction: solToLamports(env.SIGNER_MAX_TX_SOL),
    maxLamportsPerDay: ["", "unlimited", "none"].includes(env.SIGNER_MAX_DAILY_SOL.trim().toLowerCase()) ? null : solToLamports(env.SIGNER_MAX_DAILY_SOL),
    maxPriorityFeeMicroLamports: BigInt(env.SIGNER_MAX_PRIORITY_FEE_MICROLAMPORTS),
    maxComputeUnits: 1_400_000,
    allowedVenuePrograms: new Set(env.SIGNER_ALLOWED_VENUE_PROGRAMS.split(",").map((s) => s.trim()).filter(Boolean)),
    allowedPairVenuePrograms: new Set(env.SIGNER_ALLOWED_PAIR_VENUE_PROGRAMS.split(",").map((s) => s.trim()).filter(Boolean)),
  },
  authToken: env.SIGNER_AUTH_TOKEN,
  refundsDisabled: env.SIGNER_REFUNDS_ENABLED?.trim().toLowerCase() !== "true",
  transfersDisabled: env.SIGNER_BURN_ONLY?.trim().toLowerCase() === "true",
  haltFile: join(env.SIGNER_DATA_DIR, "HALT"),
  auditFile,
  // Never on mainnet: there the token is carried by the operator, not handed out over the network.
  pairingFile: env.SIGNER_NETWORK === "mainnet-beta" ? undefined : join(env.SIGNER_DATA_DIR, "PAIRING"),
  logger: true,
});

await app.listen({ port: env.SIGNER_PORT, host: env.SIGNER_HOST });
app.log.info({ xlayerVault: xlayer.address(), xlayerSigning: env.SIGNER_XLAYER_SIGNING?.trim().toLowerCase() === "true", xlayerMainToken: env.SIGNER_XLAYER_MAIN_TOKEN ?? null }, "X Layer vault");
app.log.info({ network: env.SIGNER_NETWORK, vaultKeys: check.total, maxTxSol: env.SIGNER_MAX_TX_SOL, maxDailySol: env.SIGNER_MAX_DAILY_SOL }, "signer started");
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void app.close().then(() => process.exit(0)));
