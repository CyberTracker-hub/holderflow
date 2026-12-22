import { checkSignedLaunch, prepareLaunch, verifyLaunch } from "@holderflow/blockchain";
import { PAIR_TEST_PHASE_MESSAGE, mayUsePairs, pairVerdict } from "@holderflow/engine";
import { LaunchValidateRequest, SolanaAddress } from "@holderflow/types";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ApiDeps } from "../deps";
import { HttpError, parse, requireSession, sessionFrom } from "../http";
import { sniffImage } from "../metadata";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

const PrepareBody = z.object({
  name: z.string().trim().min(1).max(32),
  symbol: z.string().trim().min(1).max(13),
  uri: z.url().max(200),
  mint: SolanaAddress,
  /** Pair the coin with this token instead of SOL. Only a pair on the checked list is accepted. */
  quoteMint: SolanaAddress.optional(),
});
/** A signed launch is under 1232 bytes; base64 of that is under 1650 characters. */
const SendBody = z.object({ transaction: z.string().regex(/^[A-Za-z0-9+/]{100,1700}={0,2}$/), mint: SolanaAddress, rebroadcast: z.boolean().optional() });
const ConfirmBody = z.object({ signature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/), mint: SolanaAddress });

/** Text that would be confusing or dangerous inside a token name (control and bidi characters). */
// eslint-disable-next-line no-control-regex -- control characters are exactly what this rejects
const UNSAFE_TEXT = new RegExp("[\\u0000-\\u001f\\u007f\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069]");

export function registerLaunchRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const limited = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

  app.post("/v1/launch/validate", limited, async (request) => {
    const body = parse(LaunchValidateRequest, request.body);
    const problems: string[] = [];
    if (UNSAFE_TEXT.test(body.name) || UNSAFE_TEXT.test(body.symbol)) problems.push("Name and symbol must not contain control or invisible characters.");
    if (Buffer.byteLength(body.name, "utf8") > 32) problems.push("Name is longer than 32 bytes.");
    if (Buffer.byteLength(body.symbol, "utf8") > 13) problems.push("Symbol is longer than 13 bytes.");
    for (const url of [body.website, body.twitter, body.telegram]) {
      if (url && new URL(url).protocol !== "https:") problems.push(`Links must use https (${new URL(url).host}).`);
    }
    return {
      valid: problems.length === 0,
      problems,
      network: deps.env.NEXT_PUBLIC_SOLANA_NETWORK,
      metadataStorage: deps.metadata ? deps.metadata.id : null,
      notes: [
        "The coin is created by the official Pump program from a transaction you sign in your own wallet. HOLDERFLOW never holds the mint key or your wallet key.",
        "Creation is irreversible. Launching does not start a campaign or route fees; you register and configure that afterwards.",
        ...(deps.metadata ? [] : ["This deployment has no metadata storage configured: upload the image and metadata JSON yourself and paste the metadata URI."]),
      ],
    };
  });

  /** Uploads the token image and metadata document. Only raster images identified by content are accepted. */
  app.post("/v1/launch/metadata", { ...limited, bodyLimit: MAX_IMAGE_BYTES + 100_000 }, async (request, reply) => {
    requireSession(deps, request, "app");
    if (!deps.metadata) throw new HttpError(501, "METADATA_STORAGE_NOT_CONFIGURED", "This deployment has no metadata storage configured.");
    const file = await request.file({ limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 10 } });
    if (!file) throw new HttpError(400, "BAD_REQUEST", "An image file is required.");
    const image = await file.toBuffer();
    if (file.file.truncated) throw new HttpError(413, "IMAGE_TOO_LARGE", "Image exceeds 2 MB.");
    // The declared MIME type and filename are ignored; the type comes from the file's own bytes.
    const contentType = sniffImage(image);
    if (!contentType) throw new HttpError(415, "UNSUPPORTED_IMAGE", "Only PNG, JPEG, GIF and WebP images are accepted.");
    const field = (name: string) => {
      const part = file.fields[name];
      return part && !Array.isArray(part) && part.type === "field" ? String(part.value) : undefined;
    };
    const fields = parse(LaunchValidateRequest.omit({ creator: true }), { name: field("name"), symbol: field("symbol"), description: field("description") ?? "", website: field("website") || undefined, twitter: field("twitter") || undefined, telegram: field("telegram") || undefined });
    const stored = await deps.metadata.put({ image, contentType, document: { name: fields.name, symbol: fields.symbol, description: fields.description, website: fields.website, twitter: fields.twitter, telegram: fields.telegram } });
    return reply.code(201).send(stored);
  });

  app.post("/v1/launch/prepare", limited, async (request) => {
    const session = requireSession(deps, request, "app");
    const body = parse(PrepareBody, request.body);
    if (new URL(body.uri).protocol !== "https:" && deps.env.NEXT_PUBLIC_SOLANA_NETWORK === "mainnet-beta") throw new HttpError(422, "BAD_URI", "The metadata URI must use https.");
    // A pair is taken only from the checked list: on Pump.fun's own list, safe for a vault to hold, and exchangeable for SOL.
    let pair: { mint: string; symbol: string } | null = null;
    if (body.quoteMint) {
      if (deps.ctx.pairingEnabled && !mayUsePairs(deps.ctx, session.sub)) throw new HttpError(403, "PAIR_TEST_PHASE", PAIR_TEST_PHASE_MESSAGE);
      const verdict = await pairVerdict(deps.ctx, body.quoteMint);
      if (!verdict.allowed) throw new HttpError(422, "PAIR_NOT_SUPPORTED", verdict.message);
      pair = { mint: verdict.pair.mint, symbol: verdict.pair.symbol };
    }
    try {
      const prepared = await prepareLaunch(deps.ctx.reader, { ...body, creator: session.sub });
      return { ...prepared, network: deps.env.NEXT_PUBLIC_SOLANA_NETWORK, creator: session.sub, pair };
    } catch (error) {
      throw new HttpError(422, "LAUNCH_PREPARE_FAILED", (error as Error).message);
    }
  });

  /**
   * What a new coin can be paired with here, besides SOL: the pairs on the checked list, and the
   * ones that are not offered with the reason. Empty while pairing is off or nothing has been checked.
   */
  app.get("/v1/pairs", async (request) => {
    const catalogue = deps.ctx.pairingEnabled ? ((await deps.ctx.pairCatalogue?.()) ?? null) : null;
    const pairs = catalogue?.pairs ?? [];
    return {
      /** Whether the signed-in wallet (or, with nobody signed in, anyone) can launch a paired coin now. False for everyone but the named wallets during the test phase. */
      enabled: mayUsePairs(deps.ctx, sessionFrom(deps, request, "app")?.sub ?? null),
      /** True while pairing is on but limited to named wallets. The lists below are public either way: they are read from chain. */
      testPhase: Boolean(deps.ctx.pairingEnabled && deps.ctx.pairCreators),
      checkedAt: catalogue?.builtAt ?? null,
      /** `marketCapUsd`, `liquidityUsd` (largest pool) and `imageUrl` come from `marketSource` and are for display only; null when it has none. */
      pairs: pairs.filter((p) => p.status === "AVAILABLE").map((p) => ({ mint: p.mint, symbol: p.symbol, name: p.name, decimals: p.decimals, mintable: p.mintable, risks: p.risks, marketCapUsd: p.market?.marketCapUsd ?? null, liquidityUsd: p.market?.liquidityUsd ?? null, imageUrl: p.market?.imageUrl ?? null })),
      marketSource: pairs.some((p) => p.market) ? (deps.ctx.pairMarket?.name ?? null) : null,
      notOffered: pairs.filter((p) => p.status !== "AVAILABLE").map((p) => ({ mint: p.mint, symbol: p.symbol, reason: p.reason })),
    };
  });

  /**
   * Relays the creation transaction the user signed in their wallet. The website does not talk
   * to a Solana node itself: public nodes refuse browsers, and a private node's key must not be
   * in a web page. Only a fully signed coin creation for the signed-in wallet is accepted, and
   * it is simulated first so a transaction that cannot succeed is never broadcast.
   */
  app.post("/v1/launch/send", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request) => {
    const session = requireSession(deps, request, "app");
    const body = parse(SendBody, request.body);
    const raw = Buffer.from(body.transaction, "base64");
    let checked;
    try {
      checked = checkSignedLaunch(raw, session.sub, body.mint);
    } catch (error) {
      throw new HttpError(422, "NOT_A_LAUNCH", (error as Error).message);
    }
    if (!body.rebroadcast) {
      const failure: unknown = await deps.ctx.reader.simulate(checked.transaction, []).then((result) => result.err, (error: Error) => error.message);
      if (failure) {
        const reason = typeof failure === "string" ? failure : JSON.stringify(failure);
        const hint = /InsufficientFunds|AccountNotFound|InvalidAccountForFee/.test(reason) ? " The wallet does not hold enough SOL for the creation cost and fees." : "";
        throw new HttpError(422, "LAUNCH_WOULD_FAIL", `The transaction would fail on-chain (${reason}).${hint} Nothing was sent.`);
      }
    }
    try {
      await deps.ctx.reader.send(raw);
    } catch (error) {
      // A rebroadcast of a transaction that already landed is refused by the node; that is fine.
      if (!body.rebroadcast) throw new HttpError(502, "BROADCAST_FAILED", `The network did not accept the transaction: ${(error as Error).message}`);
    }
    return { signature: checked.signature };
  });

  // The launch page polls this every few seconds while a transaction finalizes.
  app.post("/v1/launch/confirm", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (request, reply) => {
    const session = requireSession(deps, request, "app");
    const body = parse(ConfirmBody, request.body);
    const result = await verifyLaunch(deps.ctx.reader, body.signature, body.mint, session.sub);
    if (result.status === "PENDING") return reply.code(202).send({ status: "PENDING", detail: "The transaction is not finalized yet. Try again shortly." });
    if (result.status === "FAILED") throw new HttpError(422, "LAUNCH_NOT_VERIFIED", result.reason);
    await deps.ctx.db.auditLog.create({ data: { actorWallet: session.sub, actorRole: "CREATOR", action: "TOKEN_LAUNCH_CONFIRMED", targetType: "Token", targetId: body.mint, after: { signature: body.signature, slot: result.slot }, ip: request.ip } });
    return { status: "CONFIRMED", mint: body.mint, next: `/register?mint=${body.mint}` };
  });

  /** Serves files from the local-dev metadata storage. Hardened against content sniffing. */
  app.get("/v1/metadata/:key", async (request, reply) => {
    const { key } = parse(z.object({ key: z.string().regex(/^[a-f0-9]{32}\.(json|img)$/) }), request.params);
    const file = deps.metadata ? await deps.metadata.get(key) : null;
    if (!file) throw new HttpError(404, "NOT_FOUND", "Not found.");
    return reply
      .header("content-type", file.contentType)
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .header("cache-control", "public, max-age=31536000, immutable")
      .send(file.body);
  });
}
