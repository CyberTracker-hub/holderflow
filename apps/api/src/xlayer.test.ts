import multipart from "@fastify/multipart";
import { FLAP_XLAYER, PORTAL_ABI, TAX_TOKEN_ABI, buildLaunchParams, launchTransaction, predictTokenAddress, saltSeed, searchSalt, type LandedTransaction, type LaunchParams, type TokenFacts } from "@holderflow/xlayer";
import Fastify, { type FastifyInstance } from "fastify";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerXLayerRoutes, rpcLanded, rpcReads, uploadToFlap, type XLayerToken } from "./routes/xlayer";

/**
 * The X Layer register: a launch is listed only after its transaction was read from the chain
 * and found to be a DAM launch on Flap's Portal. The chain's answers are under the test's control.
 */
const BIG_DAM = "0x1111111111111111111111111111111111111111";
const CREATOR = "0x2222222222222222222222222222222222222222";
const HASH = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

function findSalt(symbol: string): Hex {
  let from = saltSeed(CREATOR, symbol, 1);
  for (;;) {
    const step = searchSalt(from, 50_000);
    if (step.address) return step.salt;
    from = step.salt;
  }
}
function landed(params: LaunchParams, over: Partial<LandedTransaction> = {}): LandedTransaction {
  const tx = launchTransaction(params);
  const data = encodeAbiParameters(
    [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "address" }, { type: "string" }, { type: "string" }, { type: "string" }],
    [1n, CREATOR, 1n, predictTokenAddress(params.salt), params.name, params.symbol, params.meta],
  );
  return { to: tx.to, from: CREATOR, input: tx.data, value: tx.value, status: "success", logs: [{ address: FLAP_XLAYER.portal, topics: encodeEventTopics({ abi: PORTAL_ABI, eventName: "TokenCreated" }) as Hex[], data }], ...over };
}

const chain = new Map<string, LandedTransaction>();
const rows = new Map<string, XLayerToken>();
const uploads: Array<{ description: string; website: string | null; bytes: number }> = [];
let app: FastifyInstance;
let off: FastifyInstance;
/** The test's clock, and what the chain answers about a token and about The Big DAM's balance. */
let clock = 1_800_000_000_000;
const UNREAD: TokenFacts = { supply: null, dead: null, state: null, taxRate: null, processor: null, receiver: null, split: null, sentToReceiver: null, waitingForReceiver: null, liquidityQuote: null, liquidityTokens: null, waitingForLiquidity: null };
let facts: () => Promise<TokenFacts> = async () => UNREAD;
let factReads = 0;
let balance: () => Promise<bigint | null> = async () => null;

async function build(bigDam: string | null, mainToken: string | null = null): Promise<FastifyInstance> {
  const instance = Fastify({ logger: false });
  await instance.register(multipart);
  registerXLayerRoutes(instance, {
    bigDam,
    mainToken,
    simulated: false,
    store: {
      list: async () => [...rows.values()],
      get: async (address) => rows.get(address.toLowerCase()) ?? null,
      byHash: async (hash) => [...rows.values()].find((t) => t.txHash === hash) ?? null,
      put: async (token) => void rows.set(token.address.toLowerCase(), token),
    },
    landed: async (hash) => chain.get(hash) ?? null,
    facts: async () => {
      factReads += 1;
      return facts();
    },
    balance: () => balance(),
    upload: async (input) => {
      uploads.push({ description: input.description, website: input.website, bytes: input.image.length });
      return "bafytestcid";
    },
    now: () => clock,
  });
  await instance.ready();
  return instance;
}
const report = (hash: string, on = app) => on.inject({ method: "POST", url: "/v1/x/tokens", payload: { hash } });

let dam: LaunchParams;
let other: LaunchParams;
beforeAll(async () => {
  dam = buildLaunchParams({ name: "Beaver Lodge", symbol: "LODGE", meta: "cid-1", taxRate: 300, firstBuy: 5n, bigDam: BIG_DAM, salt: findSalt("LODGE") });
  other = { ...buildLaunchParams({ name: "Not Ours", symbol: "NOPE", meta: "cid-2", taxRate: 300, firstBuy: 0n, bigDam: BIG_DAM, salt: findSalt("NOPE") }), mktBps: 10_000, deflationBps: 0, lpBps: 0 };
  chain.set(HASH(1), landed(dam));
  chain.set(HASH(2), landed(other));
  chain.set(HASH(3), landed(dam, { status: "reverted" }));
  app = await build(BIG_DAM);
  off = await build(null);
}, 120_000);
afterAll(async () => {
  await app.close();
  await off.close();
});

describe("the X Layer register", () => {
  it("says how a launch is made here", async () => {
    const body = (await app.inject({ method: "GET", url: "/v1/x/config" })).json<{ enabled: boolean; chain: { id: number }; portal: string; bigDam: string; split: Record<string, number>; taxRates: number[] }>();
    expect(body).toMatchObject({ enabled: true, chain: { id: 196 }, portal: FLAP_XLAYER.portal, bigDam: BIG_DAM, split: { bigDamBps: 2_000, burnBps: 4_000, liquidityBps: 4_000 }, taxRates: [100, 300, 500, 1_000] });
    expect((await off.inject({ method: "GET", url: "/v1/x/config" })).json<{ enabled: boolean }>().enabled).toBe(false);
  });

  it("lists what the vault has sent, and counts only what landed", async () => {
    const instance = Fastify({ logger: false });
    const hash = (n: number) => `0x${String(n).padStart(64, "0")}`;
    const actions = [
      { kind: "BURN" as const, okbWei: "0", tokens: "700", txHash: hash(4), status: "SENT" as const, atMs: 4 },
      { kind: "BUY" as const, okbWei: "300", tokens: "690", txHash: hash(3), status: "LANDED" as const, atMs: 3 },
      { kind: "BURN" as const, okbWei: "0", tokens: "500", txHash: hash(2), status: "LANDED" as const, atMs: 2 },
      { kind: "BUY" as const, okbWei: "250", tokens: "480", txHash: hash(1), status: "FAILED" as const, atMs: 1 },
      { kind: "BUY" as const, okbWei: "200", tokens: "490", txHash: hash(0), status: "LANDED" as const, atMs: 0 },
    ];
    registerXLayerRoutes(instance, { bigDam: BIG_DAM, simulated: false, vault: { enabled: true, actions: async () => actions }, store: { list: async () => [], get: async () => null, byHash: async () => null, put: async () => undefined }, landed: async () => null, facts: async () => { throw new Error("unused"); }, balance: async () => 5n, upload: async () => "cid", now: () => clock });
    const body = (await instance.inject({ method: "GET", url: "/v1/x/big-dam" })).json<{ vault: { enabled: boolean; readable: boolean; boughtWithWei: string; burnedTokens: string; actions: unknown[] } }>();
    expect(body.vault).toMatchObject({ enabled: true, readable: true, boughtWithWei: "500", burnedTokens: "500" });
    expect(body.vault.actions).toHaveLength(5);
    await instance.close();
  });

  it("names the main token only once one is set", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/x/config" })).json<{ mainToken: string | null }>().mainToken).toBeNull();
    const MAIN = "0x00000000000000000000000000000000000a7777";
    const withMain = await build(BIG_DAM, MAIN);
    expect((await withMain.inject({ method: "GET", url: "/v1/x/config" })).json<{ mainToken: string | null }>().mainToken).toBe(MAIN);
    expect((await withMain.inject({ method: "GET", url: "/v1/x/big-dam" })).json<{ mainToken: string | null }>().mainToken).toBe(MAIN);
    await withMain.close();
  });

  it("lists a launch once the chain shows it is a DAM launch, and the same report twice is one token", async () => {
    const first = await report(HASH(1));
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ address: predictTokenAddress(dam.salt), creator: CREATOR, name: "Beaver Lodge", symbol: "LODGE", taxBuyBps: 300, taxSellBps: 300, txHash: HASH(1), firstBuyWei: "5", simulated: false });
    expect((await report(HASH(1))).json()).toEqual(first.json());
    const list = (await app.inject({ method: "GET", url: "/v1/x/tokens" })).json<{ items: XLayerToken[] }>().items;
    expect(list).toHaveLength(1);
    const one = await app.inject({ method: "GET", url: `/v1/x/tokens/${predictTokenAddress(dam.salt).toLowerCase()}` });
    expect(one.json<XLayerToken>().symbol).toBe("LODGE");
    expect((await app.inject({ method: "GET", url: "/v1/x/tokens?search=lodge" })).json<{ items: unknown[] }>().items).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: "/v1/x/tokens?search=zzz" })).json<{ items: unknown[] }>().items).toHaveLength(0);
  });

  it("does not list a launch with another split, a failed one, or one the chain does not know", async () => {
    const otherSplit = await report(HASH(2));
    expect(otherSplit.statusCode).toBe(422);
    expect(otherSplit.json<{ error: { code: string } }>().error.code).toBe("OTHER_SPLIT");
    expect((await report(HASH(3))).json<{ error: { code: string } }>().error.code).toBe("NOT_A_LAUNCH");
    expect((await report(HASH(9))).statusCode).toBe(404);
    expect((await report("0x1234")).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/v1/x/tokens" })).json<{ items: unknown[] }>().items).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: "/v1/x/tokens/0x0000000000000000000000000000000000000001" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/x/tokens/nope" })).statusCode).toBe(400);
  });

  it("takes no reports and no uploads where X Layer is not set up", async () => {
    expect((await report(HASH(1), off)).statusCode).toBe(409);
    expect((await off.inject({ method: "POST", url: "/v1/x/meta", payload: {} })).statusCode).toBe(409);
  });

  it("passes the image and the description on to storage, and only https links", async () => {
    const boundary = "----damtest";
    const part = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
    const body = Buffer.concat([
      Buffer.from(part("description", "A lodge on the river.") + part("website", "https://lodge.example") + part("twitter", "javascript:alert(1)")),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
      Buffer.from([137, 80, 78, 71, 1, 2, 3]),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const response = await app.inject({ method: "POST", url: "/v1/x/meta", headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, payload: body });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ meta: "bafytestcid" });
    expect(uploads.at(-1)).toEqual({ description: "A lodge on the river.", website: "https://lodge.example", bytes: 7 });
    const text = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${boundary}--\r\n`)]);
    expect((await app.inject({ method: "POST", url: "/v1/x/meta", headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, payload: text })).statusCode).toBe(400);
  });
});

describe("a listed token's figures, read from X Layer", () => {
  const READ: TokenFacts = {
    supply: 990_000_000n * 10n ** 18n,
    dead: 4_000_000n * 10n ** 18n,
    state: "TAX_ENFORCED",
    taxRate: { buy: 300, sell: 300 },
    processor: "0x00000000000000000000000000000000BBbB0001",
    receiver: BIG_DAM,
    split: { bigDamBps: 2_000, burnBps: 4_000, liquidityBps: 4_000, dividendBps: 0, flapFeeBps: 600, paidInOkb: true },
    sentToReceiver: 7n * 10n ** 18n,
    waitingForReceiver: 10n ** 17n,
    liquidityQuote: 14n * 10n ** 18n,
    liquidityTokens: 2_500_000n * 10n ** 18n,
    waitingForLiquidity: 0n,
  };
  const figures = () => app.inject({ method: "GET", url: `/v1/x/tokens/${predictTokenAddress(dam.salt)}/chain` });

  it("gives them as the chain gave them, and says the tax still goes to The Big DAM", async () => {
    facts = async () => READ;
    const response = await figures();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      address: predictTokenAddress(dam.salt),
      simulated: false,
      readAtMs: clock,
      supplyWei: "990000000000000000000000000",
      deadWei: "4000000000000000000000000",
      state: "TAX_ENFORCED",
      taxRate: { buy: 300, sell: 300 },
      processor: READ.processor,
      receiver: BIG_DAM,
      receiverIsBigDam: true,
      split: READ.split,
      sentToReceiverWei: "7000000000000000000",
      waitingForReceiverWei: "100000000000000000",
      liquidityQuoteWei: "14000000000000000000",
      liquidityTokensWei: "2500000000000000000000000",
      waitingForLiquidityWei: "0",
    });
  });

  it("asks the chain once per half minute however many ask, then again", async () => {
    const before = factReads;
    await Promise.all([figures(), figures(), figures()]);
    expect(factReads).toBe(before);
    clock += 31_000;
    await figures();
    await figures();
    expect(factReads).toBe(before + 1);
  });

  it("says so when the receiver is no longer The Big DAM, and leaves unread figures empty", async () => {
    clock += 31_000;
    facts = async () => ({ ...READ, receiver: "0x9999999999999999999999999999999999999999", sentToReceiver: null, split: null });
    const body = (await figures()).json<{ receiver: string; receiverIsBigDam: boolean | null; sentToReceiverWei: string | null; split: unknown; supplyWei: string }>();
    expect(body).toMatchObject({ receiver: "0x9999999999999999999999999999999999999999", receiverIsBigDam: false, sentToReceiverWei: null, split: null, supplyWei: "990000000000000000000000000" });
    clock += 31_000;
    facts = async () => ({ ...READ, receiver: null });
    expect((await figures()).json<{ receiverIsBigDam: boolean | null }>().receiverIsBigDam).toBeNull();
  });

  it("reports an unreadable chain as that, does not keep the failure, and reads only listed tokens", async () => {
    clock += 31_000;
    facts = async () => UNREAD;
    const empty = await figures();
    expect(empty.statusCode).toBe(502);
    expect(empty.json<{ error: { code: string } }>().error.code).toBe("CHAIN_UNREADABLE");
    facts = async () => Promise.reject(new Error("fetch failed"));
    expect((await figures()).statusCode).toBe(502);
    // The next ask reads again straight away: a failure is not served for half a minute.
    facts = async () => READ;
    expect((await figures()).statusCode).toBe(200);
    const before = factReads;
    expect((await app.inject({ method: "GET", url: "/v1/x/tokens/0x0000000000000000000000000000000000000001/chain" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/v1/x/tokens/nope/chain" })).statusCode).toBe(400);
    expect(factReads).toBe(before);
  });

  it("shows The Big DAM's address and balance, and an unread balance as unread", async () => {
    clock += 31_000;
    balance = async () => 3n * 10n ** 18n;
    expect((await app.inject({ method: "GET", url: "/v1/x/big-dam" })).json()).toEqual({ address: BIG_DAM, simulated: false, balanceWei: "3000000000000000000", readAtMs: clock, tokens: 1, mainToken: null, vault: null });
    clock += 31_000;
    balance = async () => Promise.reject(new Error("fetch failed"));
    expect((await app.inject({ method: "GET", url: "/v1/x/big-dam" })).json<{ balanceWei: string | null }>().balanceWei).toBeNull();
    expect((await off.inject({ method: "GET", url: "/v1/x/big-dam" })).statusCode).toBe(409);
  });
});

describe("reading X Layer and Flap's storage", () => {
  it("makes read-only calls at the latest block and reads a balance, and sends nothing", async () => {
    const asked: Array<{ method: string; params: unknown[] }> = [];
    const supply = encodeAbiParameters([{ type: "uint256" }], [123n]);
    const fake = (async (_url: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
      asked.push(body);
      const data = (body.params[0] as { data?: string }).data;
      const result = body.method === "eth_getBalance" ? "0x2a" : data === encodeFunctionData({ abi: TAX_TOKEN_ABI, functionName: "totalSupply" }) ? supply : "0x";
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    }) as typeof fetch;
    const reads = rpcReads("https://rpc.example", fake);
    const token = { address: predictTokenAddress(dam.salt) } as XLayerToken;
    const read = await reads.facts(token);
    expect(read.supply).toBe(123n);
    expect(read.receiver).toBeNull();
    expect(await reads.balance(BIG_DAM)).toBe(42n);
    expect(new Set(asked.map((a) => a.method))).toEqual(new Set(["eth_call", "eth_getBalance"]));
    for (const call of asked.filter((a) => a.method === "eth_call")) expect(call.params).toEqual([{ to: predictTokenAddress(dam.salt), data: expect.stringMatching(/^0x[0-9a-f]{8}/) }, "latest"]);
  });


  it("reads a transaction and its receipt over JSON-RPC, and nothing while either is missing", async () => {
    const tx = landed(dam);
    const answers: Record<string, unknown> = {
      eth_getTransactionByHash: { to: tx.to, from: tx.from, input: tx.input, value: "0x5" },
      eth_getTransactionReceipt: { status: "0x1", logs: tx.logs },
    };
    const fake = (async (_url: string, init: { body: string }) => {
      const { method } = JSON.parse(init.body) as { method: string };
      return { ok: true, json: async () => ({ result: answers[method] ?? null }) };
    }) as unknown as typeof fetch;
    const read = await rpcLanded("https://rpc.example", fake)(HASH(1));
    expect(read).toEqual({ to: tx.to, from: tx.from, input: tx.input, value: 5n, status: "success", logs: tx.logs });
    answers.eth_getTransactionReceipt = null;
    expect(await rpcLanded("https://rpc.example", fake)(HASH(1))).toBeNull();
    answers.eth_getTransactionReceipt = { status: "0x0", logs: [] };
    expect((await rpcLanded("https://rpc.example", fake)(HASH(1)))!.status).toBe("reverted");
  });

  it("uploads to Flap in the form its API takes and returns the CID", async () => {
    let sent: FormData | null = null;
    const fake = (async (url: string, init: { body: FormData }) => {
      expect(url).toBe("https://funcs.flap.sh/api/upload");
      sent = init.body;
      return { ok: true, json: async () => ({ data: { create: "bafyreal" } }) };
    }) as unknown as typeof fetch;
    const cid = await uploadToFlap({ image: Buffer.from([1, 2, 3]), mimeType: "image/png", description: "d", website: null, twitter: null, telegram: null }, fake);
    expect(cid).toBe("bafyreal");
    const operations = JSON.parse(String(sent!.get("operations"))) as { query: string; variables: { file: null; meta: { description: string } } };
    expect(operations.query).toContain("create(file: $file, meta: $meta)");
    expect(operations.variables).toMatchObject({ file: null, meta: { description: "d" } });
    expect(JSON.parse(String(sent!.get("map")))).toEqual({ "0": ["variables.file"] });
    expect((sent!.get("0") as Blob).size).toBe(3);
    const failing = (async () => ({ ok: true, json: async () => ({ data: {} }) })) as unknown as typeof fetch;
    await expect(uploadToFlap({ image: Buffer.from([1]), mimeType: "image/png", description: "", website: null, twitter: null, telegram: null }, failing)).rejects.toThrow("no CID");
  });
});
