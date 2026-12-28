import { LiteSvmChainReader, MemorySpendLog } from "@holderflow/blockchain/testing";
import { DEAD_ADDRESS, ERC20_ABI, FLAP_XLAYER, PORTAL_TRADE_ABI } from "@holderflow/xlayer";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeFunctionData, getAddress, parseTransaction, recoverTransactionAddress, zeroAddress, type Hex, type TransactionSerializedLegacy } from "viem";
import { describe, expect, it } from "vitest";
import { buildSignerApp } from "./app";
import { EncryptedFileKeyStore, LocalAesEncryptor } from "./keystore";
import { XLayerVault, type XLayerLimits } from "./xlayer";

/**
 * The Big DAM's vault on X Layer, inside the signing service. Every signature it gives is
 * decoded here and checked for what it really is: which chain, which contract, which call,
 * which recipient, how much.
 */
const OKB = 10n ** 18n;
const masterKey = Buffer.alloc(32, 7).toString("base64");
const TOKEN = "t".repeat(40);
const auth = { authorization: `Bearer ${TOKEN}` };
const MAIN = getAddress("0x00000000000000000000000000000000000a7777");
const LIMITS: XLayerLimits = { mainToken: MAIN, signingEnabled: true, maxBuyWei: OKB, maxDailyWei: 2n * OKB, maxGas: 1_500_000n, maxGasPriceWei: 100n * 10n ** 9n };

function setup(limits: Partial<XLayerLimits> = {}, clock = { ms: Date.UTC(2026, 11, 28) }) {
  const dir = mkdtempSync(join(tmpdir(), "hf-xsigner-"));
  const audit: Array<Record<string, unknown>> = [];
  const vault = new XLayerVault(join(dir, "xlayer"), new LocalAesEncryptor(masterKey), { ...LIMITS, ...limits }, (entry) => audit.push(entry), () => clock.ms);
  const app = buildSignerApp({
    xlayer: vault,
    reader: new LiteSvmChainReader(),
    keys: new EncryptedFileKeyStore(join(dir, "keys"), new LocalAesEncryptor(masterKey)),
    spendLog: new MemorySpendLog(),
    limits: { maxLamportsPerTransaction: 1n, maxLamportsPerDay: 1n, maxPriorityFeeMicroLamports: 1n, maxComputeUnits: 1, allowedVenuePrograms: new Set() },
    authToken: TOKEN,
    haltFile: join(dir, "HALT"),
    auditFile: join(dir, "audit.jsonl"),
  });
  return { dir, vault, app, audit, clock };
}
const envelope = { nonce: 3, gas: 300_000n, gasPrice: 10n ** 9n };
/** A signed transaction read back as what it is: chain, contract (checksummed), OKB carried (nothing when the field is left out), call data. */
const read = (raw: Hex) => {
  const tx = parseTransaction(raw);
  return { type: tx.type, chainId: tx.chainId, to: getAddress(tx.to!), value: tx.value ?? 0n, nonce: tx.nonce, gas: tx.gas, gasPrice: tx.gasPrice, data: tx.data! };
};
const buy = (amountWei: bigint, minTokensOut = 1_000n) => ({ kind: "BUY" as const, amountWei, minTokensOut });

describe("the vault's key", () => {
  it("is made once, kept encrypted, and survives a restart with the same address", async () => {
    const { dir, vault } = setup();
    expect(vault.address()).toBeNull();
    const first = await vault.create();
    expect(first.created).toBe(true);
    expect(first.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(await vault.create()).toEqual({ address: first.address, created: false });
    const file = readFileSync(join(dir, "xlayer", "big-dam.json"), "utf8");
    // What is on disk is the address and ciphertext. A 32-byte key written out in hex would be 64 hex characters in a row.
    expect(file).not.toMatch(/[0-9a-f]{64}/i);
    expect(Object.keys(JSON.parse(file)).sort()).toEqual(["address", "ciphertext", "createdAt", "encryptor", "iv", "tag"]);
    const again = new XLayerVault(join(dir, "xlayer"), new LocalAesEncryptor(masterKey), LIMITS, () => undefined);
    expect(again.address()).toBe(first.address);
    expect(await again.verify()).toBe(true);
    // It lives beside the Solana keys, not among them: their start-up check reads every file in `keys`.
    expect(readdirSync(dir).sort()).toEqual(["keys", "xlayer"]);
  });

  it("is refused by a wrong master key, and by a file whose address was changed", async () => {
    const { dir, vault } = setup();
    await vault.create();
    const wrong = new XLayerVault(join(dir, "xlayer"), new LocalAesEncryptor(Buffer.alloc(32, 9).toString("base64")), LIMITS, () => undefined);
    expect(await wrong.verify()).toBe(false);
    const path = join(dir, "xlayer", "big-dam.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), address: "0x00000000000000000000000000000000000000Aa" }));
    expect(await vault.verify()).toBe(false);
    await expect(vault.sign(buy(OKB / 10n), envelope)).rejects.toThrow();
  });
});

describe("what it signs", () => {
  it("a buy: X Layer only, to Flap's Portal, OKB for the main token, signed by the vault", async () => {
    const { vault, audit } = setup();
    const { address } = await vault.create();
    const raw = await vault.sign(buy(OKB / 2n, 485_000n), envelope);
    const tx = read(raw);
    expect(tx).toMatchObject({ chainId: 196, to: FLAP_XLAYER.portal, value: OKB / 2n, nonce: 3, gas: 300_000n, gasPrice: 10n ** 9n, type: "legacy" });
    const call = decodeFunctionData({ abi: PORTAL_TRADE_ABI, data: tx.data });
    expect(call.functionName).toBe("swapExactInput");
    expect(call.args![0]).toEqual({ inputToken: zeroAddress, outputToken: MAIN, inputAmount: OKB / 2n, minOutputAmount: 485_000n, permitData: "0x" });
    expect(await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerializedLegacy })).toBe(address);
    expect(audit.at(-1)).toMatchObject({ kind: "XLAYER_BUY", outcome: "SIGNED", token: MAIN, to: FLAP_XLAYER.portal, amountWei: (OKB / 2n).toString() });
  });

  it("a burn: the main token to the dead address, with no OKB", async () => {
    const { vault } = setup();
    await vault.create();
    const tx = read(await vault.sign({ kind: "BURN", amount: 123_456n }, envelope));
    expect(tx).toMatchObject({ chainId: 196, to: MAIN, value: 0n });
    const call = decodeFunctionData({ abi: ERC20_ABI, data: tx.data });
    expect([call.functionName, call.args]).toEqual(["transfer", [DEAD_ADDRESS, 123_456n]]);
  });

  it("nothing while signing is off, with no main token, or with no vault", async () => {
    const off = setup({ signingEnabled: false });
    await off.vault.create();
    await expect(off.vault.sign(buy(OKB / 10n), envelope)).rejects.toThrow("switched off");
    expect(off.audit.at(-1)).toMatchObject({ outcome: "REJECTED" });
    const noToken = setup({ mainToken: null });
    await noToken.vault.create();
    await expect(noToken.vault.sign({ kind: "BURN", amount: 1n }, envelope)).rejects.toThrow("No main token");
    await expect(setup().vault.sign(buy(OKB / 10n), envelope)).rejects.toThrow("No vault");
  });

  it("no buy above the single-buy limit or past the 24-hour limit, and the day rolls", async () => {
    const { vault, clock, dir } = setup();
    await vault.create();
    await expect(vault.sign(buy(OKB + 1n), envelope)).rejects.toThrow("larger than this signer allows");
    await vault.sign(buy(OKB), envelope);
    await vault.sign(buy(OKB), { ...envelope, nonce: 4 });
    await expect(vault.sign(buy(OKB / 10n), { ...envelope, nonce: 5 })).rejects.toThrow("24-hour limit");
    // A restart does not forget what was spent.
    const restarted = new XLayerVault(join(dir, "xlayer"), new LocalAesEncryptor(masterKey), LIMITS, () => undefined, () => clock.ms);
    await expect(restarted.sign(buy(OKB / 10n), envelope)).rejects.toThrow("24-hour limit");
    // Burns are not buys: they are never held back by the spending limit.
    await vault.sign({ kind: "BURN", amount: 5n }, envelope);
    clock.ms += 86_400_001;
    await vault.sign(buy(OKB / 10n), { ...envelope, nonce: 6 });
  });

  it("no gas limit or gas price above its ceilings, so fees cannot be used to drain the vault", async () => {
    const { vault } = setup();
    await vault.create();
    await expect(vault.sign(buy(OKB / 10n), { ...envelope, gas: 1_500_001n })).rejects.toThrow("gas limit");
    await expect(vault.sign(buy(OKB / 10n), { ...envelope, gasPrice: 101n * 10n ** 9n })).rejects.toThrow("gas price");
    await expect(vault.sign(buy(OKB / 10n, 0n), envelope)).rejects.toThrow("least amount out");
  });
});

describe("over the signer's API", () => {
  const body = (intent: Record<string, string>) => ({ intent, nonce: 0, gas: "300000", gasPrice: "1000000000" });

  it("needs the access token, makes the vault once, and has no way to read the key or sign anything else", async () => {
    const { app } = setup();
    expect((await app.inject({ method: "POST", url: "/v1/x/vault" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/v1/x/vault", headers: auth })).statusCode).toBe(404);
    const made = (await app.inject({ method: "POST", url: "/v1/x/vault", headers: auth })).json<{ address: string; created: boolean }>();
    expect(made.created).toBe(true);
    expect((await app.inject({ method: "POST", url: "/v1/x/vault", headers: auth })).json()).toEqual({ address: made.address, created: false });
    expect((await app.inject({ method: "GET", url: "/v1/x/vault", headers: auth })).json()).toEqual({ address: made.address });
    expect((await app.inject({ method: "GET", url: "/health" })).json<{ features: string[] }>().features).toContain("xlayer-vault");
    for (const url of ["/v1/x/vault/key", "/v1/x/vault/export", "/v1/x/sign-message", "/v1/x/transfer"]) {
      expect((await app.inject({ method: "POST", url, headers: auth, payload: {} })).statusCode, url).toBe(404);
    }
  });

  it("signs from numbers alone, and rejects a request that carries a recipient, a token or a transaction of its own", async () => {
    const { app } = setup();
    await app.inject({ method: "POST", url: "/v1/x/vault", headers: auth });
    const ok = await app.inject({ method: "POST", url: "/v1/x/sign", headers: auth, payload: body({ kind: "BUY", amountWei: (OKB / 4n).toString(), minTokensOut: "1000" }) });
    expect(ok.statusCode).toBe(200);
    const tx = read(ok.json<{ transaction: Hex }>().transaction);
    expect(tx).toMatchObject({ chainId: 196, to: FLAP_XLAYER.portal, value: OKB / 4n });
    // Extra fields are not part of the request: they are dropped, and the transaction is still the signer's own.
    const sneaky = await app.inject({ method: "POST", url: "/v1/x/sign", headers: auth, payload: { ...body({ kind: "BURN", amount: "5", to: "0x00000000000000000000000000000000000000Aa", token: "0x00000000000000000000000000000000000000Bb" }), transaction: "0xdeadbeef", chainId: 1 } });
    expect(sneaky.statusCode).toBe(200);
    const burn = read(sneaky.json<{ transaction: Hex }>().transaction);
    expect(burn).toMatchObject({ chainId: 196, to: MAIN, value: 0n });
    expect(decodeFunctionData({ abi: ERC20_ABI, data: burn.data }).args).toEqual([DEAD_ADDRESS, 5n]);
    for (const bad of [body({ kind: "SEND", amount: "5" }), body({ kind: "BUY", amountWei: "-1", minTokensOut: "1" }), body({ kind: "BUY", amountWei: "1" }), { ...body({ kind: "BURN", amount: "5" }), nonce: -1 }]) {
      expect((await app.inject({ method: "POST", url: "/v1/x/sign", headers: auth, payload: bad })).statusCode).toBe(400);
    }
    const tooBig = await app.inject({ method: "POST", url: "/v1/x/sign", headers: auth, payload: body({ kind: "BUY", amountWei: (2n * OKB).toString(), minTokensOut: "1" }) });
    expect(tooBig.statusCode).toBe(422);
    expect(tooBig.json<{ error: string }>().error).toContain("larger than this signer allows");
  });

  it("stops with the rest of the signer when it is halted", async () => {
    const { app } = setup();
    await app.inject({ method: "POST", url: "/v1/x/vault", headers: auth });
    await app.inject({ method: "POST", url: "/v1/halt", headers: auth });
    expect((await app.inject({ method: "POST", url: "/v1/x/sign", headers: auth, payload: body({ kind: "BURN", amount: "5" }) })).statusCode).toBe(422);
    expect((await app.inject({ method: "GET", url: "/health" })).json<{ status: string }>().status).toBe("halted");
  });
});
