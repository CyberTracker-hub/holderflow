import { appendLedger, appendTokenBurn } from "@holderflow/database";
import { startTestDatabase, type TestDatabase } from "@holderflow/database/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EngineContext } from "./context";
import { X_QUEUE, coinLabel, createXClient, oauth1Header, oauth1Signature, planXPosts, postText, sendNextXPost, xCredentialsFrom, xLength, type XClient, type XPostResult } from "./social";

const MAIN = "7MRT2uAA9KmsmXLrnmWTTXfnn6GuG5EfL2zGfxeEUdjV";
const OTHER = "SMnmimd2QT8eKBPfM9Zk5t5Zr2tXUvS2CdS5V9Xpump";
const OPTIONS = { appUrl: "https://igloo.fun", scope: "main" as const, maxPerDay: 12, digestHours: 4 };

let database: TestDatabase;
let clock: Date;
let ctx: EngineContext;

beforeAll(async () => {
  database = await startTestDatabase();
}, 120_000);
afterAll(async () => {
  await database?.stop();
});
beforeEach(async () => {
  await database.reset();
  clock = new Date("2026-12-22T10:00:00Z");
  ctx = { db: database.db, now: () => clock, central: { mainMint: MAIN, shareBps: 3_000 } } as unknown as EngineContext;
});

const hours = (n: number) => {
  clock = new Date(clock.getTime() + n * 3_600_000);
};

async function coin(mint: string, symbol: string | null, supply = 1_000_000_000_000_000n): Promise<string> {
  await database.db.token.create({ data: { mint, name: "Test coin", symbol, decimals: 6, tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", supply: supply.toString(), venue: "PUMP_BONDING_CURVE", validatedAt: clock } });
  const campaign = await database.db.campaign.create({ data: { mint, creatorWallet: "GF4i48tsGi7wjuDRhiSt7o4Mdz7aCbVWJFFdezh6czPN", state: "READY", creatorEvidence: {}, riskDisclosureVersion: "test" } });
  return campaign.id;
}

/** One finished block, recorded the way the engine records it. `burn` 0 is a block that fractured with nothing to burn yet. */
async function block(campaignId: string, lamports: bigint, bought: bigint, burn: bigint): Promise<void> {
  const number = (await database.db.distributionRound.count({ where: { campaignId } })) + 1;
  const round = await database.db.distributionRound.create({
    data: { campaignId, number, status: "COMPLETED", trigger: "TEST", availableLamports: lamports, budgetLamports: lamports, purchaseLamports: lamports, solSpentLamports: lamports, tokensPurchased: bought.toString(), selectionAlgorithm: burn > 0n ? "igloo-seal-v1" : "igloo-fracture-v1", startedAt: clock, completedAt: clock },
  });
  await appendLedger(database.db, [{ campaignId, roundId: round.id, type: "SWAP_TOKEN_IN", asset: "TOKEN", amount: bought, signature: `buy-${campaignId}-${number}`, idempotencyKey: `swap:${campaignId}:${number}` }]);
  if (burn > 0n) await appendTokenBurn(database.db, { campaignId, roundId: round.id, amount: burn, signature: `burn-${campaignId}-${number}` });
}

const outbox = () => database.db.workerJob.findMany({ where: { queue: X_QUEUE }, orderBy: [{ createdAt: "asc" }, { jobId: "asc" }] });
const pendingTexts = async () => (await outbox()).filter((j) => j.status === "PENDING").map((j) => (j.payload as { text: string }).text);

function recordingClient(answers: XPostResult[] = []): XClient & { posted: string[] } {
  const posted: string[] = [];
  return {
    posted,
    async post(text) {
      posted.push(text);
      return answers.shift() ?? { outcome: "POSTED", id: `id-${posted.length}` };
    },
  };
}

describe("OAuth 1.0a signing", () => {
  it("reproduces the signature of the worked example in X's own documentation", () => {
    // docs.x.com "Creating a signature": example keys published by X, not real ones.
    const signature = oauth1Signature(
      "POST",
      "https://api.twitter.com/1.1/statuses/update.json",
      {
        status: "Hello Ladies + Gentlemen, a signed OAuth request!",
        include_entities: "true",
        oauth_consumer_key: "xvz1evFS4wEEPTGEFPHBog",
        oauth_nonce: "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg",
        oauth_signature_method: "HMAC-SHA1",
        oauth_timestamp: "1318622958",
        oauth_token: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb",
        oauth_version: "1.0",
      },
      "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
      "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE",
    );
    expect(signature).toBe("hCtSmYh+iHYCEqBWrE7C7hYmtUk=");
  });

  it("signs a post request without the JSON body, and puts no secret in the header", () => {
    const credentials = { apiKey: "key", apiSecret: "consumer-secret", accessToken: "token", accessTokenSecret: "token-secret" };
    const header = oauth1Header("POST", "https://api.x.com/2/tweets", credentials, { nonce: "abc", timestamp: 1_700_000_000 });
    expect(header).toMatch(/^OAuth oauth_consumer_key="key", oauth_nonce="abc", oauth_signature_method="HMAC-SHA1", oauth_timestamp="1700000000", oauth_token="token", oauth_version="1\.0", oauth_signature="[^"]+"$/);
    expect(header).not.toContain("consumer-secret");
    expect(header).not.toContain("token-secret");
  });

  it("names the keys that are missing instead of posting with half a set", () => {
    expect(xCredentialsFrom({ X_API_KEY: "a", X_ACCESS_TOKEN: "c" })).toEqual({ missing: ["X_API_SECRET", "X_ACCESS_TOKEN_SECRET"] });
    expect(xCredentialsFrom({ X_API_KEY: "a", X_API_SECRET: "b", X_ACCESS_TOKEN: "c", X_ACCESS_TOKEN_SECRET: "d" })).toHaveProperty("credentials");
  });
});

describe("the X client", () => {
  it("posts to the documented endpoint and reads the post id back", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const client = createXClient({ apiKey: "k", apiSecret: "s", accessToken: "t", accessTokenSecret: "u" }, (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ data: { id: "1870000000000000001", text: "hello" } }), { status: 201 });
    }) as unknown as typeof fetch);
    expect(await client.post("hello")).toEqual({ outcome: "POSTED", id: "1870000000000000001" });
    expect(calls[0]!.url).toBe("https://api.x.com/2/tweets");
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ text: "hello" });
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toMatch(/^OAuth /);
  });

  it("tells a refusal from a rate limit from no answer at all", async () => {
    const answering = (status: number, body = "{}") => createXClient({ apiKey: "k", apiSecret: "s", accessToken: "t", accessTokenSecret: "u" }, (async () => new Response(body, { status })) as unknown as typeof fetch);
    expect(await answering(403, '{"detail":"duplicate content"}').post("x")).toMatchObject({ outcome: "REFUSED", status: 403, retry: false });
    expect(await answering(429).post("x")).toMatchObject({ outcome: "REFUSED", status: 429, retry: true });
    expect(await answering(503).post("x")).toMatchObject({ outcome: "REFUSED", retry: true });
    expect(await answering(201, "{}").post("x")).toMatchObject({ outcome: "UNKNOWN" });
    const silent = createXClient({ apiKey: "k", apiSecret: "s", accessToken: "t", accessTokenSecret: "u" }, (async () => {
      throw new Error("socket hang up");
    }) as unknown as typeof fetch);
    expect(await silent.post("x")).toMatchObject({ outcome: "UNKNOWN" });
  });
});

describe("what a post says", () => {
  const figures = { mint: MAIN, label: "$igloo", decimals: 6, blocks: 17, burned: 40_460_000_000_000n, frozenBps: 405n };

  it("uses only the figures it was given, one cashtag, and fits in a post", () => {
    const digest = postText.digest(figures, { blocks: 6, lamports: 2_140_000_000n, bought: 12_400_000_000_000n, burned: 9_810_000_000_000n, hours: 4 }, `https://igloo.fun/coin/${MAIN}`);
    expect(digest).toBe(
      ["$igloo built 6 ice blocks in the last 4 hours.", "", "2.14 SOL of creator fees bought 12.40M.", "9.81M burned for good.", "", "17 blocks so far, 4.05% of supply frozen.", `https://igloo.fun/coin/${MAIN}`].join("\n"),
    );
    const all = [
      digest,
      postText.digest(figures, { blocks: 1, lamports: 499_900_000n, bought: 2_932_109_532_074n, burned: 0n, hours: 1 }, `https://igloo.fun/coin/${MAIN}`),
      postText.blocks(figures, 1, `https://igloo.fun/coin/${MAIN}`),
      postText.blocks(figures, 25, `https://igloo.fun/coin/${MAIN}`),
      postText.frozen(figures, 500, `https://igloo.fun/coin/${MAIN}`),
      postText.village(25, "https://igloo.fun/explore"),
    ];
    for (const text of all) {
      expect(xLength(text)).toBeLessThanOrEqual(280);
      expect((text.match(/\$[A-Za-z]/g) ?? []).length).toBeLessThanOrEqual(1);
      // Nothing about price, profit or what will happen.
      expect(text).not.toMatch(/price (will|is going)|profit|guarantee|moon|pump it|buy now|\bup only\b/i);
    }
    expect(all[1]).toContain("built 1 ice block in the last 1 hour.");
    expect(all[1]).toContain("Nothing burned this time");
    expect(all[4]).toContain("5% of the $igloo supply is now frozen.");
  });

  it("lets nothing a creator typed into a post unfiltered", () => {
    expect(coinLabel("igloo", "Igloo")).toBe("$igloo");
    expect(coinLabel("FR@ST 🧊 http://x.y", null)).toBe("$FRSThttpxy");
    expect(coinLabel("", "Visit scam.example now!!")).toBe("Visit scamexample now");
    expect(coinLabel(null, "🧊🧊")).toBe("An igloo");
    expect(coinLabel("A".repeat(40), null)).toBe(`$${"A".repeat(12)}`);
  });
});

describe("planning and sending", () => {
  it("posts nothing about what happened before it was switched on", async () => {
    const main = await coin(MAIN, "igloo");
    for (let i = 0; i < 12; i++) await block(main, 500_000_000n, 3_000_000_000_000n, 3_000_000_000_000n);
    // 12 blocks, 3.6% of supply burned: the 1 and 10 block milestones and the 1% and 2% ones are history.
    expect(await planXPosts(ctx, OPTIONS)).toEqual({ queued: 0, firstRun: true });
    const rows = await outbox();
    expect(rows.map((r) => r.jobId).sort()).toEqual([`blocks:${MAIN}:1`, `blocks:${MAIN}:10`, `frozen:${MAIN}:100`, `frozen:${MAIN}:200`]);
    expect(rows.every((r) => r.status === "COMPLETED" && r.name === "seed")).toBe(true);

    hours(5);
    expect(await planXPosts(ctx, OPTIONS)).toEqual({ queued: 0, firstRun: false });
    const client = recordingClient();
    expect(await sendNextXPost(ctx, client, OPTIONS)).toEqual({ sent: 0, reason: "NOTHING_PENDING" });
    expect(client.posted).toEqual([]);
  });

  it("gathers a coin's new blocks into one post per period, with figures that add up to the ledger", async () => {
    const main = await coin(MAIN, "igloo");
    await block(main, 500_000_000n, 3_000_000_000_000n, 3_000_000_000_000n);
    await planXPosts(ctx, OPTIONS);

    hours(1);
    await block(main, 400_000_000n, 2_000_000_000_000n, 0n); // fractures: nothing burned
    await block(main, 600_000_000n, 2_500_000_000_000n, 4_500_000_000_000n); // seals: burns this block and the one held
    // Too early: the period is four hours.
    expect((await planXPosts(ctx, OPTIONS)).queued).toBe(0);

    hours(3);
    expect((await planXPosts(ctx, OPTIONS)).queued).toBe(1);
    // Planning again changes nothing: the post exists once.
    expect((await planXPosts(ctx, OPTIONS)).queued).toBe(0);
    expect(await pendingTexts()).toEqual([
      ["$igloo built 2 ice blocks in the last 4 hours.", "", "1.00 SOL of creator fees bought 4.50M.", "4.50M burned for good.", "", "3 blocks so far, 0.75% of supply frozen.", `https://igloo.fun/coin/${MAIN}`].join("\n"),
    ]);

    const client = recordingClient();
    expect(await sendNextXPost(ctx, client, OPTIONS)).toMatchObject({ sent: 1, key: `digest:${MAIN}:3`, id: "id-1" });
    expect(await sendNextXPost(ctx, client, OPTIONS)).toEqual({ sent: 0, reason: "NOTHING_PENDING" });
    expect(client.posted).toHaveLength(1);
    const sent = (await outbox()).find((r) => r.jobId === `digest:${MAIN}:3`)!;
    expect(sent).toMatchObject({ status: "COMPLETED", attempts: 1 });
    expect(sent.payload).toMatchObject({ postId: "id-1", fromBlock: 1, toBlock: 3 });

    // The next period only covers what came after.
    hours(4);
    await block(main, 300_000_000n, 1_000_000_000_000n, 1_000_000_000_000n);
    expect((await planXPosts(ctx, OPTIONS)).queued).toBe(1);
    expect((await pendingTexts())[0]).toContain("$igloo built 1 ice block in the last 4 hours.");
    expect((await pendingTexts())[0]).toContain("0.30 SOL of creator fees bought 1.00M.");
  });

  it("posts a milestone once, the highest one reached, and stays quiet about other people's coins unless told otherwise", async () => {
    const main = await coin(MAIN, "igloo", 100_000_000_000_000n);
    const other = await coin(OTHER, "Olaf", 100_000_000_000_000n);
    await planXPosts(ctx, OPTIONS);

    // Both coins lay their first block; the main token also crosses 1% and 2% of supply at once.
    await block(main, 500_000_000n, 2_500_000_000_000n, 2_500_000_000_000n);
    await block(other, 500_000_000n, 2_500_000_000_000n, 2_500_000_000_000n);
    expect((await planXPosts(ctx, OPTIONS)).queued).toBe(2);
    const texts = await pendingTexts();
    expect(texts.some((t) => t.startsWith("$igloo laid its first ice block."))).toBe(true);
    expect(texts.some((t) => t.startsWith("2% of the $igloo supply is now frozen."))).toBe(true);
    expect(texts.join("\n")).not.toContain("Olaf");
    // The 1% milestone was passed in the same step: closed without a post of its own.
    expect((await outbox()).find((r) => r.jobId === `frozen:${MAIN}:100`)).toMatchObject({ status: "COMPLETED", name: "seed" });
    expect((await planXPosts(ctx, OPTIONS)).queued).toBe(0);

    // With every coin in scope, the other coin's milestones are posted too.
    expect((await planXPosts(ctx, { ...OPTIONS, scope: "all" })).queued).toBe(2);
    expect((await pendingTexts()).filter((t) => t.includes("$Olaf"))).toHaveLength(2);
  });

  it("respects the daily limit, drops stale posts, retries only what may be retried, and gives up after three tries", async () => {
    const main = await coin(MAIN, "igloo", 100_000_000_000_000n);
    await planXPosts(ctx, OPTIONS);
    await block(main, 500_000_000n, 2_500_000_000_000n, 2_500_000_000_000n);
    await planXPosts(ctx, OPTIONS); // two posts waiting: first block, 2% frozen

    // A refusal that will not change (duplicate, forbidden, bad keys) is not retried.
    const refused = recordingClient([{ outcome: "REFUSED", status: 403, detail: "duplicate content", retry: false }]);
    expect(await sendNextXPost(ctx, refused, { maxPerDay: 1 })).toMatchObject({ sent: 0, reason: "REFUSED" });
    expect((await outbox()).filter((r) => r.status === "DEAD")).toHaveLength(1);

    // No answer: tried again, at most three times in all.
    const silent = recordingClient([{ outcome: "UNKNOWN", detail: "timeout" }, { outcome: "REFUSED", status: 503, detail: "", retry: true }, { outcome: "UNKNOWN", detail: "timeout" }]);
    for (let i = 0; i < 3; i++) expect(await sendNextXPost(ctx, silent, { maxPerDay: 1 })).toMatchObject({ sent: 0 });
    expect(silent.posted).toHaveLength(3);
    expect((await outbox()).filter((r) => r.status === "DEAD")).toHaveLength(2);
    expect(await sendNextXPost(ctx, silent, { maxPerDay: 1 })).toEqual({ sent: 0, reason: "NOTHING_PENDING" });

    // The daily limit counts what was actually posted in the last 24 hours.
    for (let i = 0; i < 9; i++) await block(main, 500_000_000n, 100_000_000_000n, 100_000_000_000n); // 10 blocks: a milestone
    hours(5);
    await planXPosts(ctx, OPTIONS); // blocks:10 and a digest
    const client = recordingClient();
    expect(await sendNextXPost(ctx, client, { maxPerDay: 1 })).toMatchObject({ sent: 1 });
    expect(await sendNextXPost(ctx, client, { maxPerDay: 1 })).toEqual({ sent: 0, reason: "DAILY_LIMIT" });
    // Thirteen hours later the post that was still waiting is old news: dropped, not sent.
    hours(13);
    expect(await sendNextXPost(ctx, client, { maxPerDay: 5 })).toEqual({ sent: 0, reason: "NOTHING_PENDING" });
    expect(client.posted).toHaveLength(1);
    expect((await outbox()).filter((r) => r.error === "not sent within 12 hours")).toHaveLength(1);
  });
});
