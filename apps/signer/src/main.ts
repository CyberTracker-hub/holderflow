import { DEFAULT_PAIR_VENUE_PROGRAMS, DEFAULT_VENUE_PROGRAMS, Web3ChainReader } from "@holderflow/blockchain";
import { solToLamports } from "@holderflow/core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildSignerApp } from "./app";
import { EncryptedFileKeyStore, FileSpendLog, LocalAesEncryptor } from "./keystore";
import { readSecret } from "./secrets";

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
});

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

const app = buildSignerApp({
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
  auditFile: join(env.SIGNER_DATA_DIR, "audit.jsonl"),
  // Never on mainnet: there the token is carried by the operator, not handed out over the network.
  pairingFile: env.SIGNER_NETWORK === "mainnet-beta" ? undefined : join(env.SIGNER_DATA_DIR, "PAIRING"),
  logger: true,
});

await app.listen({ port: env.SIGNER_PORT, host: env.SIGNER_HOST });
app.log.info({ network: env.SIGNER_NETWORK, vaultKeys: check.total, maxTxSol: env.SIGNER_MAX_TX_SOL, maxDailySol: env.SIGNER_MAX_DAILY_SOL }, "signer started");
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void app.close().then(() => process.exit(0)));
