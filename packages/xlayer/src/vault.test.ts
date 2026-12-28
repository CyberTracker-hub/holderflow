import { decodeFunctionData, encodeFunctionResult, getAddress, zeroAddress, type Hex } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import { DEAD_ADDRESS, ERC20_ABI, FLAP_XLAYER, PORTAL_TRADE_ABI } from "./index";
import { buildVaultTx, runBuybackPass, type BuybackConfig, type TxEnvelope, type VaultAction, type VaultChain, type VaultIntent, type VaultSigner, type VaultStore } from "./vault";

/**
 * The Big DAM's vault: what its key may sign, and the pass that settles, burns and buys.
 * X Layer and Flap's Portal are a scripted chain; nothing here touches a network.
 */
const OKB = 10n ** 18n;
const VAULT = getAddress("0x00000000000000000000000000000000000da001");
const MAIN = getAddress("0x00000000000000000000000000000000000a7777");

const world = { okb: 0n, tokens: 0n, status: 1, landed: 0, pending: 0, receipts: new Map<string, boolean | null>(), sent: [] as Hex[], native: true };
const signed: Array<{ intent: VaultIntent; envelope: TxEnvelope }> = [];
let actions: VaultAction[] = [];
let now = 1_000;

const chain: VaultChain = {
  call: async (to, data) => {
    if (to.toLowerCase() === MAIN.toLowerCase()) return encodeFunctionResult({ abi: ERC20_ABI, functionName: "balanceOf", result: world.tokens });
    const { functionName } = decodeFunctionData({ abi: PORTAL_TRADE_ABI, data });
    if (functionName !== "getTokenV8Safe") throw new Error(`unexpected read ${functionName}`);
    return encodeFunctionResult({ abi: PORTAL_TRADE_ABI, functionName, result: { status: world.status, reserve: 12n * OKB, circulatingSupply: 1n, price: 0n, tokenVersion: 6, r: 0n, h: 0n, k: 0n, dexSupplyThresh: 2n, quoteTokenAddress: world.native ? zeroAddress : MAIN, nativeToQuoteSwapEnabled: false, extensionID: `0x${"00".repeat(32)}`, buyTaxRate: 500n, sellTaxRate: 500n, pool: zeroAddress, progress: 0n, lpFeeProfile: 0, dexId: 0 } });
  },
  callAs: async (to, data, from) => {
    expect(to).toBe(FLAP_XLAYER.portal);
    expect(from).toBe(VAULT);
    const { functionName, args } = decodeFunctionData({ abi: PORTAL_TRADE_ABI, data });
    expect(functionName).toBe("quoteExactInput");
    // 1,000 tokens per OKB.
    return encodeFunctionResult({ abi: PORTAL_TRADE_ABI, functionName: "quoteExactInput", result: (args![0] as { inputAmount: bigint }).inputAmount * 1_000n });
  },
  balance: async () => world.okb,
  nonces: async () => ({ pending: world.pending, landed: world.landed }),
  gasPrice: async () => 100n,
  estimateGas: async () => 200_000n,
  send: async (raw) => {
    world.sent.push(raw);
    const hash = `0x${String(world.sent.length).padStart(64, "0")}` as Hex;
    world.receipts.set(hash, null);
    return hash;
  },
  receipt: async (hash) => world.receipts.get(hash) ?? null,
};
const signer: VaultSigner = {
  address: async () => VAULT,
  sign: async (intent, envelope) => {
    signed.push({ intent, envelope });
    return `0xsigned${signed.length}` as Hex;
  },
};
const store: VaultStore = {
  open: async () => actions.filter((a) => a.status === "SENT"),
  record: async (action) => {
    const row = { ...action, id: `a${actions.length + 1}` };
    actions.push(row);
    return row;
  },
  settle: async (id, status) => {
    actions = actions.map((a) => (a.id === id ? { ...a, status } : a));
  },
  spentWei: async () => actions.filter((a) => a.kind === "BUY" && a.status !== "FAILED").reduce((sum, a) => sum + a.okbWei, 0n),
};
const config: BuybackConfig = { mainToken: MAIN, gasReserveWei: OKB / 50n, minBuyWei: OKB / 20n, maxBuyWei: OKB / 2n, slippageBps: 300, shareBps: 10_000 };
const pass = (overrides: Partial<BuybackConfig> = {}, as: VaultSigner = signer) => runBuybackPass({ chain, signer: as, store, config: { ...config, ...overrides }, now: () => now++ });
/** The last transaction lands; the chain's state moves as that transaction would move it. */
const land = (ok = true) => {
  const hash = `0x${String(world.sent.length).padStart(64, "0")}`;
  world.receipts.set(hash, ok);
  world.landed += 1;
  world.pending = world.landed;
  const last = signed.at(-1)!.intent;
  if (!ok) return;
  if (last.kind === "BUY") {
    world.okb -= last.amountWei;
    world.tokens += last.amountWei * 1_000n;
  } else world.tokens -= last.amount;
};

beforeEach(() => {
  Object.assign(world, { okb: 0n, tokens: 0n, status: 1, landed: 0, pending: 0, native: true });
  world.receipts.clear();
  world.sent.length = 0;
  signed.length = 0;
  actions = [];
});

describe("what the vault's key may sign", () => {
  it("a buy is OKB to Flap's Portal for the main token, with a floor on what comes back", () => {
    const tx = buildVaultTx({ kind: "BUY", amountWei: OKB, minTokensOut: 970n }, MAIN.toLowerCase());
    expect(tx).toMatchObject({ chainId: 196, to: FLAP_XLAYER.portal, value: OKB });
    const call = decodeFunctionData({ abi: PORTAL_TRADE_ABI, data: tx.data });
    expect(call.functionName).toBe("swapExactInput");
    expect(call.args![0]).toEqual({ inputToken: zeroAddress, outputToken: MAIN, inputAmount: OKB, minOutputAmount: 970n, permitData: "0x" });
  });

  it("a burn sends the main token to the dead address and carries no OKB", () => {
    const tx = buildVaultTx({ kind: "BURN", amount: 5n }, MAIN);
    expect(tx).toMatchObject({ chainId: 196, to: MAIN, value: 0n });
    const call = decodeFunctionData({ abi: ERC20_ABI, data: tx.data });
    expect([call.functionName, call.args]).toEqual(["transfer", [DEAD_ADDRESS, 5n]]);
  });

  it("refuses a buy with no floor, and amounts of nothing", () => {
    expect(() => buildVaultTx({ kind: "BUY", amountWei: OKB, minTokensOut: 0n }, MAIN)).toThrow("least it accepts");
    expect(() => buildVaultTx({ kind: "BUY", amountWei: 0n, minTokensOut: 1n }, MAIN)).toThrow();
    expect(() => buildVaultTx({ kind: "BURN", amount: 0n }, MAIN)).toThrow();
    expect(() => buildVaultTx({ kind: "BURN", amount: 1n }, "not-an-address")).toThrow();
  });
});

describe("the pass", () => {
  it("does nothing without a vault, without a main token, or below the smallest buy", async () => {
    expect(await pass({}, { ...signer, address: async () => null })).toEqual({ did: "NOTHING", reason: "No vault has been made yet." });
    world.okb = OKB;
    expect(await pass({ mainToken: null })).toMatchObject({ did: "NOTHING", reason: "No main token is set, so the vault only gathers." });
    world.okb = OKB / 50n + OKB / 25n;
    expect(await pass()).toEqual({ did: "NOTHING", reason: "Not enough has gathered for a buy yet." });
    expect(signed).toHaveLength(0);
  });

  it("buys up to the largest buy, keeps the reserve, and asks for 3% under the quote at least", async () => {
    world.okb = OKB;
    const result = await pass();
    expect(result).toMatchObject({ did: "BOUGHT", okbWei: OKB / 2n, minTokens: ((OKB / 2n) * 1_000n * 9_700n) / 10_000n });
    expect(signed).toHaveLength(1);
    expect(signed[0]).toEqual({ intent: { kind: "BUY", amountWei: OKB / 2n, minTokensOut: ((OKB / 2n) * 1_000n * 9_700n) / 10_000n }, envelope: { nonce: 0, gas: 260_000n, gasPrice: 120n } });
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: "BUY", status: "SENT", okbWei: OKB / 2n, token: MAIN });
  });

  it("sends nothing new while the last transaction is unconfirmed, then burns before it buys again", async () => {
    world.okb = OKB;
    await pass();
    expect(await pass()).toMatchObject({ did: "WAITING" });
    expect(signed).toHaveLength(1);
    land();
    // The buy landed: the vault holds the tokens. The next pass burns all of them and buys nothing.
    const burn = await pass();
    expect(burn).toMatchObject({ did: "BURNED", tokens: (OKB / 2n) * 1_000n });
    expect(signed[1]).toMatchObject({ intent: { kind: "BURN", amount: (OKB / 2n) * 1_000n }, envelope: { nonce: 1 } });
    expect(actions.map((a) => [a.kind, a.status])).toEqual([["BUY", "LANDED"], ["BURN", "SENT"]]);
    land();
    // Then the rest: 0.5 OKB is left, 0.02 stays as reserve.
    expect(await pass()).toMatchObject({ did: "BOUGHT", okbWei: OKB / 2n - OKB / 50n });
    land();
    expect(await pass()).toMatchObject({ did: "BURNED" });
    land();
    expect(world.tokens).toBe(0n);
    expect(await pass()).toEqual({ did: "NOTHING", reason: "Not enough has gathered for a buy yet." });
    expect(world.okb).toBe(OKB / 50n);
  });

  it("with a share of half, spends half of what has come in and leaves the rest in the vault", async () => {
    world.okb = OKB + OKB / 50n;
    expect(await pass({ shareBps: 5_000, maxBuyWei: 10n * OKB })).toMatchObject({ did: "BOUGHT", okbWei: OKB / 2n });
    land();
    await pass({ shareBps: 5_000 });
    land();
    expect(await pass({ shareBps: 5_000 })).toEqual({ did: "NOTHING", reason: "Not enough has gathered for a buy yet." });
    expect(world.okb).toBe(OKB / 2n + OKB / 50n);
    // More comes in: half of the new OKB is spent, not half of everything again.
    world.okb += OKB;
    expect(await pass({ shareBps: 5_000, maxBuyWei: 10n * OKB })).toMatchObject({ did: "BOUGHT", okbWei: OKB / 2n });
  });

  it("does not count a failed buy as spent, and tries again", async () => {
    world.okb = OKB;
    await pass();
    land(false);
    expect(await pass()).toMatchObject({ did: "BOUGHT", okbWei: OKB / 2n });
    expect(actions.map((a) => a.status)).toEqual(["FAILED", "SENT"]);
    expect(signed[1]!.envelope.nonce).toBe(1);
  });

  it("signs nothing when the token has left the curve, is not priced in OKB, or a foreign transaction is waiting", async () => {
    world.okb = OKB;
    world.status = 4;
    expect(await pass()).toMatchObject({ did: "NOTHING", reason: expect.stringContaining("left Flap's curve") });
    world.status = 1;
    world.native = false;
    expect(await pass()).toMatchObject({ did: "NOTHING", reason: "The main token is not priced in OKB." });
    world.native = true;
    world.pending = 1;
    expect(await pass()).toMatchObject({ did: "NOTHING", reason: expect.stringContaining("transaction waiting") });
    expect(signed).toHaveLength(0);
    expect(world.sent).toHaveLength(0);
  });
});
