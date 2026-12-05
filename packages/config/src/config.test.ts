import { describe, expect, it } from "vitest";
import { EnvError, MAINNET_ACK_PHRASE, executionBlocks, loadEnv, parseAdminWallets } from "./index";

const base = {
  DATABASE_URL: "postgresql://u:p@localhost:5432/db",
  REDIS_URL: "redis://localhost:6379",
  SOLANA_RPC_URL: "https://api.devnet.solana.com",
  SESSION_SECRET: "x".repeat(32),
};
const switches = { globalPause: false, swapsDisabled: false, mainnetAuthorizedBy: null };

describe("environment", () => {
  it("defaults to devnet with every execution switch off", () => {
    const env = loadEnv(base);
    expect(env.NEXT_PUBLIC_SOLANA_NETWORK).toBe("devnet");
    expect(env.DISTRIBUTION_EXECUTION_ENABLED).toBe(false);
    expect(env.MAINNET_EXECUTION_ENABLED).toBe(false);
    expect(env.MAX_ROUND_SOL).toBe(500_000_000n);
    expect(executionBlocks(env, switches)).toEqual(["EXECUTION_DISABLED"]);
  });

  it("treats empty limit variables as unset", () => {
    expect(loadEnv({ ...base, MAX_ROUND_SOL: "", MAX_SLIPPAGE_BPS: "" }).MAX_SLIPPAGE_BPS).toBe(300n);
  });

  it("has no deployment-wide daily ceiling unless one is configured", () => {
    expect(loadEnv(base).MAX_DAILY_SOL).toBeNull();
    expect(loadEnv({ ...base, MAX_DAILY_SOL: "unlimited" }).MAX_DAILY_SOL).toBeNull();
    expect(loadEnv({ ...base, MAX_DAILY_SOL: "" }).MAX_DAILY_SOL).toBeNull();
    expect(loadEnv({ ...base, MAX_DAILY_SOL: "12.5" }).MAX_DAILY_SOL).toBe(12_500_000_000n);
    expect(() => loadEnv({ ...base, MAX_DAILY_SOL: "lots" })).toThrow(EnvError);
  });

  it("refuses mainnet execution without the acknowledgement phrase", () => {
    expect(() => loadEnv({ ...base, MAINNET_EXECUTION_ENABLED: "true" })).toThrow(EnvError);
  });

  it("refuses execution without an isolated signer", () => {
    expect(() => loadEnv({ ...base, DISTRIBUTION_EXECUTION_ENABLED: "true" })).toThrow(/SIGNER_PROVIDER/);
  });

  it("still blocks mainnet until an owner activates it in the database", () => {
    const env = loadEnv({
      ...base,
      NEXT_PUBLIC_SOLANA_NETWORK: "mainnet-beta",
      DISTRIBUTION_EXECUTION_ENABLED: "true",
      MAINNET_EXECUTION_ENABLED: "true",
      MAINNET_EXECUTION_ACK: MAINNET_ACK_PHRASE,
      SIGNER_PROVIDER: "remote",
      SIGNER_SERVICE_URL: "http://signer:4100",
      SIGNER_AUTH_TOKEN: "t".repeat(32),
    });
    expect(executionBlocks(env, switches)).toEqual(["MAINNET_NOT_AUTHORIZED_BY_OPERATOR"]);
    expect(executionBlocks(env, { ...switches, mainnetAuthorizedBy: "Owner111" })).toEqual([]);
    expect(executionBlocks(env, { globalPause: true, swapsDisabled: true, mainnetAuthorizedBy: "Owner111" })).toEqual(["GLOBAL_PAUSE", "SWAPS_DISABLED"]);
  });

  it("parses admin wallets with roles", () => {
    expect(parseAdminWallets("A:OWNER, B:OPERATOR,C").get("C")).toBe("VIEWER");
    expect(() => parseAdminWallets("A:ROOT")).toThrow();
  });
});
