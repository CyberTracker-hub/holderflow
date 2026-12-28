import { SIGNER_FEATURES, SIGNER_NO_REFUNDS, SIGNER_NO_TRANSFERS, SigningCore, SigningRejectedError, type ChainReader, type KeyStore, type SigningAuditEntry, type SigningLimits, type SpendLog } from "@holderflow/blockchain";
import { constantTimeEqual } from "@holderflow/security";
import Fastify, { type FastifyInstance } from "fastify";
import { appendFileSync, existsSync, renameSync, statSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { XLayerRejected, type XLayerVault } from "./xlayer";

/** Tells the application that this signer can hold The Big DAM's vault on X Layer. */
export const SIGNER_XLAYER_VAULT = "xlayer-vault";

export interface SignerAppDeps {
  /** The Big DAM's vault on X Layer. Absent: this signer has no X Layer endpoints at all. */
  xlayer?: XLayerVault;
  reader: ChainReader;
  keys: KeyStore;
  spendLog: SpendLog;
  limits: SigningLimits;
  authToken: string;
  /** Refuse every refund: nothing leaves a vault towards its creator. */
  refundsDisabled?: boolean;
  /** When true, the service signs no transfer of a vault's tokens to another wallet. */
  transfersDisabled?: boolean;
  /** Presence of this file halts all signing. Removing it requires host access — by design. */
  haltFile: string;
  auditFile: string;
  /**
   * One-time pairing, for unattended test installations only. While this file exists and is
   * younger than `pairingTtlMs`, the first caller of POST /v1/pair receives the access token
   * and the file is consumed. Leave undefined (as on mainnet) to have no such endpoint.
   */
  pairingFile?: string;
  pairingTtlMs?: number;
  logger?: boolean;
}

export const DEFAULT_PAIRING_TTL_MS = 2 * 60 * 60 * 1000;

const IntentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("SWAP"),
    campaignId: z.string().min(1).max(64),
    roundId: z.string().min(1).max(64),
    mint: z.string().min(32).max(44),
    tokenProgram: z.string().min(32).max(44),
    maxLamportsOut: z.string().regex(/^\d+$/),
    minTokensIn: z.string().regex(/^\d+$/),
    venuePrograms: z.array(z.string().min(32).max(44)).min(1).max(8),
  }),
  z.object({
    kind: z.literal("DISTRIBUTION"),
    campaignId: z.string().min(1).max(64),
    roundId: z.string().min(1).max(64),
    mint: z.string().min(32).max(44),
    tokenProgram: z.string().min(32).max(44),
    decimals: z.number().int().min(0).max(18),
    amountPerRecipient: z.string().regex(/^\d+$/),
    recipients: z.array(z.string().min(32).max(44)).min(1).max(64),
    amounts: z.array(z.string().regex(/^\d+$/)).min(1).max(64).optional(),
  }),
  z.object({
    kind: z.literal("BURN"),
    campaignId: z.string().min(1).max(64),
    roundId: z.string().min(1).max(64),
    mint: z.string().min(32).max(44),
    tokenProgram: z.string().min(32).max(44),
    decimals: z.number().int().min(0).max(18),
    amount: z.string().regex(/^[1-9]\d*$/),
  }),
  z.object({
    kind: z.literal("LP_DEPOSIT"),
    campaignId: z.string().min(1).max(64),
    roundId: z.string().min(1).max(64),
    mint: z.string().min(32).max(44),
    tokenProgram: z.string().min(32).max(44),
    poolQuoteMint: z.string().min(32).max(44),
    poolQuoteTokenProgram: z.string().min(32).max(44),
    maxBaseIn: z.string().regex(/^[1-9]\d*$/),
    maxQuoteIn: z.string().regex(/^[1-9]\d*$/),
    minLpOut: z.string().regex(/^[1-9]\d*$/),
  }),
  z.object({
    kind: z.literal("LP_BURN"),
    campaignId: z.string().min(1).max(64),
    roundId: z.string().min(1).max(64),
    mint: z.string().min(32).max(44),
    tokenProgram: z.string().min(32).max(44),
    poolQuoteMint: z.string().min(32).max(44),
    amount: z.string().regex(/^[1-9]\d*$/),
  }),
  z.object({
    kind: z.literal("COLLECT_FEES"),
    campaignId: z.string().min(1).max(64),
    mint: z.string().min(32).max(44),
    tokenProgram: z.string().min(32).max(44),
    quoteMint: z.string().min(32).max(44).optional(),
    quoteTokenProgram: z.string().min(32).max(44).optional(),
  }),
  z.object({
    kind: z.literal("QUOTE_SWAP"),
    campaignId: z.string().min(1).max(64),
    roundId: z.string().min(1).max(64),
    mint: z.string().min(32).max(44),
    tokenProgram: z.string().min(32).max(44),
    quoteMint: z.string().min(32).max(44),
    quoteTokenProgram: z.string().min(32).max(44),
    maxQuoteOut: z.string().regex(/^[1-9]\d*$/),
    minTokensIn: z.string().regex(/^[1-9]\d*$/),
    venuePrograms: z.array(z.string().min(32).max(44)).min(1).max(8),
  }),
  z.object({
    kind: z.literal("QUOTE_CONVERT"),
    campaignId: z.string().min(1).max(64),
    mint: z.string().min(32).max(44),
    tokenProgram: z.string().min(32).max(44),
    quoteMint: z.string().min(32).max(44),
    quoteTokenProgram: z.string().min(32).max(44),
    maxQuoteOut: z.string().regex(/^[1-9]\d*$/),
    minLamportsIn: z.string().regex(/^[1-9]\d*$/),
    venuePrograms: z.array(z.string().min(32).max(44)).min(1).max(8),
  }),
  z.object({
    kind: z.literal("REFUND"),
    campaignId: z.string().min(1).max(64),
    mint: z.string().min(32).max(44),
    tokenProgram: z.string().min(32).max(44),
    decimals: z.number().int().min(0).max(18),
  }),
]);

const SignSchema = z.object({ keyId: z.string().regex(/^[A-Za-z0-9-]+$/), transaction: z.string().min(1).max(4_096), intent: IntentSchema });
const VaultSchema = z.object({ label: z.string().min(1).max(80), refundAddress: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/) });

/**
 * The isolated signing service. It exposes exactly three operations — create a vault key
 * (bound for life to its creator's refund address), sign a policy-conforming transaction,
 * halt — and has no endpoint that exports a key, signs an arbitrary message, changes a
 * limit or changes a refund address at runtime.
 */
export function buildSignerApp(deps: SignerAppDeps): FastifyInstance {
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 16_384 });
  const halted = () => existsSync(deps.haltFile);

  const core = new SigningCore({
    reader: deps.reader,
    keys: deps.keys,
    spendLog: deps.spendLog,
    limits: deps.limits,
    killSwitch: halted,
    refundsDisabled: deps.refundsDisabled,
    transfersDisabled: deps.transfersDisabled,
    audit: (entry: SigningAuditEntry) => {
      appendFileSync(deps.auditFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      app.log.info({ signing: entry }, "signing decision");
    },
  });

  /**
   * Consumes the pairing file. The rename is atomic, so of several simultaneous callers
   * exactly one succeeds; afterwards — or once the file is too old — pairing is closed for good.
   */
  const claimPairing = (): boolean => {
    if (!deps.pairingFile) return false;
    try {
      const age = Date.now() - statSync(deps.pairingFile).mtimeMs;
      renameSync(deps.pairingFile, `${deps.pairingFile}.used`);
      return age <= (deps.pairingTtlMs ?? DEFAULT_PAIRING_TTL_MS);
    } catch {
      return false;
    }
  };

  app.addHook("onRequest", async (request, reply) => {
    if (request.url === "/health" || (request.method === "POST" && request.url === "/v1/pair")) return;
    const header = request.headers.authorization ?? "";
    if (!constantTimeEqual(header, `Bearer ${deps.authToken}`)) {
      app.log.warn({ ip: request.ip, url: request.url }, "unauthorized signer request");
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  // `features` tells the application which request shapes this build understands, so it never
  // buys tokens for a payout this signer would refuse.
  app.get("/health", { logLevel: "warn" }, async () => ({ status: halted() ? "halted" : "ok", features: [...SIGNER_FEATURES, ...(deps.refundsDisabled ? [SIGNER_NO_REFUNDS] : []), ...(deps.transfersDisabled ? [SIGNER_NO_TRANSFERS] : []), ...(deps.xlayer ? [SIGNER_XLAYER_VAULT] : [])] }));

  /**
   * Hands the access token to the first caller, once. The service listens only on a private
   * address, so "the first caller" is the app server being installed next to it. This trades
   * a human carrying the token between two servers for trust in that private network during
   * the pairing window — acceptable for a test network, and not offered on mainnet.
   */
  app.post("/v1/pair", async (request, reply) => {
    const granted = claimPairing();
    appendFileSync(deps.auditFile, `${JSON.stringify({ at: new Date().toISOString(), kind: "PAIRING", outcome: granted ? "GRANTED" : "REFUSED", ip: request.ip })}\n`, { mode: 0o600 });
    app.log.warn({ ip: request.ip, granted }, "pairing request");
    if (!granted) return reply.code(410).send({ error: "pairing is closed" });
    return { token: deps.authToken };
  });

  app.post("/v1/vaults", async (request, reply) => {
    const body = VaultSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid request" });
    if (halted()) return reply.code(503).send({ error: "signing is halted" });
    try {
      return await core.createVault(body.data.label, body.data.refundAddress);
    } catch {
      return reply.code(400).send({ error: "invalid refund address" });
    }
  });

  app.post("/v1/sign", async (request, reply) => {
    const body = SignSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid request" });
    try {
      return { signature: await core.sign(body.data) };
    } catch (error) {
      if (error instanceof SigningRejectedError) return reply.code(422).send({ error: error.reason });
      app.log.error({ error: String(error) }, "signer failure");
      return reply.code(500).send({ error: "internal signer error" });
    }
  });

  /*
   * The Big DAM's vault on X Layer. Three operations: make the vault (once), read its address,
   * and sign a buy of the main token or a burn of it. The request carries numbers, never a
   * transaction: the signer builds what it signs.
   */
  if (deps.xlayer) {
    const xlayer = deps.xlayer;
    const Wei = z.string().regex(/^[1-9]\d{0,38}$/);
    const XSignSchema = z.object({
      intent: z.discriminatedUnion("kind", [z.object({ kind: z.literal("BUY"), amountWei: Wei, minTokensOut: Wei }), z.object({ kind: z.literal("BURN"), amount: Wei })]),
      nonce: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      gas: Wei,
      gasPrice: Wei,
    });
    app.get("/v1/x/vault", async (_request, reply) => {
      const address = xlayer.address();
      return address ? { address } : reply.code(404).send({ error: "no vault has been made" });
    });
    app.post("/v1/x/vault", async (_request, reply) => {
      if (halted()) return reply.code(503).send({ error: "signing is halted" });
      return xlayer.create();
    });
    app.post("/v1/x/sign", async (request, reply) => {
      const body = XSignSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "invalid request" });
      if (halted()) return reply.code(422).send({ error: "signing is halted" });
      const { intent, nonce, gas, gasPrice } = body.data;
      try {
        const raw = await xlayer.sign(intent.kind === "BUY" ? { kind: "BUY", amountWei: BigInt(intent.amountWei), minTokensOut: BigInt(intent.minTokensOut) } : { kind: "BURN", amount: BigInt(intent.amount) }, { nonce, gas: BigInt(gas), gasPrice: BigInt(gasPrice) });
        return { transaction: raw };
      } catch (error) {
        if (error instanceof XLayerRejected) return reply.code(422).send({ error: error.reason });
        app.log.error({ error: String(error) }, "xlayer signer failure");
        return reply.code(500).send({ error: "internal signer error" });
      }
    });
  }

  /** Emergency stop. One-way over the network: resuming requires removing the halt file on the host. */
  app.post("/v1/halt", async (request) => {
    writeFileSync(deps.haltFile, JSON.stringify({ at: new Date().toISOString(), ip: request.ip }), { mode: 0o600 });
    app.log.warn({ ip: request.ip }, "signing halted");
    return { status: "halted" };
  });

  return app;
}
