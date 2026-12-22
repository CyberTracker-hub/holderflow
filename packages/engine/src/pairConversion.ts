import { reconcileConvertSettlement, runPairConvert, waitForConfirmation, type ConvertSettlement } from "@holderflow/blockchain";
import { Prisma, acquireCampaignLock, appendLedger, appendQuoteLedger, quoteBalances, releaseCampaignLock, writeAudit } from "@holderflow/database";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { randomUUID } from "node:crypto";
import type { EngineContext } from "./context";
import { refreshVaultBalance } from "./deposits";

/**
 * Exchanging pair tokens for SOL.
 *
 * A coin paired with something other than SOL pays its creator fees in that token. Two vaults
 * need SOL out of it:
 *
 *   - A vault that holds a pair token its own coin is not paired with. In practice that is the
 *     central vault, which is paid 30% of every paired coin's fees in that coin's pair token.
 *     All of it is exchanged, and the SOL then runs the vault's ordinary mechanism.
 *   - A paired coin's own vault, which earns no SOL at all but pays network fees in SOL. When
 *     its SOL falls under a floor, just enough of its pair token is exchanged to refill it. The
 *     rest stays to buy the coin with.
 *
 * Only pair tokens Pump.fun lists are exchanged: anyone can send any token to a vault, and an
 * unlisted one is left where it is. A vault's own coin is never exchanged; the signer refuses a
 * transaction that moves it.
 */

/** Under this much SOL a paired coin's vault refills, up to the target. */
export const PAIR_SOL_FLOOR_LAMPORTS = 10_000_000n;
export const PAIR_SOL_TARGET_LAMPORTS = 30_000_000n;
/** An exchange is not worth sending unless the vault ends up at least this much richer, fees paid. */
export const MIN_CONVERSION_NET_LAMPORTS = 1_000_000n;
/** The vault must be able to pay for the transaction, and for the wrapped-SOL account it opens and closes. */
const MIN_VAULT_BALANCE_LAMPORTS = 4_000_000n;
const LOCK_TTL_MS = 5 * 60_000;
const IDLE_STATES = ["AWAITING_FUNDS", "READY", "COMPLETED", "PAUSED"];

export type PairConversionResult =
  | { outcome: "SKIPPED"; reason: string }
  | { outcome: "NOTHING_TO_CONVERT" }
  | { outcome: "REJECTED"; mint: string; reason: string }
  | { outcome: "PENDING"; detail: string }
  | { outcome: "CONVERTED"; signature: string; spent: Array<{ mint: string; amount: bigint }>; lamports: bigint }
  | { outcome: "FAILED"; error: string };

interface PendingRow {
  signature: string;
  lastValidBlockHeight: bigint | null;
}

/** Makes at most one exchange for a campaign's vault. Whatever an earlier call left unconfirmed is resolved first. */
export async function convertPairTokens(ctx: EngineContext, campaignId: string, options: { jobId: string }): Promise<PairConversionResult> {
  if (!ctx.pairingEnabled) return { outcome: "SKIPPED", reason: "pairing is switched off" };
  const converter = ctx.pairConverter;
  if (!converter || !ctx.pairList) return { outcome: "SKIPPED", reason: "no exchange for pair tokens is configured" };
  const blocks = await ctx.executionBlocks();
  if (blocks.length > 0) return { outcome: "SKIPPED", reason: `execution blocked: ${blocks.join(", ")}` };
  if (!(await ctx.signer.supports?.("pair-tokens"))) return { outcome: "SKIPPED", reason: "the signing service is too old for pair tokens; update it" };
  if (!(await acquireCampaignLock(ctx.db, campaignId, options.jobId, LOCK_TTL_MS, ctx.now()))) return { outcome: "SKIPPED", reason: "another worker holds the campaign lock" };
  try {
    const campaign = await ctx.db.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { vault: true, token: true } });
    if (!campaign.vault) return { outcome: "SKIPPED", reason: "campaign has no vault" };
    if (!IDLE_STATES.includes(campaign.state)) return { outcome: "SKIPPED", reason: `campaign is ${campaign.state}` };
    const keys = { vault: new PublicKey(campaign.vault.address), mint: new PublicKey(campaign.mint), tokenProgram: new PublicKey(campaign.token.tokenProgram) };

    // Anything already signed is resolved from its signature before anything new is sent.
    const pending = await ctx.db.$queryRaw<PendingRow[]>(
      Prisma.sql`SELECT "signature", "lastValidBlockHeight" FROM "BlockchainTransaction" WHERE "campaignId" = ${campaign.id} AND "kind"::text = 'PAIR_CONVERSION' AND "status"::text IN ('SUBMITTED', 'AMBIGUOUS') ORDER BY "createdAt" ASC`,
    );
    for (const row of pending) {
      const state = await waitForConfirmation({ reader: ctx.reader, ...(ctx.sleep ? { sleep: ctx.sleep } : {}), confirmTimeoutMs: 20_000 }, row.signature, Number(row.lastValidBlockHeight ?? 0n));
      const settled = await settle(ctx, campaign.id, keys, row.signature, state);
      if (settled.outcome !== "NOTHING_TO_CONVERT") return settled;
    }

    const books = await quoteBalances(ctx.db, campaign.id);
    const candidates = [...books.entries()].filter(([mint, amount]) => amount > 0n && mint !== campaign.mint).sort(([a], [b]) => (a < b ? -1 : 1));
    if (candidates.length === 0) return { outcome: "NOTHING_TO_CONVERT" };

    const lamports = await ctx.reader.getBalance(keys.vault);
    if (lamports < MIN_VAULT_BALANCE_LAMPORTS) return { outcome: "SKIPPED", reason: "the vault holds too little SOL to pay for an exchange" };
    const pump = await ctx.readPumpState(campaign.mint);
    const ownPair = pump.venue !== "NOT_PUMP" && !pump.quoteIsSol ? pump.quoteMint : null;
    const listed = await ctx.pairList();

    let lastRejection: PairConversionResult | null = null;
    for (const [mintAddress, booked] of candidates) {
      if (!listed.has(mintAddress)) continue;
      const quoteMint = new PublicKey(mintAddress);
      const mintAccount = await ctx.reader.getAccount(quoteMint);
      if (!mintAccount || !(mintAccount.owner.equals(TOKEN_PROGRAM_ID) || mintAccount.owner.equals(TOKEN_2022_PROGRAM_ID))) continue;
      const quoteTokenProgram = mintAccount.owner;
      const account = await ctx.reader.getAccount(getAssociatedTokenAddressSync(quoteMint, keys.vault, true, quoteTokenProgram));
      const held = account && account.data.length >= 72 ? account.data.readBigUInt64LE(64) : 0n;
      // Only what is both in the vault and on its books: never a token that has not been booked.
      const available = held < booked ? held : booked;
      if (available <= 0n) continue;

      const request = {
        ...keys,
        quoteMint,
        quoteTokenProgram,
        spend: available,
        slippageBps: ctx.limits.maxSlippageBps,
        maxPriorityFeeMicroLamports: ctx.limits.maxPriorityFeeMicroLamports,
        maxComputeUnits: ctx.limits.maxComputeUnits,
      };
      if (mintAddress === ownPair) {
        // The coin's own pair token is what the vault buys with. Only a refill of its SOL is exchanged.
        if (lamports >= PAIR_SOL_FLOOR_LAMPORTS) continue;
        const wanted = PAIR_SOL_TARGET_LAMPORTS - lamports;
        let all;
        try {
          all = await converter.quote(request);
        } catch (error) {
          lastRejection = { outcome: "REJECTED", mint: mintAddress, reason: `quote failed: ${(error as Error).message}` };
          continue;
        }
        if (all.expectedLamports <= 0n) continue;
        // A tenth more than the price says, so that slippage and the fee do not leave the refill short.
        const part = (available * wanted * 11n) / (all.expectedLamports * 10n) + 1n;
        request.spend = part < available ? part : available;
      }

      const outcome = await runPairConvert({
        runtime: { reader: ctx.reader, signer: ctx.signer, ...(ctx.sleep ? { sleep: ctx.sleep } : {}) },
        converter,
        request,
        policy: { maxPriceImpactBps: ctx.limits.maxPriceImpactBps, maxSlippageBps: ctx.limits.maxSlippageBps, maxQuoteAgeMs: ctx.limits.maxQuoteAgeMs },
        minNetLamports: MIN_CONVERSION_NET_LAMPORTS,
        keyId: campaign.vault.signerKeyId,
        campaignId: campaign.id,
        now: () => ctx.now().getTime(),
        onSigned: async (signature, lastValidBlockHeight) => {
          // Raw SQL: the transaction kind is newer than the Prisma client in some build environments.
          await ctx.db.$executeRaw(
            Prisma.sql`INSERT INTO "BlockchainTransaction" ("id", "signature", "campaignId", "kind", "status", "lastValidBlockHeight", "submittedAt", "updatedAt") VALUES (${`pc_${randomUUID()}`}, ${signature}, ${campaign.id}, 'PAIR_CONVERSION'::"TxKind", 'SUBMITTED'::"TxStatus", ${BigInt(lastValidBlockHeight)}, ${ctx.now()}, ${ctx.now()})`,
          );
          await ctx.checkpoint?.("pair-conversion:signed");
        },
      });
      await ctx.checkpoint?.("pair-conversion:broadcast");
      if (outcome.status === "REJECTED") {
        // Nothing was signed. The next pair token, if there is one, still gets its turn.
        lastRejection = { outcome: "REJECTED", mint: mintAddress, reason: outcome.reason };
        continue;
      }
      if (outcome.status === "CONFIRMED") return await book(ctx, campaign.id, outcome.settlement);
      return await settle(ctx, campaign.id, keys, outcome.signature, outcome.status === "AMBIGUOUS" ? "UNKNOWN" : outcome.status);
    }
    return lastRejection ?? { outcome: "NOTHING_TO_CONVERT" };
  } finally {
    await releaseCampaignLock(ctx.db, campaignId, options.jobId);
  }
}

/** Resolves a sent exchange from its signature. */
async function settle(
  ctx: EngineContext,
  campaignId: string,
  keys: { vault: PublicKey; mint: PublicKey; tokenProgram: PublicKey },
  signature: string,
  state: "CONFIRMED" | "FAILED" | "EXPIRED" | "UNKNOWN",
): Promise<PairConversionResult> {
  const mark = (data: Prisma.BlockchainTransactionUpdateManyMutationInput) => ctx.db.blockchainTransaction.updateMany({ where: { signature }, data });
  if (state === "UNKNOWN") {
    await mark({ status: "AMBIGUOUS" });
    return { outcome: "PENDING", detail: "an exchange is unconfirmed; it will be reconciled, not resent" };
  }
  if (state === "EXPIRED") {
    // The blockhash expired and the signature never appeared: nothing happened, nothing was paid.
    await mark({ status: "EXPIRED" });
    return { outcome: "NOTHING_TO_CONVERT" };
  }
  if (state === "FAILED") {
    const facts = await ctx.reader.getTransaction(signature);
    if (!facts) {
      await mark({ status: "AMBIGUOUS" });
      return { outcome: "PENDING", detail: "the failed exchange is not yet readable from RPC" };
    }
    const fee = facts.feeLamports;
    await ctx.db.$transaction(async (db) => {
      await appendLedger(db, [{ campaignId, type: "NETWORK_FEE", asset: "SOL", amount: -fee, signature, idempotencyKey: `fee:${signature}` }]);
      await db.blockchainTransaction.updateMany({ where: { signature }, data: { status: "FAILED", slot: BigInt(facts.slot), blockTime: facts.blockTime ? new Date(facts.blockTime * 1000) : ctx.now(), feeLamports: fee, error: JSON.stringify(facts.err).slice(0, 500) } });
    });
    return { outcome: "FAILED", error: `the exchange failed on-chain: ${JSON.stringify(facts.err)}` };
  }
  const settlement = await reconcileConvertSettlement(ctx.reader, signature, keys);
  if (!settlement) {
    await mark({ status: "AMBIGUOUS" });
    return { outcome: "PENDING", detail: "the confirmed exchange is not yet readable from RPC" };
  }
  return book(ctx, campaignId, settlement);
}

/** Books a landed exchange from the transaction itself: the pair token out, the SOL in, the fee. */
async function book(ctx: EngineContext, campaignId: string, s: ConvertSettlement): Promise<PairConversionResult> {
  const now = ctx.now();
  const signature = s.signature;
  await ctx.db.$transaction(async (db) => {
    await appendQuoteLedger(
      db,
      s.spent.map((spent) => ({ campaignId, type: "CONVERT_OUT" as const, mint: spent.mint, amount: -spent.amount, signature, idempotencyKey: `qconv:${signature}:${spent.mint}` })),
    );
    const entries: Parameters<typeof appendLedger>[1] = [
      { campaignId, type: "DEPOSIT", asset: "SOL", amount: s.proceedsLamports, signature, idempotencyKey: `convert:${signature}:sol`, memo: `PAIR_CONVERSION:${s.spent.map((x) => x.mint).join(",")}`.slice(0, 190) },
      { campaignId, type: "NETWORK_FEE", asset: "SOL", amount: -s.feeLamports, signature, idempotencyKey: `fee:${signature}` },
      { campaignId, type: "ACCOUNT_RENT", asset: "SOL", amount: -s.shortfallLamports, signature, idempotencyKey: `rent:${signature}`, memo: "exchange paid out less than it cost" },
    ];
    // The signer refuses an exchange that moves the vault's own coin. If one landed anyway, the
    // books still have to equal the chain, and it must not pass unnoticed.
    if (s.coinDelta !== 0n) {
      entries.push({ campaignId, type: "ADJUSTMENT", asset: "TOKEN", amount: s.coinDelta, signature, idempotencyKey: `convert:${signature}:coin`, memo: "an exchange moved the vault's own coin" });
      await writeAudit(db, { action: "PAIR_CONVERSION_MOVED_COIN", targetType: "Campaign", targetId: campaignId, after: { signature, coinDelta: s.coinDelta.toString() } });
    }
    await appendLedger(db, entries);
    await db.blockchainTransaction.updateMany({ where: { signature }, data: { status: "CONFIRMED", slot: BigInt(s.slot), blockTime: s.blockTime ? new Date(s.blockTime * 1000) : now, feeLamports: s.feeLamports, confirmedAt: now } });
  });
  // No event and no FeeDeposit row: the site does not show pair-token income yet (docs/PAIRING.md, step 7).
  await refreshVaultBalance(ctx, campaignId);
  if (s.coinDelta !== 0n) {
    ctx.logger.error({ campaignId, signature, coinDelta: s.coinDelta.toString() }, "an exchange moved the vault's own coin");
    return { outcome: "FAILED", error: "the exchange moved the vault's own coin; it has been booked and flagged" };
  }
  return { outcome: "CONVERTED", signature, spent: s.spent, lamports: s.proceedsLamports };
}
