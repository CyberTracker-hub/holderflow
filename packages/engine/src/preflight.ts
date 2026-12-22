import { xCredentialsFrom } from "./social";
import { evaluateFeeRouting, JupiterAdapter, PROGRAM_IDS, inspectMint } from "@holderflow/blockchain";
import { executionBlocks, parseAdminWallets, type Env } from "@holderflow/config";
import { formatUnits } from "@holderflow/core";
import { getSwitches } from "@holderflow/database";
import { listMigrations } from "@holderflow/database/migrations";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { Runtime } from "./runtime";

/**
 * Preflight: checks, against the live services this deployment is configured to use, that
 * everything a campaign needs is actually reachable and behaves as the code expects.
 *
 * It only reads. It asks Jupiter for a real route and runs that route through the same
 * validation a purchase goes through, but nothing is signed and nothing is sent.
 */
export type PreflightStatus = "PASS" | "WARN" | "FAIL" | "SKIP";

export interface PreflightCheck {
  name: string;
  status: PreflightStatus;
  detail: string;
}

export interface PreflightOptions {
  /** A token mint to check end to end (your own token). Without it only connectivity is checked. */
  mint?: string;
  fetchImpl?: typeof fetch;
}

/** Genesis hashes identify a cluster; these two are fixed and published by every RPC provider. */
export const GENESIS_HASH: Record<string, string> = {
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
};

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const sol = (lamports: bigint | null): string => (lamports === null ? "unlimited" : `${formatUnits(lamports, 9)} SOL`);
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 300);

export async function runPreflight(env: Env, runtime: Runtime, options: PreflightOptions = {}): Promise<PreflightCheck[]> {
  const checks: PreflightCheck[] = [];
  const add = (name: string, status: PreflightStatus, detail: string) => void checks.push({ name, status, detail });
  const attempt = async (name: string, fn: () => Promise<[PreflightStatus, string]>) => {
    try {
      const [status, detail] = await fn();
      add(name, status, detail);
    } catch (error) {
      add(name, "FAIL", message(error));
    }
  };
  const network = env.NEXT_PUBLIC_SOLANA_NETWORK;
  const mainnet = network === "mainnet-beta";
  const fetchImpl = options.fetchImpl ?? fetch;
  const { db, redis, reader } = runtime;

  // --- Configuration -----------------------------------------------------------------
  {
    const problems: string[] = [];
    if (mainnet && env.NODE_ENV !== "production") problems.push(`NODE_ENV is "${env.NODE_ENV}" on mainnet; use production (secure cookies, proxy headers)`);
    for (const [name, url] of [["NEXT_PUBLIC_APP_URL", env.NEXT_PUBLIC_APP_URL], ["NEXT_PUBLIC_API_URL", env.NEXT_PUBLIC_API_URL], ["ADMIN_APP_URL", env.ADMIN_APP_URL]] as const) {
      if (mainnet && !url.startsWith("https://")) problems.push(`${name} must be an https:// address on mainnet`);
    }
    add("Configuration", problems.length ? "FAIL" : "PASS", problems.length ? problems.join("; ") : `network ${network}, NODE_ENV ${env.NODE_ENV}`);
  }

  await attempt("Operator wallets", async () => {
    const admins = parseAdminWallets(env.ADMIN_WALLETS);
    const owners = [...admins].filter(([, role]) => role === "OWNER");
    for (const [address] of admins) new PublicKey(address); // throws on a malformed address
    if (owners.length === 0) return ["FAIL", "ADMIN_WALLETS names no OWNER: nobody could authorize mainnet or use the emergency controls"];
    return ["PASS", `${owners.length} owner(s), ${admins.size - owners.length} other operator(s)`];
  });

  // --- Data stores -------------------------------------------------------------------
  await attempt("PostgreSQL", async () => {
    const expected = listMigrations().map((m) => m.name);
    const rows = await db.$queryRawUnsafe<Array<{ name: string }>>('SELECT "name" FROM "_hf_migrations"').catch(() => null);
    if (rows === null) return ["FAIL", "connected, but the schema is missing: run `pnpm db:deploy`"];
    const missing = expected.filter((name) => !rows.some((r) => r.name === name));
    return missing.length ? ["FAIL", `pending migrations: ${missing.join(", ")}`] : ["PASS", `${expected.length} migrations applied`];
  });

  await attempt("Redis", async () => {
    if ((await redis.ping()) !== "PONG") return ["FAIL", "no PONG"];
    const policy = (await redis.config("GET", "maxmemory-policy").catch(() => null)) as string[] | null;
    if (policy && policy[1] && policy[1] !== "noeviction") return ["WARN", `maxmemory-policy is "${policy[1]}"; the job queue needs "noeviction" or it can silently lose jobs`];
    return ["PASS", "reachable, noeviction"];
  });

  // --- Solana RPC --------------------------------------------------------------------
  const connection = reader.connection;
  await attempt("Solana RPC: cluster", async () => {
    const genesis = await connection.getGenesisHash();
    const expected = GENESIS_HASH[network];
    if (!expected) return ["PASS", `local cluster (genesis ${genesis.slice(0, 8)}…)`];
    if (genesis !== expected) return ["FAIL", `SOLANA_RPC_URL is not a ${network} endpoint (genesis ${genesis})`];
    return ["PASS", `${network}, slot ${await connection.getSlot("finalized")}`];
  });

  if (network !== "localnet") {
    await attempt("Solana RPC: transaction history", async () => {
      // Deposit verification reads finalized transactions by signature; some cheap endpoints do not serve them.
      const [latest] = await connection.getSignaturesForAddress(new PublicKey(PROGRAM_IDS.PUMP), { limit: 1 }, "finalized");
      if (!latest) return ["WARN", "the Pump program has no transactions on this cluster"];
      const tx = await reader.getTransaction(latest.signature);
      return tx ? ["PASS", "finalized transactions are readable"] : ["FAIL", "getTransaction returned nothing for a finalized signature; deposits could not be verified with this provider"];
    });

    await attempt("Pump programs", async () => {
      const ids = [PROGRAM_IDS.PUMP, PROGRAM_IDS.PUMP_AMM, PROGRAM_IDS.PUMP_FEES];
      const accounts = await reader.getMultipleAccounts(ids.map((id) => new PublicKey(id)));
      const missing = ids.filter((_, i) => !accounts[i]?.executable);
      return missing.length ? ["FAIL", `not deployed on this cluster: ${missing.join(", ")}`] : ["PASS", "Pump, Pump AMM and Pump Fees programs found"];
    });
  }

  // --- The token ---------------------------------------------------------------------
  let tokenProgram = TOKEN_PROGRAM_ID;
  let decimals = 6;
  if (options.mint) {
    await attempt(`Token ${options.mint.slice(0, 6)}…`, async () => {
      const report = await inspectMint(reader, options.mint!);
      if (!report.supported) return ["FAIL", report.issues.filter((i) => i.severity === "BLOCKING").map((i) => i.code).join(", ") || "not a supported mint"];
      tokenProgram = report.tokenProgram === "TOKEN_2022" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
      decimals = report.decimals ?? 6;
      const pump = await runtime.ctx.readPumpState(options.mint!);
      const adapter = runtime.ctx.adapters.find((a) => a.supports(pump));
      if (pump.venue === "NOT_PUMP") return ["FAIL", "this mint has no Pump bonding curve or pool: it is not a Pump.fun token"];
      if (!adapter) return ["FAIL", `venue ${pump.venue}: no purchase route is configured (is JUPITER_API_KEY set?)`];
      return ["PASS", `${report.symbol ?? "token"}, venue ${pump.venue}, creator ${pump.creator ?? "unknown"}, purchases via ${adapter.name}`];
    });
  } else {
    add("Token", "SKIP", "no mint given; pass one to check your own token: pnpm preflight <mint>");
  }

  // --- Creator fees ------------------------------------------------------------------
  await attempt("Creator fees", async () => {
    if (!(await runtime.ctx.signer.supports?.("collect-fees"))) {
      return ["WARN", "the signer runs an older version, so creator fees routed to a vault are not collected automatically. On the signer server: git pull && ./scripts/signer-up.sh"];
    }
    return ["PASS", "fees routed to a vault on Pump.fun are collected into it every few minutes"];
  });

  // --- Where vault funds can go -------------------------------------------------------
  await attempt("Vault funds", async () => {
    const signerRefuses = (await runtime.ctx.signer.refusesRefunds?.()) === true;
    if (env.CREATOR_REFUNDS_ENABLED) {
      return signerRefuses
        ? ["WARN", "CREATOR_REFUNDS_ENABLED is true, but the signer refuses refunds (SIGNER_REFUNDS_ENABLED is not true): a closed campaign's funds would stay in its vault"]
        : ["PASS", "a creator can close a campaign and receive what is left in its vault"];
    }
    return signerRefuses
      ? ["PASS", "what enters a vault stays in the coin: campaigns cannot be closed and the signer refuses any payout to a creator"]
      : ["WARN", "campaigns cannot be closed here, but the signer would still sign a refund if asked. Update it so it refuses too: on the signer server, git pull && ./scripts/signer-up.sh"];
  });

  // --- The central vault --------------------------------------------------------------
  await attempt("Central vault", async () => {
    const share = env.CENTRAL_FEE_SHARE_BPS;
    if (share === 0) return ["PASS", "no central share: the lock button sends 100% of a coin's creator fees to its own vault"];
    const percent = `${share / 100}%`;
    if (!env.MAIN_TOKEN_MINT) return ["WARN", `no main token is set, so the lock button locks nothing yet. When the main token exists: ./scripts/main-token.sh <mint>, then ./scripts/app-up.sh`];
    const main = await db.campaign.findFirst({ where: { mint: env.MAIN_TOKEN_MINT, state: { not: "CLOSED" } }, include: { vault: true } });
    if (!main?.vault) return ["WARN", `the main token ${env.MAIN_TOKEN_MINT.slice(0, 6)}… is not registered on the site yet, so the lock button locks nothing for other coins. Register it, then lock its fees on its page`];
    const routing = evaluateFeeRouting(await runtime.ctx.readPumpState(main.mint), main.vault.address);
    const own = routing.status === "ACTIVE" && routing.vaultShareBps === 10_000 && routing.locked;
    return own
      ? ["PASS", `central vault ${main.vault.address.slice(0, 6)}… receives 100% of the main token's creator fees (locked) and ${percent} from every coin that locks with the button`]
      : ["WARN", `central vault ${main.vault.address.slice(0, 6)}… exists and other coins lock ${percent} to it, but the main token's own creator fees are not locked to it yet (use the button on its page)`];
  });

  // --- Who is paid -------------------------------------------------------------------
  await attempt("Recipients", async () => {
    if (env.RECIPIENT_MODE === "burn") {
      if (await runtime.ctx.signer.supports?.("burn")) {
        return (await runtime.ctx.signer.refusesTransfers?.()) === true
          ? ["PASS", "nothing is handed out: each vault buys its token, keeps it locked and burns it, and the signer refuses to send a vault's tokens anywhere"]
          : ["WARN", "vaults buy, lock and burn, but the signer would still sign a transfer of a vault's tokens if asked. Make it burn-only: on the signer server, ./scripts/signer-burn-only.sh on && ./scripts/signer-up.sh"];
      }
      return ["FAIL", "RECIPIENT_MODE is burn, but the signer runs an older version and cannot burn, so no vault would buy anything. On the signer server: git pull && ./scripts/signer-up.sh"];
    }
    if (env.RECIPIENT_MODE !== "holders") return ["PASS", "only wallets that enrolled on the site are paid, each at most once per campaign"];
    if (!(await runtime.ctx.signer.supports?.("planned-amounts"))) {
      return ["FAIL", "RECIPIENT_MODE is holders, but the signer runs an older version and would refuse every payout. On the signer server: git pull && ./scripts/signer-up.sh"];
    }
    // Listing a token's holders is a heavier RPC call than anything else here; some providers refuse it.
    const campaign = options.mint ? null : await db.campaign.findFirst({ orderBy: { createdAt: "desc" }, include: { token: true } });
    const mint = options.mint ?? campaign?.mint;
    if (!mint) return ["PASS", "every holder is paid in proportion to its balance; the signer is up to date (no campaign yet to test the holder list with)"];
    const program = options.mint ? tokenProgram : new PublicKey(campaign!.token.tokenProgram);
    const holdings = await reader.getTokenHoldings(new PublicKey(mint), program);
    const holders = new Set(holdings.filter((h) => h.amount > 0n).map((h) => h.owner)).size;
    return ["PASS", `every holder is paid in proportion to its balance; the signer is up to date; ${mint.slice(0, 6)}… has ${holders} holding address(es) on chain right now`];
  });

  // --- Jupiter -----------------------------------------------------------------------
  if (!env.JUPITER_API_KEY) {
    add("Jupiter", mainnet ? "WARN" : "SKIP", "JUPITER_API_KEY is not set: tokens that have left the bonding curve cannot be bought");
  } else if (!mainnet) {
    add("Jupiter", "SKIP", "Jupiter serves mainnet only; it is checked when the network is mainnet-beta");
  } else {
    await attempt("Jupiter: live route", async () => {
      const mint = new PublicKey(options.mint ?? USDC_MINT);
      // A throwaway address stands in for a vault: a route is requested and inspected, never signed.
      const request = { vault: Keypair.generate().publicKey, mint, tokenProgram, decimals: options.mint ? decimals : 6, inputLamports: 10_000_000n, slippageBps: 100n, maxPriorityFeeMicroLamports: BigInt(env.MAX_PRIORITY_FEE_MICROLAMPORTS), maxComputeUnits: 1_400_000 };
      const adapter = new JupiterAdapter({ reader, signer: runtime.ctx.signer }, { baseUrl: env.JUPITER_API_URL, apiKey: env.JUPITER_API_KEY!, fetchImpl });
      const quote = await adapter.quote(request);
      const check = adapter.validateRoute(quote, request, { maxPriceImpactBps: env.MAX_PRICE_IMPACT_BPS, maxSlippageBps: env.MAX_SLIPPAGE_BPS, maxQuoteAgeMs: 15_000, requirePriceImpact: false }, Date.now());
      if (!check.ok) {
        const why = [...check.quoteRejections, ...check.violations.map((v) => `${v.rule} (${v.detail})`)].join("; ");
        // A route through another token needs a token account for that token, which the purchase rules never
        // allow. Jupiter chose such a route for this sample; the integration itself answered correctly, and a
        // real purchase offered a route like this is put off to the next cycle, not made.
        const viaAnotherToken = check.quoteRejections.length === 0 && check.violations.length > 0 && check.violations.every((v) => v.rule === "ATA_MINT");
        if (viaAnotherToken) return ["WARN", `Jupiter answered, but this sample route goes through another token, which the purchase rules refuse (${why}). A purchase offered such a route waits for the next cycle.`];
        // A rejected route for a thin token is the protection working; any other rejected USDC route means the integration is off.
        return [options.mint ? "WARN" : "FAIL", `route received but refused by the purchase rules: ${why}`];
      }
      return ["PASS", `0.01 SOL → ${quote.quote.expectedOut} base units, price impact ${quote.quote.priceImpactBps ?? "n/a"} bps, ${quote.instructions.length} instructions, all allowed`];
    });
  }

  // --- Signing service ---------------------------------------------------------------
  if (env.SIGNER_PROVIDER !== "remote") {
    add("Signing service", "FAIL", "SIGNER_PROVIDER is not \"remote\": campaigns cannot be registered and nothing can be executed");
  } else {
    await attempt("Signing service", async () => {
      const base = env.SIGNER_SERVICE_URL!;
      const health = await fetchImpl(new URL("/health", base), { signal: AbortSignal.timeout(8_000) });
      const body = (await health.json().catch(() => ({}))) as { status?: string };
      if (!health.ok) return ["FAIL", `health check answered ${health.status}`];
      if (body.status === "halted") return ["FAIL", "the signer is HALTED (emergency stop). Remove the HALT file on the signer server to resume."];
      // An empty signing request with the right token is refused as malformed (400); with a wrong token as unauthorized (401).
      const probe = await fetchImpl(new URL("/v1/sign", base), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.SIGNER_AUTH_TOKEN}` }, body: "{}", signal: AbortSignal.timeout(8_000) });
      if (probe.status === 401) return ["FAIL", "reachable, but SIGNER_AUTH_TOKEN does not match the signer's token"];
      if (probe.status !== 400) return ["WARN", `reachable; unexpected answer ${probe.status} to an empty request`];
      return ["PASS", `reachable at ${new URL(base).host}, token accepted`];
    });
  }

  // --- What will actually happen -------------------------------------------------------
  await attempt("Background services", async () => {
    const [worker, indexer] = await Promise.all([redis.get("hf:heartbeat:worker"), redis.get("hf:heartbeat:indexer")]);
    const down = [!worker && "worker", !indexer && "indexer"].filter(Boolean);
    return down.length ? ["WARN", `no heartbeat from: ${down.join(", ")} (fine if they are not started yet)`] : ["PASS", "worker and indexer are running"];
  });

  add("Deposit detection", env.HELIUS_WEBHOOK_SECRET ? "PASS" : "WARN", env.HELIUS_WEBHOOK_SECRET ? "webhook secret set; RPC polling runs as a fallback" : "no Helius webhook: deposits are found by polling every 20 seconds, which costs more RPC calls");

  {
    // Never contacts X: a preflight must not post. It only says whether the worker would.
    const keys = xCredentialsFrom(env);
    if (!env.X_POSTS_ENABLED) add("X posts", "SKIP", "off (X_POSTS_ENABLED=false): nothing is posted automatically");
    else if ("missing" in keys) add("X posts", "WARN", `switched on, but ${keys.missing.join(", ")} ${keys.missing.length === 1 ? "is" : "are"} not set: nothing will be posted`);
    else add("X posts", "PASS", `on: ${env.X_POSTS_SCOPE === "main" ? "the main token and village milestones" : "every coin"}, at most ${env.X_POSTS_MAX_PER_DAY} posts per 24 hours, a digest at most every ${env.X_POSTS_DIGEST_HOURS} h. Keys are checked by X when the first post is sent`);
  }
  add("Spending limits", "PASS", `per round ${sol(env.MAX_ROUND_SOL)}, per 24 hours ${sol(env.MAX_DAILY_SOL)}, slippage ≤ ${env.MAX_SLIPPAGE_BPS} bps, price impact ≤ ${env.MAX_PRICE_IMPACT_BPS} bps, ${sol(env.OPERATIONAL_RESERVE_SOL)} always left in each vault`);

  await attempt("Execution", async () => {
    const blocks = executionBlocks(env, await getSwitches(db));
    if (blocks.length === 0) return ["WARN", `SPENDING IS ON for ${network}: deposits to campaign vaults will be used`];
    return ["PASS", `spending is OFF (${blocks.join(", ")}). Deposits are recorded; nothing is bought or sent.`];
  });

  return checks;
}

export function formatPreflight(checks: PreflightCheck[]): string {
  const width = Math.max(...checks.map((c) => c.name.length));
  const lines = checks.map((c) => `${c.status.padEnd(4)}  ${c.name.padEnd(width)}  ${c.detail}`);
  const failed = checks.filter((c) => c.status === "FAIL").length;
  const warned = checks.filter((c) => c.status === "WARN").length;
  lines.push("", failed ? `${failed} check(s) FAILED. Fix them before going further.` : warned ? `No failures. ${warned} warning(s) to read.` : "All checks passed.");
  return lines.join("\n");
}
