import { solToLamports } from "@holderflow/core";
import { z } from "zod";

export { brand, type Brand } from "./branding";

const bool = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((v) => v === "true" || v === "1");

const solAmount = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      try {
        return solToLamports(value === "" ? fallback : value);
      } catch {
        ctx.addIssue({ code: "custom", message: "must be a decimal SOL amount with at most 9 decimals" });
        return z.NEVER;
      }
    });

/** A SOL ceiling that may be switched off: empty, "unlimited" or "none" means no limit (null). */
const optionalSolLimit = z
  .string()
  .default("")
  .transform((value, ctx) => {
    const v = value.trim().toLowerCase();
    if (v === "" || v === "unlimited" || v === "none") return null;
    try {
      return solToLamports(v);
    } catch {
      ctx.addIssue({ code: "custom", message: 'must be a decimal SOL amount or "unlimited"' });
      return z.NEVER;
    }
  });

const bps = (fallback: number) =>
  z
    .string()
    .default(String(fallback))
    .transform((v) => Number(v === "" ? fallback : v))
    .pipe(z.number().int().min(0).max(10_000))
    .transform((n) => BigInt(n));

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v === "" ? undefined : v));

export const MAINNET_ACK_PHRASE = "I_UNDERSTAND_THIS_SPENDS_REAL_SOL";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),

  NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
  NEXT_PUBLIC_API_URL: z.string().url().default("http://localhost:4000"),
  ADMIN_APP_URL: z.string().url().default("http://localhost:3100"),
  NEXT_PUBLIC_SOLANA_NETWORK: z.enum(["localnet", "devnet", "mainnet-beta"]).default("devnet"),

  SOLANA_RPC_URL: z.string().url(),
  SOLANA_RPC_FALLBACK_URL: optionalString,

  HELIUS_API_KEY: optionalString,
  /** Sent by Helius verbatim as the Authorization header; Helius does not sign payloads. */
  HELIUS_WEBHOOK_SECRET: optionalString,

  JUPITER_API_URL: z.string().url().default("https://api.jup.ag/swap/v2"),
  JUPITER_API_KEY: optionalString,

  SIGNER_PROVIDER: z.enum(["remote", "disabled"]).default("disabled"),
  SIGNER_SERVICE_URL: optionalString,
  SIGNER_AUTH_TOKEN: optionalString,

  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  /** Comma-separated wallet addresses allowed into the admin API, with role: "addr:OWNER,addr:OPERATOR". */
  ADMIN_WALLETS: z.string().default(""),

  DISTRIBUTION_EXECUTION_ENABLED: bool,
  MAINNET_EXECUTION_ENABLED: bool,
  MAINNET_EXECUTION_ACK: optionalString,

  MAX_ROUND_SOL: solAmount("0.5"),
  /** Deployment-wide rolling 24-hour ceiling per campaign. Unset or "unlimited" = no daily ceiling. */
  MAX_DAILY_SOL: optionalSolLimit,
  MAX_SLIPPAGE_BPS: bps(300),
  MAX_PRICE_IMPACT_BPS: bps(500),
  OPERATIONAL_RESERVE_SOL: solAmount("0.02"),
  /** Optional JSON list of {percent, title, description} for the Great Freeze page. The site's defaults apply when unset. Cosmetic only. */
  GREAT_FREEZE_MILESTONES: z.string().max(4000).optional(),
  /** Igloo Residents (cosmetic). Off = the routes answer "not open" and nobody's balance is read. */
  RESIDENTS_ENABLED: z
    .enum(["true", "false", "1", "0"])
    .default("true")
    .transform((v) => v === "true" || v === "1"),
  /** Whole main-token units a wallet must hold to be a Resident and for its days to count. Applied at every check. */
  RESIDENT_MIN_TOKENS: z.string().regex(/^\d{1,15}$/).default("100000"),
  /** How often each Resident's balance is read again. */
  RESIDENT_CHECK_SECONDS: z.coerce.number().int().min(60).max(86_400).default(900),
  /** The most holding time one check can add: a longer silence between two checks is not counted in full. */
  RESIDENT_MAX_CREDIT_SECONDS: z.coerce.number().int().min(60).max(86_400).default(21_600),
  /** Counted holding time a Resident needs before it may vote in the Community Pick. Keeps a freshly funded wallet from voting. */
  RESIDENT_VOTE_MIN_SECONDS: z.coerce.number().int().min(0).max(31_536_000).default(86_400),
  /** Free snowballs each Resident may throw per UTC day in Snowball Battles. Cannot be bought. */
  SNOWBALLS_PER_DAY: z.coerce.number().int().min(1).max(20).default(3),
  /** Comma-separated V2 features to switch off: map, community-pick, battles, terminal, wrapped. */
  V2_DISABLED_FEATURES: z.string().max(200).default(""),
  MAX_PRIORITY_FEE_MICROLAMPORTS: z.coerce.number().int().min(0).default(200_000),

  API_PORT: z.coerce.number().int().default(4000),
  SIGNER_PORT: z.coerce.number().int().default(4100),
  WORKER_PORT: z.coerce.number().int().default(4200),
  INDEXER_PORT: z.coerce.number().int().default(4300),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
  /**
   * Who receives distributions. "enrolled": wallets that signed up on the site, each once per
   * campaign. "holders": every wallet holding the campaign's token, in proportion to its
   * balance, every round; holders can opt out on the site. "burn": nobody — the vault buys the
   * token back, locks it and burns it (Seal: the whole block at once; Fracture: half now, the
   * rest stays locked until the next Seal).
   */
  RECIPIENT_MODE: z.enum(["enrolled", "holders", "burn"]).default("enrolled"),
  /**
   * false (default): what enters a vault stays in the coin. A campaign cannot be closed and
   * nothing is ever paid back to its creator; the vault only buys the token and distributes it.
   * true: a creator can close a campaign and receive what is left in its vault. The signing
   * service has its own switch (SIGNER_REFUNDS_ENABLED) and refuses refunds unless that is on too.
   */
  CREATOR_REFUNDS_ENABLED: bool,
  /**
   * Coins paired with something other than SOL (USDC, a tokenised stock, another coin…).
   * Off by default, and while it is off nothing behaves differently: such coins are refused
   * at registration and every instruction is built for SOL as before. Work in progress; see
   * docs/PAIRING.md for what is built and confirmed.
   */
  PAIRING_ENABLED: bool,
  /**
   * Who may launch or register a paired coin while pairing is on. "owner" (the default): only
   * the OWNER wallets in ADMIN_WALLETS, for testing with real coins before anyone else can lock
   * fees to a vault. "public": everyone.
   */
  PAIRING_ACCESS: z.enum(["owner", "public"]).default("owner"),
  /**
   * Where the pair picker's logos, market cap and liquidity come from: DexScreener's public API
   * (no key). Display only. "off" shows names without logos or figures.
   */
  PAIR_MARKET_DATA: z.enum(["dexscreener", "off"]).default("dexscreener"),
  /**
   * The mint of the platform's main token. Its campaign vault is the central vault: the main
   * token routes 100% of its creator fees there, and every other coin routes
   * CENTRAL_FEE_SHARE_BPS of its creator fees there. Unset: the central vault does not exist.
   */
  MAIN_TOKEN_MINT: optionalString,
  /**
   * Share of each other coin's creator fees that the "lock fees" button sends to the central
   * vault, in basis points (3000 = 30%; the coin's own vault gets the rest). 0: no central
   * share, every coin routes 100% to its own vault. While this is above 0 and the central
   * vault does not exist yet, the button refuses to lock anything, because a lock is permanent.
   */
  CENTRAL_FEE_SHARE_BPS: z.coerce.number().int().min(0).max(9_000).default(3_000),
  DEMO_MODE: bool,


  /** Pinata API JWT: lets the launch page store token images and metadata on public IPFS. */
  PINATA_JWT: optionalString,
  /** Gateway used in stored links: <gateway>/<cid>. */
  IPFS_GATEWAY_URL: z.string().url().default("https://ipfs.io/ipfs"),

  STRIPE_SECRET_KEY: optionalString,
  STRIPE_WEBHOOK_SECRET: optionalString,
  SENTRY_DSN: optionalString,
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
});

export type Env = z.infer<typeof EnvSchema>;

export class EnvError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment:\n  - ${issues.join("\n  - ")}`);
    this.name = "EnvError";
  }
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new EnvError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const env = parsed.data;
  const issues: string[] = [];
  if (env.NODE_ENV === "production" && env.DEMO_MODE) issues.push("DEMO_MODE must be false in production");
  if (env.DISTRIBUTION_EXECUTION_ENABLED && env.SIGNER_PROVIDER !== "remote") {
    issues.push("DISTRIBUTION_EXECUTION_ENABLED requires SIGNER_PROVIDER=remote");
  }
  if (env.SIGNER_PROVIDER === "remote" && (!env.SIGNER_SERVICE_URL || !env.SIGNER_AUTH_TOKEN)) {
    issues.push("SIGNER_PROVIDER=remote requires SIGNER_SERVICE_URL and SIGNER_AUTH_TOKEN");
  }
  if (env.MAINNET_EXECUTION_ENABLED && env.MAINNET_EXECUTION_ACK !== MAINNET_ACK_PHRASE) {
    issues.push(`MAINNET_EXECUTION_ENABLED requires MAINNET_EXECUTION_ACK=${MAINNET_ACK_PHRASE}`);
  }
  if (issues.length) throw new EnvError(issues);
  return env;
}

export type ExecutionBlock =
  | "EXECUTION_DISABLED"
  | "MAINNET_NOT_ENABLED"
  | "MAINNET_NOT_AUTHORIZED_BY_OPERATOR"
  | "GLOBAL_PAUSE"
  | "SWAPS_DISABLED";

export interface OperatorSwitches {
  /** SystemConfiguration `execution.globalPause`. */
  globalPause: boolean;
  /** SystemConfiguration `execution.swapsDisabled`. */
  swapsDisabled: boolean;
  /** SystemConfiguration `execution.mainnetAuthorizedBy` — wallet of the OWNER who activated mainnet, or null. */
  mainnetAuthorizedBy: string | null;
}

/**
 * The single gate every spending code path must pass. Real SOL can only move when
 * the environment enables it AND (on mainnet) both the acknowledgement variable and
 * an OWNER activation recorded in the database are present.
 */
export function executionBlocks(env: Env, switches: OperatorSwitches): ExecutionBlock[] {
  const blocks: ExecutionBlock[] = [];
  if (!env.DISTRIBUTION_EXECUTION_ENABLED) blocks.push("EXECUTION_DISABLED");
  if (env.NEXT_PUBLIC_SOLANA_NETWORK === "mainnet-beta") {
    if (!env.MAINNET_EXECUTION_ENABLED || env.MAINNET_EXECUTION_ACK !== MAINNET_ACK_PHRASE) blocks.push("MAINNET_NOT_ENABLED");
    if (!switches.mainnetAuthorizedBy) blocks.push("MAINNET_NOT_AUTHORIZED_BY_OPERATOR");
  }
  if (switches.globalPause) blocks.push("GLOBAL_PAUSE");
  if (switches.swapsDisabled) blocks.push("SWAPS_DISABLED");
  return blocks;
}

export type AdminRole = "OWNER" | "OPERATOR" | "VIEWER";

export function parseAdminWallets(raw: string): Map<string, AdminRole> {
  const map = new Map<string, AdminRole>();
  for (const entry of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [address, role = "VIEWER"] = entry.split(":");
    if (!address) continue;
    if (role !== "OWNER" && role !== "OPERATOR" && role !== "VIEWER") throw new EnvError([`ADMIN_WALLETS: unknown role "${role}"`]);
    map.set(address, role);
  }
  return map;
}
