import { DAM_SPLIT, FLAP_XLAYER, LaunchError, TAX_RATES, XLAYER, factsAreEmpty, readTokenFacts, verifyLaunch, type EthCall, type LandedTransaction, type TokenFacts, type VerifiedLaunch } from "@holderflow/xlayer";
import type { FastifyInstance } from "fastify";

/**
 * DAM.FUN on X Layer: the register of tokens launched with the DAM split.
 *
 * Nothing here signs or sends. A launch is made by the creator in their own wallet, straight to
 * Flap's Portal. Afterwards the site reports the transaction's hash; the API reads that
 * transaction from the chain itself and lists the token only if it is a successful launch on
 * Flap's Portal with the DAM split and The Big DAM as the receiver. What a client claims about
 * a launch is never stored.
 *
 * A listed token's figures (supply, who is paid the tax, what has been paid and added as
 * liquidity) are asked from the token and its tax processor on X Layer when a page needs them,
 * and kept for half a minute. They are never stored and never computed here.
 */
export interface XLayerToken {
  address: string;
  creator: string;
  name: string;
  symbol: string;
  meta: string;
  taxBuyBps: number;
  taxSellBps: number;
  txHash: string;
  firstBuyWei: string;
  createdAtMs: number;
  simulated: boolean;
}

/** One buy or one burn the vault has sent, as the register of its actions holds it. */
export interface XVaultAction {
  kind: "BUY" | "BURN";
  okbWei: string;
  tokens: string;
  txHash: string;
  status: "SENT" | "LANDED" | "FAILED";
  atMs: number;
}

export interface XLayerApi {
  /** The Big DAM's address on X Layer. Null: launching on X Layer is not set up in this deployment. */
  bigDam: string | null;
  /** DAM.FUN's main token on X Layer: what The Big DAM buys and burns. Null or absent: not launched yet. */
  mainToken?: string | null;
  /** The Big DAM's vault: whether its buyback is switched on here, and what it has sent. Absent: this deployment does not run one. */
  vault?: { enabled: boolean; actions(): Promise<XVaultAction[]> };
  simulated: boolean;
  store: {
    list(): Promise<XLayerToken[]>;
    get(address: string): Promise<XLayerToken | null>;
    byHash(hash: string): Promise<XLayerToken | null>;
    put(token: XLayerToken): Promise<void>;
  };
  /** The transaction and its receipt, read from X Layer. Null while the chain does not know it (yet). */
  landed(hash: string): Promise<LandedTransaction | null>;
  /** What a listed token and its tax processor answer on X Layer right now. */
  facts(token: XLayerToken): Promise<TokenFacts>;
  /** OKB held by an address right now. Null when it could not be read. */
  balance(address: string): Promise<bigint | null>;
  /** Stores the image and description with Flap and returns the CID a launch needs. */
  upload(input: { image: Buffer; mimeType: string; description: string; website: string | null; twitter: string | null; telegram: string | null }): Promise<string>;
  now(): number;
}

const HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const fail = (reply: { code(status: number): { send(body: unknown): unknown } }, status: number, code: string, message: string) => reply.code(status).send({ error: { code, message } });

export const toToken = (launch: VerifiedLaunch, hash: string, nowMs: number, simulated: boolean): XLayerToken => ({
  address: launch.token,
  creator: launch.creator,
  name: launch.name,
  symbol: launch.symbol,
  meta: launch.meta,
  taxBuyBps: launch.taxRate.buy,
  taxSellBps: launch.taxRate.sell,
  txHash: hash.toLowerCase(),
  firstBuyWei: launch.firstBuy.toString(),
  createdAtMs: nowMs,
  simulated,
});

/** How long an answer from the chain is reused. A page that refreshes does not become a call to X Layer each time. */
const CHAIN_TTL_MS = 30_000;
const text = (value: bigint | null) => (value === null ? null : value.toString());

export function registerXLayerRoutes(app: FastifyInstance, x: XLayerApi): void {
  const kept = new Map<string, { at: number; value: Promise<unknown> }>();
  /** One read per key per half minute, shared by everyone who asks meanwhile. A failed read is not kept. */
  const fresh = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    // The demo's figures come from memory and move with every simulated trade: nothing to spare, nothing to keep.
    if (x.simulated) return read();
    const hit = kept.get(key);
    if (hit && x.now() - hit.at < CHAIN_TTL_MS) return hit.value as Promise<T>;
    if (kept.size > 2_000) kept.clear();
    const value = read();
    kept.set(key, { at: x.now(), value });
    value.catch(() => kept.delete(key));
    return value;
  };

  app.get("/v1/x/config", async () => ({
    enabled: x.bigDam !== null,
    simulated: x.simulated,
    chain: { id: XLAYER.id, name: XLAYER.name, currency: XLAYER.nativeCurrency, rpcUrls: XLAYER.rpcUrls, explorer: XLAYER.explorer },
    portal: FLAP_XLAYER.portal,
    bigDam: x.bigDam,
    mainToken: x.mainToken ?? null,
    split: DAM_SPLIT,
    taxRates: TAX_RATES,
  }));

  app.get("/v1/x/tokens", async (request) => {
    const search = String((request.query as { search?: string }).search ?? "").trim().toLowerCase();
    const all = await x.store.list();
    const items = search ? all.filter((t) => t.name.toLowerCase().includes(search) || t.symbol.toLowerCase().includes(search) || t.address.toLowerCase() === search) : all;
    return { items: items.sort((a, b) => b.createdAtMs - a.createdAtMs) };
  });

  app.get("/v1/x/tokens/:address", async (request, reply) => {
    const { address } = request.params as { address: string };
    if (!ADDRESS.test(address)) return fail(reply, 400, "INVALID_ADDRESS", "Not an X Layer address.");
    const token = await x.store.get(address);
    return token ?? fail(reply, 404, "NOT_FOUND", "No DAM launch with this address.");
  });

  app.get("/v1/x/tokens/:address/chain", async (request, reply) => {
    const { address } = request.params as { address: string };
    if (!ADDRESS.test(address)) return fail(reply, 400, "INVALID_ADDRESS", "Not an X Layer address.");
    // Only tokens in the register are read, so this is not a way to make the API call any contract.
    const token = await x.store.get(address);
    if (!token) return fail(reply, 404, "NOT_FOUND", "No DAM launch with this address.");
    let read: { facts: TokenFacts; readAtMs: number };
    try {
      read = await fresh(`facts:${token.address.toLowerCase()}`, async () => {
        const facts = await x.facts(token);
        if (factsAreEmpty(facts)) throw new Error("nothing could be read");
        return { facts, readAtMs: x.now() };
      });
    } catch {
      return fail(reply, 502, "CHAIN_UNREADABLE", "X Layer did not answer, so this token's figures could not be read. The token itself is not affected.");
    }
    const f = read.facts;
    return {
      address: token.address,
      simulated: token.simulated,
      readAtMs: read.readAtMs,
      supplyWei: text(f.supply),
      deadWei: text(f.dead),
      state: f.state,
      taxRate: f.taxRate,
      processor: f.processor,
      receiver: f.receiver,
      // Whether the tax still goes where the launch sent it. Null when the receiver could not be read.
      receiverIsBigDam: f.receiver === null || x.bigDam === null ? null : f.receiver.toLowerCase() === x.bigDam.toLowerCase(),
      split: f.split,
      sentToReceiverWei: text(f.sentToReceiver),
      waitingForReceiverWei: text(f.waitingForReceiver),
      liquidityQuoteWei: text(f.liquidityQuote),
      liquidityTokensWei: text(f.liquidityTokens),
      waitingForLiquidityWei: text(f.waitingForLiquidity),
    };
  });

  app.get("/v1/x/big-dam", async (_request, reply) => {
    if (x.bigDam === null) return fail(reply, 409, "NOT_CONFIGURED", "Launching on X Layer is not set up in this deployment.");
    const bigDam = x.bigDam;
    const read = await fresh("big-dam", async () => ({ balance: await x.balance(bigDam), readAtMs: x.now() })).catch(() => ({ balance: null, readAtMs: x.now() }));
    // What the vault has sent, newest first. Only what landed is counted in the totals.
    const actions = x.vault ? await x.vault.actions().catch(() => null) : null;
    const landed = (actions ?? []).filter((a) => a.status === "LANDED");
    const sum = (kind: "BUY" | "BURN", field: "okbWei" | "tokens") => landed.filter((a) => a.kind === kind).reduce((total, a) => total + BigInt(a[field]), 0n).toString();
    const vault = x.vault ? { enabled: x.vault.enabled, readable: actions !== null, boughtWithWei: sum("BUY", "okbWei"), burnedTokens: sum("BURN", "tokens"), actions: (actions ?? []).slice(0, 25) } : null;
    return { address: bigDam, simulated: x.simulated, balanceWei: text(read.balance), readAtMs: read.readAtMs, tokens: (await x.store.list()).length, mainToken: x.mainToken ?? null, vault };
  });

  app.post("/v1/x/tokens", async (request, reply) => {
    if (x.bigDam === null) return fail(reply, 409, "NOT_CONFIGURED", "Launching on X Layer is not set up in this deployment.");
    const hash = String((request.body as { hash?: unknown } | null)?.hash ?? "");
    if (!HASH.test(hash)) return fail(reply, 400, "INVALID_HASH", "Not a transaction hash.");
    const known = await x.store.byHash(hash.toLowerCase());
    if (known) return known;
    const tx = await x.landed(hash);
    if (!tx) return fail(reply, 404, "NOT_LANDED", "X Layer does not know this transaction yet. Try again in a moment.");
    let launch: VerifiedLaunch;
    try {
      launch = verifyLaunch(tx, x.bigDam);
    } catch (error) {
      if (error instanceof LaunchError) return fail(reply, 422, "NOT_A_LAUNCH", error.message);
      throw error;
    }
    if (launch.split.status !== "DAM_SPLIT") return fail(reply, 422, "OTHER_SPLIT", "This token was launched on Flap with another split than DAM's, so it is not listed here.");
    const token = toToken(launch, hash, x.now(), x.simulated);
    await x.store.put(token);
    return token;
  });

  app.post("/v1/x/meta", async (request, reply) => {
    if (x.bigDam === null) return fail(reply, 409, "NOT_CONFIGURED", "Launching on X Layer is not set up in this deployment.");
    const file = await request.file({ limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 10 } }).catch(() => undefined);
    if (!file) return fail(reply, 400, "NO_IMAGE", "Send the token's image as a file.");
    if (!IMAGE_TYPES.has(file.mimetype)) return fail(reply, 400, "IMAGE_TYPE", "The image must be a PNG, JPEG, GIF or WebP.");
    const image = await file.toBuffer().catch(() => null);
    if (!image || file.file.truncated) return fail(reply, 400, "IMAGE_TOO_LARGE", "The image must be at most 4 MB.");
    const field = (name: string) => {
      const part = file.fields[name] as { value?: unknown } | undefined;
      const value = typeof part?.value === "string" ? part.value.trim() : "";
      return value.slice(0, 500);
    };
    const link = (name: string) => (/^https:\/\/[^\s]+$/.test(field(name)) ? field(name) : null);
    try {
      const cid = await x.upload({ image, mimeType: file.mimetype, description: field("description"), website: link("website"), twitter: link("twitter"), telegram: link("telegram") });
      return { meta: cid };
    } catch {
      return fail(reply, 502, "UPLOAD_FAILED", "Flap's storage did not accept the image. Try again in a moment.");
    }
  });
}

/** Flap's own upload: the indexer on flap.sh only reads what is stored through it. */
export async function uploadToFlap(input: Parameters<XLayerApi["upload"]>[0], fetchImpl: typeof fetch = fetch): Promise<string> {
  const form = new FormData();
  form.append(
    "operations",
    JSON.stringify({
      query: "mutation Create($file: Upload!, $meta: MetadataInput!) { create(file: $file, meta: $meta) }",
      variables: { file: null, meta: { description: input.description, twitter: input.twitter, telegram: input.telegram, website: input.website, creator: "0x0000000000000000000000000000000000000000" } },
    }),
  );
  form.append("map", JSON.stringify({ "0": ["variables.file"] }));
  form.append("0", new Blob([new Uint8Array(input.image)], { type: input.mimeType }), "image");
  const response = await fetchImpl("https://funcs.flap.sh/api/upload", { method: "POST", body: form, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`upload failed: ${response.status}`);
  const cid = ((await response.json()) as { data?: { create?: unknown } }).data?.create;
  if (typeof cid !== "string" || !cid) throw new Error("upload returned no CID");
  return cid;
}

/** One JSON-RPC request to X Layer. Throws when the node does not answer or answers with an error. */
function rpc(rpcUrl: string, fetchImpl: typeof fetch) {
  return async <T>(method: string, params: unknown[]): Promise<T | null> => {
    const response = await fetchImpl(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`X Layer RPC answered ${response.status}`);
    const body = (await response.json()) as { result?: T | null; error?: { message?: string } };
    if (body.error) throw new Error(`X Layer RPC: ${body.error.message ?? "error"}`);
    return body.result ?? null;
  };
}

/** Reads a transaction and its receipt from X Layer over JSON-RPC. Null while either is missing. */
export function rpcLanded(rpcUrl: string, fetchImpl: typeof fetch = fetch): XLayerApi["landed"] {
  const call = rpc(rpcUrl, fetchImpl);
  return async (hash) => {
    const [tx, receipt] = await Promise.all([
      call<{ to: string | null; from: string; input: `0x${string}`; value: string }>("eth_getTransactionByHash", [hash]),
      call<{ status: string; logs: Array<{ address: string; topics: `0x${string}`[]; data: `0x${string}` }> }>("eth_getTransactionReceipt", [hash]),
    ]);
    if (!tx || !receipt) return null;
    return { to: tx.to, from: tx.from, input: tx.input, value: BigInt(tx.value), status: receipt.status === "0x1" ? "success" : "reverted", logs: receipt.logs };
  };
}

/** What V2 reads from X Layer beyond a token's own figures: any read-only call, optionally as a given sender, and a contract's logs over a range of blocks. */
export interface XChain {
  call(to: string, data: `0x${string}`, from?: string): Promise<`0x${string}`>;
  blockNumber(): Promise<number>;
  logs(filter: { address: string; topics: Array<string | string[] | null>; fromBlock: number; toBlock: number }): Promise<Array<{ address: string; topics: `0x${string}`[]; data: `0x${string}`; transactionHash?: string; logIndex?: string }>>;
}

export function rpcChain(rpcUrl: string, fetchImpl: typeof fetch = fetch): XChain {
  const call = rpc(rpcUrl, fetchImpl);
  const hex = (n: number) => `0x${n.toString(16)}`;
  return {
    call: async (to, data, from) => (await call<`0x${string}`>("eth_call", [{ to, data, ...(from ? { from } : {}) }, "latest"])) ?? "0x",
    blockNumber: async () => Number(BigInt((await call<string>("eth_blockNumber", [])) ?? "0x0")),
    logs: async (filter) => (await call<Awaited<ReturnType<XChain["logs"]>>>("eth_getLogs", [{ address: filter.address, topics: filter.topics, fromBlock: hex(filter.fromBlock), toBlock: hex(filter.toBlock) }])) ?? [],
  };
}

/** Read-only calls and balances on X Layer over JSON-RPC, at the latest block. Nothing is sent. */
export function rpcReads(rpcUrl: string, fetchImpl: typeof fetch = fetch): Pick<XLayerApi, "facts" | "balance"> {
  const call = rpc(rpcUrl, fetchImpl);
  const ethCall: EthCall = async (to, data) => (await call<`0x${string}`>("eth_call", [{ to, data }, "latest"])) ?? "0x";
  return {
    facts: (token) => readTokenFacts(ethCall, token.address),
    balance: async (address) => {
      const hex = await call<string>("eth_getBalance", [address, "latest"]);
      return hex === null ? null : BigInt(hex);
    },
  };
}
