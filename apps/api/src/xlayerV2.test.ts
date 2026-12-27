import { DAM_SPLIT, ERC20_ABI, FLAP_XLAYER, PORTAL_TRADE_ABI, TAX_PROCESSOR_ABI, TAX_TOKEN_ABI, TRADE_TOPICS } from "@holderflow/xlayer";
import Fastify, { type FastifyInstance } from "fastify";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, getAddress, zeroAddress, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { XChain, XLayerApi, XLayerToken } from "./routes/xlayer";
import { DemoXState, X_DEMO_WALLET, registerXLayerV2Routes } from "./routes/xlayerV2";

/**
 * V2 on X Layer. In the demo: a simulated curve, wallet and tape. On a "real" server: a chain
 * under the test's control that answers as Flap's Portal and a token's contracts would, so
 * that what is read, quoted and handed to a wallet can be checked without a network.
 */
const OKB = 10n ** 18n;
const BIG_DAM = "0x1111111111111111111111111111111111111111";
const TOKEN = getAddress("0x00000000000000000000000000000000aaaa7777");
const PROCESSOR = getAddress("0x00000000000000000000000000000000bbbb0001");
const TRADER = getAddress("0x2222222222222222222222222222222222222222");
let now = Date.UTC(2026, 11, 27, 12);
const token: XLayerToken = { address: TOKEN, creator: "0x3333333333333333333333333333333333333333", name: "River Otter", symbol: "OTTER", meta: "cid", taxBuyBps: 500, taxSellBps: 500, txHash: `0x${"ab".repeat(32)}`, firstBuyWei: "0", createdAtMs: now - 3 * 86_400_000, simulated: false };
const state = new DemoXState();

function api(simulated: boolean, facts: XLayerApi["facts"]): XLayerApi {
  const rows = new Map<string, XLayerToken>([[TOKEN.toLowerCase(), { ...token, simulated }]]);
  return { bigDam: BIG_DAM, simulated, store: { list: async () => [...rows.values()], get: async (a) => rows.get(a.toLowerCase()) ?? null, byHash: async (h) => [...rows.values()].find((t) => t.txHash === h) ?? null, put: async () => undefined }, landed: async () => null, facts, balance: async () => 0n, upload: async () => "cid", now: () => now };
}

/** The chain as the test scripts it. */
const world = { status: 1, allowance: 0n, logsFail: false, calls: [] as Array<{ to: string; fn: string; from?: string }> };
const tradeLog = (eventName: "TokenBought" | "TokenSold", ts: number, tokens: bigint, okb: bigint, index: number, who: string = TRADER, of: string = TOKEN) => ({ address: FLAP_XLAYER.portal as string, topics: encodeEventTopics({ abi: PORTAL_TRADE_ABI, eventName }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }], [BigInt(ts), of as Hex, who as Hex, tokens, okb, 0n, 0n]), transactionHash: `0x${String(index).padStart(64, "0")}`, logIndex: `0x${index.toString(16)}` });
const chain: XChain = {
  blockNumber: async () => 1_000_000,
  logs: async (filter) => {
    if (world.logsFail) throw new Error("query returned more than 10000 results");
    expect(filter.address).toBe(FLAP_XLAYER.portal);
    expect(filter.topics).toEqual([[...TRADE_TOPICS]]);
    expect(filter.toBlock - filter.fromBlock).toBe(20_000);
    const s = Math.floor(now / 1_000);
    return [tradeLog("TokenBought", s - 7_200, 1_000_000n * OKB, OKB / 10n, 1), tradeLog("TokenSold", s - 600, 500_000n * OKB, OKB / 25n, 2), tradeLog("TokenBought", s - 60, 2_000_000n * OKB, OKB / 4n, 3, "0x4444444444444444444444444444444444444444"), tradeLog("TokenBought", s - 30, 9n, 9n, 4, TRADER, "0x00000000000000000000000000000000dddd7777")];
  },
  call: async (to, data, from) => {
    const at = to.toLowerCase();
    if (at === FLAP_XLAYER.portal.toLowerCase()) {
      const { functionName, args } = decodeFunctionData({ abi: PORTAL_TRADE_ABI, data });
      world.calls.push({ to, fn: functionName, from });
      if (functionName === "getTokenV8Safe") {
        if ((args![0] as string).toLowerCase() !== TOKEN.toLowerCase()) throw new Error("TokenNotFound");
        return encodeFunctionResult({ abi: PORTAL_TRADE_ABI, functionName, result: { status: world.status, reserve: 12n * OKB, circulatingSupply: 200_000_000n * OKB, price: 0n, tokenVersion: 6, r: 0n, h: 0n, k: 0n, dexSupplyThresh: 800_000_000n * OKB, quoteTokenAddress: zeroAddress, nativeToQuoteSwapEnabled: false, extensionID: `0x${"00".repeat(32)}`, buyTaxRate: 500n, sellTaxRate: 500n, pool: zeroAddress, progress: 0n, lpFeeProfile: 0, dexId: 0 } });
      }
      if (functionName === "quoteExactInput") {
        const p = args![0] as { inputToken: string; inputAmount: bigint };
        // 10,000,000 tokens per OKB for a small buy, a little worse as the order grows.
        const out = p.inputToken === zeroAddress ? (p.inputAmount * 10_000_000n * 1_000n) / (1_000n + p.inputAmount / (OKB / 100n)) : p.inputAmount / 10_500_000n;
        return encodeFunctionResult({ abi: PORTAL_TRADE_ABI, functionName, result: out });
      }
    }
    if (at === TOKEN.toLowerCase()) {
      try {
        const erc = decodeFunctionData({ abi: ERC20_ABI, data });
        if (erc.functionName === "allowance") return encodeFunctionResult({ abi: ERC20_ABI, functionName: "allowance", result: world.allowance });
      } catch {
        /* a tax-token read */
      }
      const { functionName } = decodeFunctionData({ abi: TAX_TOKEN_ABI, data });
      const answers: Record<string, unknown> = { totalSupply: 990_000_000n * OKB, balanceOf: 10_000_000n * OKB, buyTaxRate: 500, sellTaxRate: 500, state: 0, taxProcessor: PROCESSOR };
      return encodeFunctionResult({ abi: TAX_TOKEN_ABI, functionName, result: answers[functionName] } as never);
    }
    if (at === PROCESSOR.toLowerCase()) {
      const { functionName } = decodeFunctionData({ abi: TAX_PROCESSOR_ABI, data });
      const answers: Record<string, unknown> = { marketAddress: BIG_DAM, feeConfig: { marketBps: 2_000, deflationBps: 4_000, lpBps: 4_000, dividendBps: 0, feeRate: 600, isWeth: true }, totalQuoteSentToMarketing: OKB, marketQuoteBalance: 0n, totalQuoteAddedToLiquidity: 2n * OKB, totalTokenAddedToLiquidity: 5n * OKB, lpQuoteBalance: 0n };
      return encodeFunctionResult({ abi: TAX_PROCESSOR_ABI, functionName, result: answers[functionName] } as never);
    }
    return "0x";
  },
};

let demo: FastifyInstance;
let live: FastifyInstance;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const get = async (path: string, on: FastifyInstance = demo) => {
  const r = await on.inject({ method: "GET", url: path });
  return { status: r.statusCode, body: r.json() as Json };
};
const post = async (path: string, payload: unknown = {}, on: FastifyInstance = demo) => {
  const r = await on.inject({ method: "POST", url: path, payload: payload as object });
  return { status: r.statusCode, body: r.json() as Json };
};

beforeAll(async () => {
  demo = Fastify({ logger: false });
  const demoApi = api(true, async (t) => state.facts(t, BIG_DAM));
  registerXLayerV2Routes(demo, { x: demoApi, chain: null, demo: state });
  await demo.ready();
  live = Fastify({ logger: false });
  const { readTokenFacts } = await import("@holderflow/xlayer");
  registerXLayerV2Routes(live, { x: api(false, (t) => readTokenFacts((to, data) => chain.call(to, data), t.address)), chain, demo: null });
  await live.ready();
});
afterAll(async () => {
  await demo.close();
  await live.close();
});

describe("the terminal on X Layer, in the demo", () => {
  it("shows a market in OKB with the token on Flap's curve", async () => {
    const m = (await get(`/v1/x/tokens/${TOKEN}/market?interval=1h`)).body;
    expect(m).toMatchObject({ available: true, venue: "CURVE", simulated: true, decimals: 18, quote: { symbol: "OKB", decimals: 18 }, tax: { buyBps: 500, sellBps: 500 }, migration: { migratedAt: null } });
    // The price is the untouched curve's own: 30 OKB against 800 million tokens.
    expect(BigInt(m.priceE12)).toBe(37_500n);
    expect(m.candles.length).toBeGreaterThan(10);
    // The tape ends near the curve's price, not somewhere of its own.
    const close = Number(BigInt(m.candles.at(-1).c));
    expect(Math.abs(close - 37_500) / 37_500).toBeLessThan(0.05);
    expect(BigInt(m.liquidity)).toBe(30n * OKB);
    const trades = (await get(`/v1/x/tokens/${TOKEN}/trades`)).body.items as Json[];
    expect(trades).toHaveLength(50);
    expect(new Set(trades.map((t) => t.id)).size).toBe(50);
    expect(trades.every((t) => /^0x[0-9a-f]{40}$/.test(t.trader))).toBe(true);
    expect(((await get(`/v1/x/tokens/${TOKEN}/trades`)).body.items as Json[]).map((t) => t.id)).toEqual(trades.map((t) => t.id));
    expect((await get("/v1/x/tokens/0x0000000000000000000000000000000000000009/market")).status).toBe(404);
  });

  it("fills a buy once, takes the token's tax, and divides that tax 40/40/20", async () => {
    const q = (await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "BUY", amount: (2n * OKB).toString(), slippageBps: 100 })).body;
    expect(q).toMatchObject({ side: "BUY", taxBps: 500, wallet: null, simulated: true });
    expect(BigInt(q.tradeFee)).toBe((2n * OKB * 500n) / 10_000n);
    expect(BigInt(q.minOut)).toBe((BigInt(q.expectedOut) * 9_900n) / 10_000n);
    const [a, b] = await Promise.all([post("/v1/x/demo/trade", { quoteId: q.quoteId }), post("/v1/x/demo/trade", { quoteId: q.quoteId })]);
    expect([a.body.repeated, b.body.repeated].sort()).toEqual([false, true]);
    expect(a.body).toMatchObject({ status: "SIMULATED", signature: null, received: q.expectedOut });
    const tax = (2n * OKB * 500n) / 10_000n;
    const totals = state.totals(TOKEN);
    expect(totals.tax).toBe(tax);
    expect(totals.bigDamOkb).toBe((tax * BigInt(DAM_SPLIT.bigDamBps)) / 10_000n);
    expect(totals.liquidityOkb + totals.bigDamOkb).toBeLessThan(tax);
    expect(totals.burnedTokens).toBeGreaterThan(0n);
    const wallet = (await get("/v1/x/demo/wallet")).body;
    expect(BigInt(wallet.sol)).toBe(48n * OKB);
    expect(wallet.holdings[0]).toMatchObject({ mint: TOKEN, balance: q.expectedOut });
    expect(((await get(`/v1/x/tokens/${TOKEN}/trades`)).body.items as Json[]).filter((t) => t.mine)).toHaveLength(1);
    // The buy moved the curve, and the market's price is the curve's new one.
    const after = (await get(`/v1/x/tokens/${TOKEN}/market`)).body;
    const pool = state.pool(TOKEN);
    expect(BigInt(after.priceE12)).toBe((pool.okb * 10n ** 12n) / pool.tokens);
    expect(BigInt(after.priceE12)).toBeGreaterThan(37_500n);
    const holders = (await get(`/v1/x/tokens/${TOKEN}/holders`)).body;
    expect(holders.items.some((h: Json) => h.label === "Flap's curve" && h.excluded)).toBe(true);
    expect(holders.top10ShareBps).toBeGreaterThan(0);
  });

  it("sells back, and refuses an expired quote, a moved price and an order the wallet cannot cover", async () => {
    const held = BigInt(((await get("/v1/x/demo/wallet")).body.holdings as Json[])[0]!.balance);
    const sell = (await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "SELL", amount: (held / 2n).toString() })).body;
    expect((await post("/v1/x/demo/trade", { quoteId: sell.quoteId })).body).toMatchObject({ status: "SIMULATED", side: "SELL" });
    const stale = (await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "BUY", amount: OKB.toString() })).body;
    now += 21_000;
    expect((await post("/v1/x/demo/trade", { quoteId: stale.quoteId })).body.error.code).toBe("QUOTE_EXPIRED");
    const tight = (await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "BUY", amount: OKB.toString(), slippageBps: 1 })).body;
    const other = (await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "BUY", amount: (10n * OKB).toString(), slippageBps: 5_000 })).body;
    await post("/v1/x/demo/trade", { quoteId: other.quoteId });
    expect((await post("/v1/x/demo/trade", { quoteId: tight.quoteId })).body.error.code).toBe("PRICE_MOVED");
    const big = (await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "BUY", amount: (900n * OKB).toString(), slippageBps: 5_000 })).body;
    expect((await post("/v1/x/demo/trade", { quoteId: big.quoteId })).body.error.code).toBe("INSUFFICIENT_FUNDS");
    expect((await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "BUY", amount: "0" })).status).toBe(400);
  });

  it("scores the curve from depth and price impact only, and says stability is not scored", async () => {
    const i = (await get(`/v1/x/tokens/${TOKEN}/intelligence`)).body;
    expect(i.health.status).toBe("OK");
    expect(i.health.parts.map((p: Json) => [p.name, p.max])).toEqual([["Depth", 50], ["Price impact", 50]]);
    expect(i.health.disclaimer).toContain("Stability over time is not scored on X Layer");
    expect(i.depth).toHaveLength(5);
    expect(i.depth[0].impactPpm).toBe(0);
    expect(i.depth[4].impactPpm).toBeGreaterThan(i.depth[1].impactPpm);
    expect(BigInt(i.tax.paidToBigDam)).toBe(state.totals(TOKEN).bigDamOkb);
    expect(i.tax.flapFeeBps).toBeNull();
    expect(i.engine).toContain("no buyback engine");
  });

  it("follows the tax from volume to the three parts", async () => {
    const r = (await post("/v1/x/simulate", { volume: (1_000n * OKB).toString(), taxBps: 500, flapFeeBps: 1_000 })).body;
    expect(r).toMatchObject({ tax: (50n * OKB).toString(), flapFee: (5n * OKB).toString(), burn: (18n * OKB).toString(), liquidity: (18n * OKB).toString(), bigDam: (9n * OKB).toString(), reconciles: true });
    expect((await post("/v1/x/simulate", { volume: "x", taxBps: 500 })).status).toBe(400);
  });

  it("finds a launch by address, transaction, creator and name", async () => {
    for (const [q, match] of [[TOKEN, "TOKEN"], [token.txHash, "TRANSACTION"], [token.creator, "CREATOR"], ["otter", "NAME"]] as const) {
      const r = (await get(`/v1/x/explorer?q=${q}`)).body;
      expect(r.match, q).toBe(match);
      expect(r.items).toHaveLength(1);
      // A simulated launch never carries a transaction to look up.
      expect(r.items[0]).toMatchObject({ address: TOKEN, txHash: null, simulated: true });
    }
    expect((await get("/v1/x/explorer?q=nothing")).body).toMatchObject({ match: "NONE", items: [] });
    expect((await get("/v1/x/explorer")).body.items).toHaveLength(1);
  });

  it("verifies signed terms that name the burn and liquidity shares, and fails a changed copy", async () => {
    const s = (await get(`/v1/x/shield/${TOKEN}`)).body;
    expect(s).toMatchObject({ available: true, enforcementLabel: "Off-chain attestation", checks: { signatureValid: true, validAsRecord: true, setupMatches: true, enforcedOnChain: false }, key: { label: "Test key", algorithm: "ML-DSA-65" } });
    expect(s.attestation.terms.recipients.map((r: Json) => [r.role, r.shareBps]).sort()).toEqual([["BIG_DAM", 2_000], ["BURN", 4_000], ["LIQUIDITY", 4_000]]);
    expect(s.enforcementNote).toContain("carried out by Flap's contracts");
    // A simulated token has no contracts: the comparison with the chain is unknown, not a yes.
    expect(s.chain).toMatchObject({ receiverIsBigDam: null, splitIsDam: null, matches: null });
    for (const tamper of ["recipient", "split", "network"]) {
      const t = (await get(`/v1/x/shield/${TOKEN}?tamper=${tamper}`)).body;
      expect(t.checks.signatureValid, tamper).toBe(false);
      expect(t.checks.setupMatches).toBe(false);
    }
    expect((await get(`/v1/x/shield/${token.txHash}`)).body.mint).toBe(TOKEN);
    expect((await get("/v1/x/shield/0x0000000000000000000000000000000000000009")).status).toBe(404);
    expect((await get("/v1/x/shield/nonsense")).status).toBe(400);
  });

  it("pays a reward once from a separate pot in OKB", async () => {
    expect((await get(`/v1/x/tokens/${TOKEN}/rewards`)).body).toMatchObject({ available: true, enabled: false });
    const before = { ...state.totals(TOKEN) };
    const funded = (await post(`/v1/x/demo/tokens/${TOKEN}/rewards/fund`, { okb: 1 })).body;
    expect(funded).toMatchObject({ enabled: true, funded: OKB.toString() });
    expect(funded.periods[0].excluded.map((e: Json) => e.reason).sort()).toEqual(["Burned", "Flap's curve"]);
    const mine = BigInt(funded.you.available);
    expect(mine).toBeGreaterThan(0n);
    const claims = await Promise.all([1, 2, 3].map(() => post(`/v1/x/demo/tokens/${TOKEN}/rewards/claim`, { periodId: "period-1" })));
    expect(claims.filter((c) => c.status === 200 && !c.body.receipt.repeated)).toHaveLength(1);
    expect((await get(`/v1/x/tokens/${TOKEN}/rewards`)).body).toMatchObject({ paid: mine.toString(), you: { available: "0" } });
    expect((await post(`/v1/x/demo/tokens/${TOKEN}/rewards/claim`, { periodId: "period-1", holder: (funded.periods[0].top as Json[]).find((e) => e.holder !== X_DEMO_WALLET)!.holder })).body.error.code).toBe("UNVERIFIED_RECIPIENT");
    // The pot is separate: the tax totals did not move.
    expect(state.totals(TOKEN)).toEqual(before);
  });

  it("says listed, eligible, read only or unsupported for an address", async () => {
    expect((await get(`/v1/x/connect/${TOKEN}`)).body).toMatchObject({ status: "LISTED" });
    const examples = (await get("/v1/x/connect/examples")).body.items as Array<{ id: string; address: string }>;
    const of = async (id: string) => (await get(`/v1/x/connect/${examples.find((e) => e.id === id)!.address}`)).body;
    expect(await of("unlisted")).toMatchObject({ status: "ELIGIBLE" });
    expect((await of("unlisted")).next).toContain("Paste the transaction");
    expect(await of("other-split")).toMatchObject({ status: "READ_ONLY" });
    expect(await of("not-flap")).toMatchObject({ status: "UNSUPPORTED" });
    expect((await get("/v1/x/connect/nope")).status).toBe(400);
  });
});

describe("the same routes against a chain", () => {
  it("reads the market from Flap's Portal: the curve, a quote for the price, and the token's own trades", async () => {
    const m = (await get(`/v1/x/tokens/${TOKEN}/market?interval=5m`, live)).body;
    expect(m).toMatchObject({ available: true, simulated: false, network: "xlayer", venue: "CURVE", liquidity: (12n * OKB).toString(), tax: { buyBps: 500, sellBps: 500 }, migration: { progressBps: 2_500 }, trades24h: 3 });
    // 0.01 OKB buys about 100,000 tokens in the scripted quote: 1e16 wei over 1e23 token-wei, times 1e12.
    expect(BigInt(m.priceE12)).toBeGreaterThan(90_000n);
    expect(BigInt(m.priceE12)).toBeLessThan(110_000n);
    expect(BigInt(m.volume24h)).toBe(OKB / 10n + OKB / 25n + OKB / 4n);
    expect(m.supply).toMatchObject({ total: (990_000_000n * OKB).toString(), burned: (10_000_000n * OKB).toString(), circulating: (200_000_000n * OKB).toString() });
    expect(m.changePpm.h24).toBeNull();
    expect(typeof m.changePpm.h1).toBe("number");
    expect(m.note).toContain("20,000 blocks");
    const trades = (await get(`/v1/x/tokens/${TOKEN}/trades?trader=${TRADER}`, live)).body;
    expect(trades.items.map((t: Json) => [t.side, t.mine])).toEqual([["BUY", false], ["SELL", true], ["BUY", true]]);
    expect(trades.items.every((t: Json) => t.simulated === false)).toBe(true);
  });

  it("hands the wallet one transaction for a buy, with the amount as its value, quoted as the trader", async () => {
    world.calls.length = 0;
    const q = await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "BUY", amount: OKB.toString(), slippageBps: 100, from: TRADER }, live);
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({ side: "BUY", simulated: false, taxBps: 500, wallet: { chainId: 196, approve: null, swap: { to: FLAP_XLAYER.portal, value: OKB.toString() } } });
    expect(world.calls.filter((c) => c.fn === "quoteExactInput").every((c) => c.from === TRADER)).toBe(true);
    const swap = decodeFunctionData({ abi: PORTAL_TRADE_ABI, data: q.body.wallet.swap.data });
    expect(swap.functionName).toBe("swapExactInput");
    expect(swap.args![0]).toMatchObject({ inputToken: zeroAddress, outputToken: TOKEN, inputAmount: OKB, minOutputAmount: BigInt(q.body.minOut), permitData: "0x" });
    expect(BigInt(q.body.minOut)).toBe((BigInt(q.body.expectedOut) * 9_900n) / 10_000n);
    expect(q.body.impactPpm).toBeGreaterThan(0);
  });

  it("asks for an approval of exactly the amount on a sell when the allowance is short, and for none when it is not", async () => {
    const amount = 1_000n * OKB;
    const short = (await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "SELL", amount: amount.toString(), from: TRADER }, live)).body;
    expect(short.wallet.swap.value).toBe("0");
    expect(short.wallet.approve).toMatchObject({ to: TOKEN, value: "0" });
    expect(decodeFunctionData({ abi: ERC20_ABI, data: short.wallet.approve.data }).args).toEqual([FLAP_XLAYER.portal, amount]);
    world.allowance = amount;
    expect((await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "SELL", amount: amount.toString(), from: TRADER }, live)).body.wallet.approve).toBeNull();
    world.allowance = 0n;
  });

  it("gives no order without a wallet, for a token that left the curve, or when the trades cannot be read", async () => {
    expect((await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "BUY", amount: OKB.toString() }, live)).body.error.code).toBe("NEED_WALLET");
    expect((await post("/v1/x/demo/trade", { quoteId: "00000000-0000-4000-8000-000000000000" }, live)).status).toBe(404);
    expect((await get("/v1/x/demo/wallet", live)).status).toBe(404);
    world.logsFail = true;
    now += 60_000;
    expect((await get(`/v1/x/tokens/${TOKEN}/trades`, live)).body).toMatchObject({ available: false, items: [] });
    world.logsFail = false;
    world.status = 4;
    now += 60_000;
    expect((await post(`/v1/x/tokens/${TOKEN}/quote`, { side: "BUY", amount: OKB.toString(), from: TRADER }, live)).body.error.code).toBe("NO_ROUTE");
    world.status = 1;
    now += 60_000;
  });

  it("reads depth from quotes, the tax figures from the token's contracts, and says what is not connected", async () => {
    const i = (await get(`/v1/x/tokens/${TOKEN}/intelligence`, live)).body;
    expect(i.health.status).toBe("OK");
    expect(i.depth.every((d: Json) => d.expectedOut !== null)).toBe(true);
    expect(i.tax).toMatchObject({ buyBps: 500, flapFeeBps: 600, paidToBigDam: OKB.toString(), addedAsLiquidity: (2n * OKB).toString(), receiverIsBigDam: true });
    expect(i.curve).toMatchObject({ status: "TRADABLE", progressBps: 2_500 });
    expect((await get(`/v1/x/tokens/${TOKEN}/holders`, live)).body).toMatchObject({ available: false, items: [] });
    expect((await get(`/v1/x/tokens/${TOKEN}/rewards`, live)).body).toMatchObject({ available: false, enabled: false });
    const shield = (await get(`/v1/x/shield/${TOKEN}`, live)).body;
    expect(shield).toMatchObject({ available: false, chain: { receiverIsBigDam: true, splitIsDam: true, matches: true }, launchTx: token.txHash });
    expect((await get("/v1/x/explorer", live)).body.items[0]).toMatchObject({ txHash: token.txHash, simRef: null });
  });

  it("classifies an unlisted address from what its contracts answer", async () => {
    expect((await get(`/v1/x/connect/${TOKEN}`, live)).body.status).toBe("LISTED");
    expect((await get("/v1/x/connect/0x0000000000000000000000000000000000000009", live)).body.status).toBe("UNSUPPORTED");
    expect((await get("/v1/x/connect/examples", live)).body.items).toEqual([]);
  });
});
