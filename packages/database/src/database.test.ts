import internals from "@prisma/internals";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StaleStateError, acquireCampaignLock, appendLedger, appendTokenBurn, bigToDec, decToBig, lamportsSpentSince, ledgerBalance, releaseCampaignLock, tokensBurned, transitionCampaign, QuoteOverdrawError, appendQuoteLedger, quoteBalance, quoteBalances, quoteTotals } from "./index";
import { startTestDatabase, type TestDatabase } from "./testing";

let t: TestDatabase;

async function seedCampaign(mint: string) {
  await t.db.token.create({
    data: { mint, decimals: 6, tokenProgram: "Token", supply: bigToDec(10n ** 15n), venue: "TEST", validatedAt: new Date() },
  });
  return t.db.campaign.create({
    data: { mint, creatorWallet: "Creator", state: "READY", creatorEvidence: {}, riskDisclosureVersion: "test" },
  });
}

beforeAll(async () => {
  t = await startTestDatabase();
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

describe("migrations match the Prisma schema", () => {
  it("has every model, column and nullability the client expects", async () => {
    const schema = fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url));
    const dmmf = await internals.getDMMF({ datamodel: readFileSync(schema, "utf8") });
    const client = new pg.Client({ connectionString: t.url });
    await client.connect();
    const { rows } = await client.query(
      "SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public'",
    );
    await client.end();
    const actual = new Map(rows.map((r: { table_name: string; column_name: string; is_nullable: string }) => [`${r.table_name}.${r.column_name}`, r.is_nullable === "YES"]));
    const problems: string[] = [];
    for (const model of dmmf.datamodel.models) {
      for (const field of model.fields) {
        if (field.kind === "object") continue;
        const key = `${model.name}.${field.name}`;
        if (!actual.has(key)) problems.push(`missing column ${key}`);
        else if (actual.get(key) === field.isRequired) problems.push(`nullability mismatch on ${key}`);
      }
    }
    expect(problems).toEqual([]);
    expect(dmmf.datamodel.models.length).toBeGreaterThanOrEqual(22);
  });
});

describe("critical invariant: one distribution per campaign and wallet", () => {
  it("lets exactly one of many concurrent inserts win", async () => {
    const campaign = await seedCampaign("MintUnique1");
    const round = await t.db.distributionRound.create({
      data: { campaignId: campaign.id, number: 1, trigger: "TEST", availableLamports: 1n, budgetLamports: 1n },
    });
    const attempts = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        t.db.distributionRecipient.create({
          data: { campaignId: campaign.id, roundId: round.id, wallet: "WalletA", amount: bigToDec(5n) },
        }),
      ),
    );
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(await t.db.distributionRecipient.count({ where: { campaignId: campaign.id, wallet: "WalletA" } })).toBe(1);
  });

  it("skips duplicates in bulk selection writes instead of double-allocating", async () => {
    const campaign = await seedCampaign("MintUnique2");
    const r1 = await t.db.distributionRound.create({ data: { campaignId: campaign.id, number: 1, trigger: "TEST", availableLamports: 1n, budgetLamports: 1n } });
    const r2 = await t.db.distributionRound.create({ data: { campaignId: campaign.id, number: 2, trigger: "TEST", availableLamports: 1n, budgetLamports: 1n } });
    const rows = (roundId: string) => ["W1", "W2", "W3"].map((wallet) => ({ campaignId: campaign.id, roundId, wallet, amount: bigToDec(1n) }));
    const [a, b] = await Promise.all([
      t.db.distributionRecipient.createMany({ data: rows(r1.id), skipDuplicates: true }),
      t.db.distributionRecipient.createMany({ data: rows(r2.id), skipDuplicates: true }),
    ]);
    expect(a.count + b.count).toBe(3);
  });

  it("lets a holder row repeat in a later round, never within one round, and leaves the enrolled guarantee intact", async () => {
    const campaign = await seedCampaign("MintUnique3");
    const r1 = await t.db.distributionRound.create({ data: { campaignId: campaign.id, number: 1, trigger: "TEST", availableLamports: 1n, budgetLamports: 1n } });
    const r2 = await t.db.distributionRound.create({ data: { campaignId: campaign.id, number: 2, trigger: "TEST", availableLamports: 1n, budgetLamports: 1n } });
    const insert = (id: string, roundId: string, wallet: string, repeatable: boolean) =>
      t.db.$executeRaw`INSERT INTO "DistributionRecipient" ("id", "campaignId", "roundId", "wallet", "amount", "repeatable", "updatedAt") VALUES (${id}, ${campaign.id}, ${roundId}, ${wallet}, 1, ${repeatable}, NOW()) ON CONFLICT DO NOTHING`;

    expect(await insert("h1", r1.id, "Holder", true)).toBe(1);
    expect(await insert("h2", r2.id, "Holder", true)).toBe(1); // next round: allowed
    expect(await insert("h3", r2.id, "Holder", true)).toBe(0); // same round again: refused
    // An enrolled recipient is still limited to one distribution per campaign.
    expect(await insert("e1", r1.id, "Enrolled", false)).toBe(1);
    expect(await insert("e2", r2.id, "Enrolled", false)).toBe(0);
    await expect(t.db.distributionRecipient.create({ data: { campaignId: campaign.id, roundId: r2.id, wallet: "Enrolled", amount: bigToDec(1n) } })).rejects.toThrow();
    expect(await t.db.distributionRecipient.count({ where: { campaignId: campaign.id } })).toBe(3);
  });
});

describe("ledger", () => {
  it("is idempotent, sums exactly and rejects mutation", async () => {
    const campaign = await seedCampaign("MintLedger");
    const entries = [
      { campaignId: campaign.id, type: "DEPOSIT" as const, asset: "SOL" as const, amount: 1_000_000_000n, idempotencyKey: "deposit:sig1" },
      { campaignId: campaign.id, type: "SWAP_SOL_OUT" as const, asset: "SOL" as const, amount: -400_000_000n, idempotencyKey: "swap:sig2:sol" },
      { campaignId: campaign.id, type: "SWAP_TOKEN_IN" as const, asset: "TOKEN" as const, amount: 18_446_744_073_709_551_615n, idempotencyKey: "swap:sig2:token" },
      { campaignId: campaign.id, type: "NETWORK_FEE" as const, asset: "SOL" as const, amount: -5_000n, idempotencyKey: "fee:sig2" },
    ];
    expect(await appendLedger(t.db, entries)).toBe(4);
    expect(await appendLedger(t.db, entries)).toBe(0); // duplicate webhook / replayed job
    expect(await ledgerBalance(t.db, campaign.id)).toEqual({ sol: 599_995_000n, token: 18_446_744_073_709_551_615n });
    expect(await lamportsSpentSince(t.db, campaign.id, new Date(Date.now() - 86_400_000))).toBe(400_005_000n);

    // The database trigger rejects edits and deletes; the rows must be untouched afterwards.
    await expect(t.db.ledgerEntry.updateMany({ where: { campaignId: campaign.id }, data: { memo: "edited" } })).rejects.toThrow();
    await expect(t.db.ledgerEntry.deleteMany({ where: { campaignId: campaign.id } })).rejects.toThrow();
    expect(await t.db.ledgerEntry.count({ where: { campaignId: campaign.id, memo: null } })).toBe(4);
  });

  it("rejects entries with the wrong sign", async () => {
    const campaign = await seedCampaign("MintLedgerSign");
    await expect(
      appendLedger(t.db, [{ campaignId: campaign.id, type: "DEPOSIT", asset: "SOL", amount: -1n, idempotencyKey: "bad:1" }]),
    ).rejects.toThrow();
  });

  it("books a burn once, as tokens leaving the vault, and refuses a burn of SOL or a burn with the wrong sign", async () => {
    const campaign = await seedCampaign("MintBurn");
    const round = await t.db.distributionRound.create({ data: { campaignId: campaign.id, number: 1, status: "RECONCILING", trigger: "TEST", availableLamports: 0n, budgetLamports: 0n, purchaseLamports: 0n, eligibleCount: 0, plannedRecipients: 0, eligibleSnapshot: {}, startedAt: new Date() } });
    await appendLedger(t.db, [{ campaignId: campaign.id, roundId: round.id, type: "SWAP_TOKEN_IN", asset: "TOKEN", amount: 1_000n, idempotencyKey: "swap:burn-test:token" }]);
    const burn = { campaignId: campaign.id, roundId: round.id, amount: 400n, signature: "burnSig1" };
    expect(await appendTokenBurn(t.db, burn)).toBe(1);
    expect(await appendTokenBurn(t.db, burn)).toBe(0); // the same burn settled twice is booked once
    expect(await tokensBurned(t.db, campaign.id)).toBe(400n);
    expect(await ledgerBalance(t.db, campaign.id)).toEqual({ sol: 0n, token: 600n });
    await expect(appendTokenBurn(t.db, { ...burn, amount: 0n, signature: "burnSig2" })).rejects.toThrow();

    const raw = (asset: string, amount: string, key: string) =>
      t.db.$executeRawUnsafe(`INSERT INTO "LedgerEntry" ("id", "campaignId", "type", "asset", "amount", "idempotencyKey") VALUES ('${key}', '${campaign.id}', 'TOKEN_BURN'::"LedgerType", '${asset}'::"LedgerAsset", ${amount}, '${key}')`);
    await expect(raw("TOKEN", "5", "burn-positive")).rejects.toThrow(); // a burn can only reduce what the vault holds
    await expect(raw("SOL", "-5", "burn-sol")).rejects.toThrow(); // SOL is never burned
    expect(await tokensBurned(t.db, campaign.id)).toBe(400n);
    // The new transaction kind exists for the burn itself.
    const kinds = await t.db.$queryRawUnsafe<Array<{ v: string }>>(`SELECT unnest(enum_range(NULL::"TxKind"))::text AS v`);
    expect(kinds.map((k) => k.v)).toEqual(expect.arrayContaining(["BURN", "FEE_COLLECTION"]));
  });

  it("keeps pair-token books per mint, apart from the SOL and token books", async () => {
    const campaign = await seedCampaign("MintQuoteBooks");
    const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const OTHER = "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn";
    await appendLedger(t.db, [{ campaignId: campaign.id, type: "DEPOSIT", asset: "SOL", amount: 10_000_000n, idempotencyKey: "deposit:starter" }]);

    const entries = [
      { campaignId: campaign.id, type: "DEPOSIT" as const, mint: USDC, amount: 7_000_000n, signature: "fee1", idempotencyKey: "qdeposit:fee1", source: "VERIFIED_CREATOR_FEE" },
      { campaignId: campaign.id, type: "DEPOSIT" as const, mint: OTHER, amount: 18_446_744_073_709_551_615n, signature: "fee2", idempotencyKey: "qdeposit:fee2" },
      { campaignId: campaign.id, type: "SWAP_OUT" as const, mint: USDC, amount: -5_000_000n, signature: "buy1", idempotencyKey: "qswap:buy1" },
      { campaignId: campaign.id, type: "CONVERT_OUT" as const, mint: USDC, amount: -1_500_000n, signature: "conv1", idempotencyKey: "qconvert:conv1" },
    ];
    expect(await appendQuoteLedger(t.db, entries)).toBe(4);
    expect(await appendQuoteLedger(t.db, entries)).toBe(0); // a replayed job writes nothing twice

    expect(await quoteBalance(t.db, campaign.id, USDC)).toBe(500_000n);
    expect(await quoteBalances(t.db, campaign.id)).toEqual(new Map([[USDC, 500_000n], [OTHER, 18_446_744_073_709_551_615n]]));
    expect(await quoteTotals(t.db, campaign.id, USDC)).toEqual({ deposited: 7_000_000n, spentOnPurchases: 5_000_000n, converted: 1_500_000n, adjustments: 0n });
    expect(await quoteBalance(t.db, campaign.id, "So11111111111111111111111111111111111111112")).toBe(0n);
    // The SOL and token books did not move.
    expect(await ledgerBalance(t.db, campaign.id)).toEqual({ sol: 10_000_000n, token: 0n });
  });

  it("never lets pair-token books go negative, checks signs and types, and is append-only", async () => {
    const campaign = await seedCampaign("MintQuoteGuard");
    const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
    const base = { campaignId: campaign.id, mint: USDC };
    // Spending a pair token the vault was never recorded as holding is refused, and nothing is written.
    await expect(appendQuoteLedger(t.db, [{ ...base, type: "SWAP_OUT", amount: -1n, idempotencyKey: "q:early" }])).rejects.toBeInstanceOf(QuoteOverdrawError);
    await appendQuoteLedger(t.db, [{ ...base, type: "DEPOSIT", amount: 100n, idempotencyKey: "q:in" }]);
    await expect(appendQuoteLedger(t.db, [{ ...base, type: "CONVERT_OUT", amount: -101n, idempotencyKey: "q:over" }])).rejects.toMatchObject({ name: "QuoteOverdrawError", balance: 100n, amount: -101n });
    // Inside a transaction a refusal takes the rest of the batch with it.
    await expect(
      t.db.$transaction((tx) =>
        appendQuoteLedger(tx, [
          { ...base, type: "SWAP_OUT", amount: -60n, idempotencyKey: "q:a" },
          { ...base, type: "SWAP_OUT", amount: -60n, idempotencyKey: "q:b" },
        ]),
      ),
    ).rejects.toBeInstanceOf(QuoteOverdrawError);
    expect(await quoteBalance(t.db, campaign.id, USDC)).toBe(100n);
    // Exactly the balance may be spent; a correction may go either way but not below zero.
    expect(await appendQuoteLedger(t.db, [{ ...base, type: "SWAP_OUT", amount: -100n, idempotencyKey: "q:all" }])).toBe(1);
    expect(await appendQuoteLedger(t.db, [{ ...base, type: "ADJUSTMENT", amount: 5n, idempotencyKey: "q:adj", memo: "reconciled against the chain" }])).toBe(1);
    await expect(appendQuoteLedger(t.db, [{ ...base, type: "ADJUSTMENT", amount: -6n, idempotencyKey: "q:adj2" }])).rejects.toBeInstanceOf(QuoteOverdrawError);
    expect(await quoteBalance(t.db, campaign.id, USDC)).toBe(5n);

    // The database itself refuses wrong signs, unknown types and anything that is not a mint address.
    await expect(appendQuoteLedger(t.db, [{ ...base, type: "DEPOSIT", amount: -5n, idempotencyKey: "q:bad1" }])).rejects.toThrow();
    await expect(appendQuoteLedger(t.db, [{ ...base, type: "SWAP_OUT", amount: 5n, idempotencyKey: "q:bad2" }])).rejects.toThrow();
    await expect(appendQuoteLedger(t.db, [{ ...base, type: "TOKEN_BURN" as never, amount: 5n, idempotencyKey: "q:bad3" }])).rejects.toThrow();
    await expect(appendQuoteLedger(t.db, [{ ...base, mint: "usdc", type: "DEPOSIT", amount: 5n, idempotencyKey: "q:bad4" }])).rejects.toThrow();
    // And edits and deletes.
    await expect(t.db.$executeRaw`UPDATE "QuoteLedgerEntry" SET "memo" = 'edited' WHERE "campaignId" = ${campaign.id}`).rejects.toThrow();
    await expect(t.db.$executeRaw`DELETE FROM "QuoteLedgerEntry" WHERE "campaignId" = ${campaign.id}`).rejects.toThrow();
    expect(await quoteBalance(t.db, campaign.id, USDC)).toBe(5n);
  });

  it("round-trips u64 token amounts through DECIMAL without loss", () => {
    expect(decToBig(bigToDec(18_446_744_073_709_551_615n))).toBe(18_446_744_073_709_551_615n);
  });
});

describe("state transitions and locking", () => {
  it("records transitions and rejects stale or invalid ones", async () => {
    const campaign = await seedCampaign("MintState");
    await t.db.$transaction((tx) => transitionCampaign(tx, { campaignId: campaign.id, from: "READY", to: "QUOTING", trigger: "test" }));
    await expect(
      t.db.$transaction((tx) => transitionCampaign(tx, { campaignId: campaign.id, from: "READY", to: "QUOTING", trigger: "test" })),
    ).rejects.toThrow(StaleStateError);
    await expect(
      t.db.$transaction((tx) => transitionCampaign(tx, { campaignId: campaign.id, from: "QUOTING", to: "COMPLETED", trigger: "test" })),
    ).rejects.toThrow(/Invalid campaign transition/);
    const history = await t.db.campaignStateTransition.findMany({ where: { campaignId: campaign.id } });
    expect(history.map((h) => `${h.fromState}>${h.toState}`)).toEqual(["READY>QUOTING"]);
  });

  it("lets only one of two concurrent workers advance a campaign", async () => {
    const campaign = await seedCampaign("MintRace");
    const race = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        t.db.$transaction((tx) => transitionCampaign(tx, { campaignId: campaign.id, from: "READY", to: "QUOTING", trigger: `w${i}` })),
      ),
    );
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("grants the execution lock to a single holder until it expires", async () => {
    const campaign = await seedCampaign("MintLock");
    const now = new Date();
    expect(await acquireCampaignLock(t.db, campaign.id, "a", 60_000, now)).toBe(true);
    expect(await acquireCampaignLock(t.db, campaign.id, "b", 60_000, now)).toBe(false);
    expect(await acquireCampaignLock(t.db, campaign.id, "b", 60_000, new Date(now.getTime() + 61_000))).toBe(true);
    await releaseCampaignLock(t.db, campaign.id, "b");
    expect(await acquireCampaignLock(t.db, campaign.id, "c", 60_000)).toBe(true);
  });
});
