import { defineConfig } from "@playwright/test";

/**
 * End-to-end tests run against a locally running stack that was filled by the local
 * pipeline run (see docs/TESTING.md):
 *   pnpm --filter @holderflow/testing run dev-db
 *   pnpm --filter @holderflow/testing run local-pipeline
 *   API + web started with NEXT_PUBLIC_SOLANA_NETWORK=localnet
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    // Uses the installed Chrome when PLAYWRIGHT_CHANNEL=chrome (no browser download needed).
    channel: process.env.PLAYWRIGHT_CHANNEL,
    launchOptions: { args: ["--no-sandbox"] },
    trace: "retain-on-failure",
  },
});
