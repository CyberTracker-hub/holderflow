/**
 * Preflight check of a configured deployment. Reads only; signs and sends nothing.
 *
 *   pnpm preflight            connectivity and configuration
 *   pnpm preflight <mint>     additionally checks one token end to end
 */
import { loadEnv } from "@holderflow/config";
import { createRuntime, formatPreflight, runPreflight, silentLogger } from "@holderflow/engine";

const env = loadEnv();
const runtime = createRuntime(env, silentLogger);
let failed = true;
try {
  const checks = await runPreflight(env, runtime, { mint: process.argv[2] });
  console.log(formatPreflight(checks));
  failed = checks.some((c) => c.status === "FAIL");
} finally {
  await runtime.close();
}
process.exit(failed ? 1 : 0);
