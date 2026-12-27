import multipart from "@fastify/multipart";
import { FLAP_XLAYER, PORTAL_ABI, buildLaunchParams, launchTransaction, predictTokenAddress, saltSeed, searchSalt, type LandedTransaction, type LaunchParams } from "@holderflow/xlayer";
import Fastify, { type FastifyInstance } from "fastify";
import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerXLayerRoutes, rpcLanded, uploadToFlap, type XLayerToken } from "./routes/xlayer";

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

async function build(bigDam: string | null): Promise<FastifyInstance> {
  const instance = Fastify({ logger: false });
  await instance.register(multipart);
  registerXLayerRoutes(instance, {
    bigDam,
    simulated: false,
    store: {
      list: async () => [...rows.values()],
      get: async (address) => rows.get(address.toLowerCase()) ?? null,
      byHash: async (hash) => [...rows.values()].find((t) => t.txHash === hash) ?? null,
      put: async (token) => void rows.set(token.address.toLowerCase(), token),
    },
    landed: async (hash) => chain.get(hash) ?? null,
    upload: async (input) => {
      uploads.push({ description: input.description, website: input.website, bytes: input.image.length });
      return "bafytestcid";
    },
    now: () => 1_800_000_000_000,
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

describe("reading X Layer and Flap's storage", () => {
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
