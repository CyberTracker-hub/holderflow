import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { registerXLayerRoutes, rpcChain, rpcLanded, rpcReads, uploadToFlap, type XLayerApi } from "./routes";
import { registerXLayerV2Routes } from "./routesV2";
import { StoreUnavailable, missingStore, supabaseStore } from "./supabase";

/**
 * The X Layer API as one function from a web Request to a web Response, for a website that
 * serves its own API (a Next.js route on Vercel). The routes are the same ones the stand-alone
 * API server registers.
 *
 * It holds no key that can sign anything and sends no transaction: it reads X Layer, keeps the
 * register of launches, and builds the transactions a visitor's own wallet signs.
 */
export interface XLayerEnv {
  /** The Big DAM's address on X Layer. Unset: launching is off. */
  XLAYER_BIG_DAM_ADDRESS?: string;
  /** DAM.FUN's main token, once launched. */
  XLAYER_MAIN_TOKEN_ADDRESS?: string;
  XLAYER_RPC_URL?: string;
  SUPABASE_URL?: string;
  /** The project's secret key. Either name is read: the first is what Supabase's Vercel integration sets. */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_SECRET_KEY?: string;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const address = (value: string | undefined): string | null => (value && ADDRESS.test(value.trim()) ? value.trim() : null);

export async function buildXLayerApp(env: XLayerEnv, fetchImpl: typeof fetch = fetch): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 5 * 1024 * 1024 });
  await app.register(multipart);
  const rpcUrl = env.XLAYER_RPC_URL?.trim() || "https://rpc.xlayer.tech";
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || env.SUPABASE_SECRET_KEY?.trim();
  const url = env.SUPABASE_URL?.trim();
  const x: XLayerApi = {
    bigDam: address(env.XLAYER_BIG_DAM_ADDRESS),
    mainToken: address(env.XLAYER_MAIN_TOKEN_ADDRESS),
    simulated: false,
    store: url && key ? supabaseStore(url, key, fetchImpl) : missingStore(),
    landed: rpcLanded(rpcUrl, fetchImpl),
    ...rpcReads(rpcUrl, fetchImpl),
    upload: (input) => uploadToFlap(input, fetchImpl),
    now: () => Date.now(),
  };
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof StoreUnavailable) return reply.code(503).send({ error: { code: "STORE_UNAVAILABLE", message: error.message } });
    const status = typeof (error as { statusCode?: number }).statusCode === "number" ? (error as { statusCode: number }).statusCode : 500;
    // A client's mistake keeps its own words; anything else is not explained to the outside.
    return reply.code(status).send({ error: { code: status < 500 ? "BAD_REQUEST" : "INTERNAL", message: status < 500 ? (error as Error).message : "The request could not be handled." } });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: "NOT_FOUND", message: "Route not found." } }));
  registerXLayerRoutes(app, x);
  registerXLayerV2Routes(app, { x, chain: rpcChain(rpcUrl, fetchImpl), demo: null });
  await app.ready();
  return app;
}

export function createXLayerHandler(env: XLayerEnv, fetchImpl: typeof fetch = fetch): (request: Request) => Promise<Response> {
  let app: Promise<FastifyInstance> | null = null;
  return async (request) => {
    app ??= buildXLayerApp(env, fetchImpl).catch((error) => {
      app = null;
      throw error;
    });
    const instance = await app;
    const target = new URL(request.url);
    const headers: Record<string, string> = {};
    // Only what the routes read. Cookies and the like are not passed on: the routes have no sessions.
    for (const name of ["content-type", "content-length", "accept"]) {
      const value = request.headers.get(name);
      if (value) headers[name] = value;
    }
    const body = request.method === "GET" || request.method === "HEAD" ? undefined : Buffer.from(await request.arrayBuffer());
    if (body) headers["content-length"] = String(body.length);
    const result = await instance.inject({ method: request.method as "GET" | "POST", url: `${target.pathname}${target.search}`, headers, payload: body });
    return new Response(result.rawPayload.length ? new Uint8Array(result.rawPayload) : null, {
      status: result.statusCode,
      headers: { "content-type": String(result.headers["content-type"] ?? "application/json; charset=utf-8"), "cache-control": "no-store" },
    });
  };
}
