import { ENROLLMENT_TTL_DAYS, enrollRecipient, optOutRecipient, walletEligibility } from "@holderflow/engine";
import { isOnCurveAddress } from "@holderflow/security";
import { SolanaAddress } from "@holderflow/types";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ApiDeps } from "../deps";
import { HttpError, ProofSchema, parse, requireProof } from "../http";

const Body = z.object({ proof: ProofSchema });

export function registerRecipientRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const limited = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

  /** Opt in. Consent is a wallet-signed, single-use challenge; the signed text is stored as the record. */
  app.post("/v1/recipients/enroll", limited, async (request, reply) => {
    const { proof } = parse(Body, request.body);
    if (!isOnCurveAddress(proof.address)) throw new HttpError(422, "NOT_A_WALLET", "Only wallet addresses can enroll.");
    await requireProof(deps, proof, "ENROLL_RECIPIENT");
    const { expiresAt } = await enrollRecipient(deps.ctx, { address: proof.address, signedMessage: proof.message, signature: proof.signature });
    return reply.code(201).send({ enrolled: true, expiresAt: expiresAt.toISOString(), renewEveryDays: ENROLLMENT_TTL_DAYS });
  });

  /** Opt out. Effective immediately, including for rounds that are already planned. */
  app.post("/v1/recipients/opt-out", limited, async (request) => {
    const { proof } = parse(Body, request.body);
    await requireProof(deps, proof, "OPT_OUT_RECIPIENT");
    const { revoked } = await optOutRecipient(deps.ctx, { address: proof.address, signedMessage: proof.message, signature: proof.signature });
    return { enrolled: false, revokedConsents: revoked };
  });

  app.get("/v1/recipients/eligibility", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request) => {
    const { address } = parse(z.object({ address: SolanaAddress }), request.query);
    return walletEligibility(deps.ctx, address);
  });
}
