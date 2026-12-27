import { describe, expect, it } from "vitest";
import { createXLayerHandler } from "./handler";
import { supabaseStore } from "./supabase";

/**
 * The X Layer API as the website serves it on Vercel: a web Request in, a web Response out,
 * with the register in a Supabase table. Supabase and X Layer are both played by a scripted
 * fetch, so what is asked of each can be checked without a network.
 */
const BIG_DAM = "0x1111111111111111111111111111111111111111";
const SUPABASE = "https://project.supabase.co";
const KEY = "secret-key-for-the-test";
const TOKEN = "0x00000000000000000000000000000000AAAA7777";
const row = { address: TOKEN, creator: "0x3333333333333333333333333333333333333333", name: "River Otter", symbol: "OTTER", meta: "cid", tax_buy_bps: 500, tax_sell_bps: 500, tx_hash: `0x${"ab".repeat(32)}`, first_buy_wei: "0", created_at: "2026-12-27T12:00:00.000Z" };

function world(rows = [row]) {
  const seen: Array<{ url: string; method: string; headers: Record<string, string>; body: string | null }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    seen.push({ url, method: init?.method ?? "GET", headers, body: typeof init?.body === "string" ? init.body : null });
    if (url.startsWith(`${SUPABASE}/rest/v1/xlayer_tokens`)) {
      if (init?.method === "POST") return new Response(null, { status: 201 });
      const query = new URL(url).searchParams;
      const address = query.get("address")?.replace(/^ilike\./, "").toLowerCase();
      const hash = query.get("tx_hash")?.replace(/^eq\./, "");
      const found = rows.filter((r) => (address ? r.address.toLowerCase() === address : true) && (hash ? r.tx_hash === hash : true));
      return Response.json(found);
    }
    // X Layer: nothing answers, as when the chain cannot be reached.
    throw new Error("unreachable");
  }) as typeof fetch;
  return { seen, fetchImpl };
}
const env = { XLAYER_BIG_DAM_ADDRESS: BIG_DAM, SUPABASE_URL: SUPABASE, SUPABASE_SERVICE_ROLE_KEY: KEY };
const get = (handle: (r: Request) => Promise<Response>, path: string) => handle(new Request(`https://dam.example${path}`));
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (response: Response) => (await response.json()) as Json;

describe("the X Layer API served by the website", () => {
  it("says how a launch is made, from the deployment's settings", async () => {
    const { fetchImpl } = world();
    const response = await get(createXLayerHandler({ ...env, XLAYER_MAIN_TOKEN_ADDRESS: "0x00000000000000000000000000000000000a7777" }, fetchImpl), "/v1/x/config");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toMatchObject({ enabled: true, simulated: false, bigDam: BIG_DAM, mainToken: "0x00000000000000000000000000000000000a7777", chain: { id: 196 } });
    // An address that is not an address is no address: launching stays off.
    const off = await get(createXLayerHandler({ ...env, XLAYER_BIG_DAM_ADDRESS: "not-an-address" }, fetchImpl), "/v1/x/config");
    expect(await off.json()).toMatchObject({ enabled: false, bigDam: null });
  });

  it("reads the register from Supabase with the secret key, and finds a token whatever the letter case", async () => {
    const { seen, fetchImpl } = world();
    const handle = createXLayerHandler(env, fetchImpl);
    const list = await json(await get(handle, "/v1/x/tokens"));
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ address: TOKEN, name: "River Otter", taxBuyBps: 500, txHash: row.tx_hash, firstBuyWei: "0", createdAtMs: Date.parse(row.created_at), simulated: false });
    const asked = seen.find((s) => s.url.includes("/rest/v1/xlayer_tokens"))!;
    expect(asked.headers.apikey).toBe(KEY);
    expect(asked.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(asked.url).toContain("order=created_at.desc");
    const one = await get(handle, `/v1/x/tokens/${TOKEN.toLowerCase()}`);
    expect(one.status).toBe(200);
    expect((await json(one)).symbol).toBe("OTTER");
    expect((await get(handle, "/v1/x/tokens/0x0000000000000000000000000000000000000009")).status).toBe(404);
    // The Explorer and Connect read the same register.
    expect((await json(await get(handle, `/v1/x/explorer?q=${TOKEN}`))).match).toBe("TOKEN");
    expect((await json(await get(handle, `/v1/x/connect/${TOKEN}`))).status).toBe("LISTED");
  });

  it("answers 503 with the reason when the database is not connected, and still serves what needs none", async () => {
    const { fetchImpl } = world();
    const handle = createXLayerHandler({ XLAYER_BIG_DAM_ADDRESS: BIG_DAM }, fetchImpl);
    const list = await get(handle, "/v1/x/tokens");
    expect(list.status).toBe(503);
    expect(await list.json()).toEqual({ error: { code: "STORE_UNAVAILABLE", message: "The register's database is not connected on this deployment." } });
    expect((await get(handle, "/v1/x/config")).status).toBe(200);
    const sim = await handle(new Request("https://dam.example/v1/x/simulate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ volume: "1000000000000000000000", taxBps: 500, flapFeeBps: 1000 }) }));
    expect(sim.status).toBe(200);
    expect((await json(sim)).reconciles).toBe(true);
  });

  it("answers 503 when Supabase refuses or cannot be reached, and never 200 with an empty list", async () => {
    const refusing = (async () => new Response("{}", { status: 401 })) as typeof fetch;
    expect((await get(createXLayerHandler(env, refusing), "/v1/x/tokens")).status).toBe(503);
    const down = (async () => {
      throw new Error("no network");
    }) as typeof fetch;
    const response = await get(createXLayerHandler(env, down), "/v1/x/tokens");
    expect(response.status).toBe(503);
    expect((await json(response)).error.message).toBe("The register's database could not be reached.");
  });

  it("says so when X Layer does not answer, without failing the page's other reads", async () => {
    const { fetchImpl } = world();
    const handle = createXLayerHandler(env, fetchImpl);
    expect((await get(handle, `/v1/x/tokens/${TOKEN}/chain`)).status).toBe(502);
    const market = await json(await get(handle, `/v1/x/tokens/${TOKEN}/market`));
    expect(market).toMatchObject({ available: false, simulated: false, network: "xlayer" });
    // The demo's routes do not exist on a real deployment.
    expect((await get(handle, "/v1/x/demo/wallet")).status).toBe(404);
    expect((await get(handle, "/v1/x/nothing-here")).status).toBe(404);
  });

  it("writes a launch once, and leaves one that is already listed as it was", async () => {
    const { seen, fetchImpl } = world();
    const store = supabaseStore(SUPABASE, KEY, fetchImpl);
    await store.put({ address: TOKEN, creator: row.creator, name: "River Otter", symbol: "OTTER", meta: "cid", taxBuyBps: 500, taxSellBps: 500, txHash: row.tx_hash, firstBuyWei: "5", createdAtMs: 0, simulated: false });
    const write = seen.at(-1)!;
    expect(write.method).toBe("POST");
    expect(write.url).toBe(`${SUPABASE}/rest/v1/xlayer_tokens?on_conflict=address`);
    expect(write.headers.prefer).toBe("resolution=ignore-duplicates,return=minimal");
    expect(JSON.parse(write.body!)).toEqual({ address: TOKEN, creator: row.creator, name: "River Otter", symbol: "OTTER", meta: "cid", tax_buy_bps: 500, tax_sell_bps: 500, tx_hash: row.tx_hash, first_buy_wei: "5" });
    expect((await store.byHash(row.tx_hash))?.address).toBe(TOKEN);
    expect(await store.byHash(`0x${"cd".repeat(32)}`)).toBeNull();
  });
});
