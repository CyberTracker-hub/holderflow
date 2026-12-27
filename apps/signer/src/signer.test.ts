import { MEMO_PROGRAM_ID, LiteSvmChainReader, MemorySpendLog, createTestMint } from "@holderflow/blockchain/testing";
import { attachVaultSignature, buildDistributionTransaction, buildSolRefundTransaction } from "@holderflow/blockchain";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSignerApp } from "./app";
import { EncryptedFileKeyStore, FileSpendLog, LocalAesEncryptor } from "./keystore";
import { readSecret } from "./secrets";

const masterKey = Buffer.alloc(32, 7).toString("base64");
const TOKEN = "t".repeat(40);
const auth = { authorization: `Bearer ${TOKEN}` };

function setup(options: { refundsDisabled?: boolean; transfersDisabled?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hf-signer-"));
  const reader = new LiteSvmChainReader();
  const keys = new EncryptedFileKeyStore(join(dir, "keys"), new LocalAesEncryptor(masterKey));
  const app = buildSignerApp({
    reader,
    keys,
    spendLog: new MemorySpendLog(),
    limits: { maxLamportsPerTransaction: 1_000_000_000n, maxLamportsPerDay: 2_000_000_000n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, allowedVenuePrograms: new Set([MEMO_PROGRAM_ID.toBase58()]) },
    authToken: TOKEN,
    refundsDisabled: options.refundsDisabled,
    transfersDisabled: options.transfersDisabled,
    haltFile: join(dir, "HALT"),
    auditFile: join(dir, "audit.jsonl"),
  });
  return { dir, reader, keys, app };
}

const CREATOR = Keypair.generate().publicKey.toBase58();

describe("key store", () => {
  it("never writes a secret key in plaintext and round-trips through encryption", async () => {
    const { dir, keys } = setup();
    const { keyId, address } = await keys.create("campaign", CREATOR);
    const stored = (await keys.load(keyId))!;
    const secret = stored.secretKey;
    expect(Keypair.fromSecretKey(secret).publicKey.toBase58()).toBe(address);
    expect(stored.refundAddress).toBe(CREATOR);
    const file = readFileSync(join(dir, "keys", `${keyId}.json`), "utf8");
    expect(file).not.toContain(Buffer.from(secret).toString("base64"));
    expect(file).not.toContain(Buffer.from(secret.slice(0, 32)).toString("hex"));
  });

  it("refuses a tampered key file and a wrong master key", async () => {
    const { dir, keys } = setup();
    const { keyId } = await keys.create("campaign", CREATOR);
    const path = join(dir, "keys", `${keyId}.json`);
    const record = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...record, address: Keypair.generate().publicKey.toBase58() }));
    await expect(keys.load(keyId)).rejects.toThrow();
    // Someone with write access to the signer's disk still cannot redirect a vault's refund.
    writeFileSync(path, JSON.stringify({ ...record, refundAddress: Keypair.generate().publicKey.toBase58() }));
    await expect(keys.load(keyId)).rejects.toThrow();
    writeFileSync(path, JSON.stringify(record));
    const other = new EncryptedFileKeyStore(join(dir, "keys"), new LocalAesEncryptor(Buffer.alloc(32, 9).toString("base64")));
    await expect(other.load(keyId)).rejects.toThrow();
    expect(await keys.load("does-not-exist")).toBeNull();
    await expect(keys.load("../../etc/passwd")).rejects.toThrow(/invalid key id/);
  });

  it("proves at start-up that every key on disk opens with the configured master key", async () => {
    const { dir, keys } = setup();
    await keys.create("a", CREATOR);
    const { keyId } = await keys.create("b", CREATOR);
    expect(await keys.verifyAll()).toEqual({ total: 2, failed: [] });
    // A restored backup with the wrong master key must be caught before anything depends on it.
    const wrong = new EncryptedFileKeyStore(join(dir, "keys"), new LocalAesEncryptor(Buffer.alloc(32, 9).toString("base64")));
    expect((await wrong.verifyAll()).failed).toHaveLength(2);
    writeFileSync(join(dir, "keys", `${keyId}.json`), "{ not json");
    expect(await keys.verifyAll()).toEqual({ total: 2, failed: [keyId] });
  });

  it("reads secrets from a private file in preference to the environment", () => {
    const dir = mkdtempSync(join(tmpdir(), "hf-secret-"));
    const file = join(dir, "master.key");
    writeFileSync(file, "from-file\n", { mode: 0o600 });
    expect(readSecret("K", { K: "from-env", K_FILE: file })).toBe("from-file");
    expect(readSecret("K", { K: " from-env " })).toBe("from-env");
    expect(readSecret("K", {})).toBeUndefined();
    chmodSync(file, 0o644);
    expect(() => readSecret("K", { K_FILE: file })).toThrow(/readable by everyone/);
    chmodSync(file, 0o600);
    writeFileSync(file, "\n");
    expect(() => readSecret("K", { K_FILE: file })).toThrow(/empty/);
  });

  it("persists the spend log across restarts", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "hf-spend-")), "spend.jsonl");
    await new FileSpendLog(file).record("k", 500n, 1_000, "sig");
    expect(await new FileSpendLog(file).total("k", 0)).toBe(500n);
  });
});

describe("signing service API", () => {
  it("requires the bearer token on everything but /health", async () => {
    const { app } = setup();
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/v1/vaults", payload: { label: "x", refundAddress: CREATOR } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/v1/sign", headers: { authorization: "Bearer wrong" }, payload: {} })).statusCode).toBe(401);
  });

  it("creates a vault, signs a conforming distribution and rejects a tampered one with 422", async () => {
    const { app, reader, dir } = setup();
    // A vault cannot be created without the address its funds will be returnable to.
    expect((await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "campaign" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "campaign", refundAddress: "not-an-address" } })).statusCode).toBe(400);
    const created = await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "campaign", refundAddress: CREATOR } });
    const { keyId, address } = created.json() as { keyId: string; address: string };
    const vault = new PublicKey(address);
    reader.svm.airdrop(vault, 5_000_000_000n);
    const { mint } = await createTestMint(reader, { supplyTo: vault, supply: 1_000_000n });
    const recipients = [Keypair.generate().publicKey.toBase58(), Keypair.generate().publicKey.toBase58()];
    const params = { vault, mint, tokenProgram: TOKEN_PROGRAM_ID, decimals: 6, amountPerRecipient: 100n, computeUnitPriceMicroLamports: 1_000n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000 };
    const { blockhash } = await reader.getLatestBlockhash();
    const intent = { kind: "DISTRIBUTION", campaignId: "c", roundId: "r", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amountPerRecipient: "100", recipients };
    const tx = (wallets: string[]) => Buffer.from(buildDistributionTransaction(params, wallets, blockhash, 200_000).serialize()).toString("base64");

    const ok = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction: tx(recipients), intent } });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { signature: string }).signature.length).toBeGreaterThan(80);

    const bad = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction: tx([recipients[0]!, Keypair.generate().publicKey.toBase58()]), intent } });
    expect(bad.statusCode).toBe(422);

    const log = readFileSync(join(dir, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(log.map((l) => l.outcome)).toEqual(["SIGNED", "REJECTED"]);
    // No endpoint returns key material.
    expect(JSON.stringify(created.json())).not.toMatch(/secret|ciphertext/i);
    expect(readdirSync(join(dir, "keys"))).toHaveLength(1);
  });

  it("says what it understands, and signs a payout with one amount per recipient only when the amounts match", async () => {
    const { app, reader } = setup();
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toMatchObject({ status: "ok", features: ["planned-amounts", "collect-fees", "burn", "pair-tokens", "liquidity"] });

    const created = await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "campaign", refundAddress: CREATOR } });
    const { keyId, address } = created.json() as { keyId: string; address: string };
    const vault = new PublicKey(address);
    reader.svm.airdrop(vault, 5_000_000_000n);
    const { mint } = await createTestMint(reader, { supplyTo: vault, supply: 1_000_000n });
    const recipients = [Keypair.generate().publicKey.toBase58(), Keypair.generate().publicKey.toBase58()];
    const params = { vault, mint, tokenProgram: TOKEN_PROGRAM_ID, decimals: 6, amountPerRecipient: 0n, amounts: new Map([[recipients[0]!, 700n], [recipients[1]!, 300n]]), computeUnitPriceMicroLamports: 1_000n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000 };
    const { blockhash } = await reader.getLatestBlockhash();
    const transaction = Buffer.from(buildDistributionTransaction(params, recipients, blockhash, 200_000).serialize()).toString("base64");
    const intent = (amounts: unknown) => ({ kind: "DISTRIBUTION", campaignId: "c", roundId: "r", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amountPerRecipient: "0", recipients, amounts });
    const sign = (amounts: unknown) => app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction, intent: intent(amounts) } });

    expect((await sign(["300", "700"])).statusCode).toBe(422); // swapped
    expect((await sign(["700"])).statusCode).toBe(422); // one amount missing
    expect((await sign(["700", "-300"])).statusCode).toBe(400); // not a number the service accepts
    expect((await sign(undefined)).statusCode).toBe(422); // no plan: falls back to the uniform amount, which does not match
    expect((await sign(["700", "300"])).statusCode).toBe(200);
  });

  it("signs a burn of exactly the declared amount of the vault's own tokens, and nothing dressed up as one", async () => {
    const { app, reader } = setup();
    const created = await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "campaign", refundAddress: CREATOR } });
    const { keyId, address } = created.json() as { keyId: string; address: string };
    const vault = new PublicKey(address);
    reader.svm.airdrop(vault, 5_000_000_000n);
    const { mint } = await createTestMint(reader, { supplyTo: vault, supply: 1_000_000n });
    const { blockhash } = await reader.getLatestBlockhash();
    const { TransactionMessage, VersionedTransaction } = await import("@solana/web3.js");
    const spl = await import("@solana/spl-token");
    const ata = spl.getAssociatedTokenAddressSync(mint, vault, true);
    const tx = (instructions: ConstructorParameters<typeof TransactionMessage>[0]["instructions"]) => Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: vault, recentBlockhash: blockhash, instructions }).compileToV0Message()).serialize()).toString("base64");
    const intent = (amount: unknown) => ({ kind: "BURN", campaignId: "c", roundId: "r", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amount });
    const sign = (transaction: string, amount: unknown = "400000") => app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction, intent: intent(amount) } });
    const burn = tx([spl.createBurnCheckedInstruction(ata, mint, vault, 400_000n, 6)]);

    // A transfer of the tokens to someone else, declared as a burn.
    const thief = spl.getAssociatedTokenAddressSync(mint, Keypair.generate().publicKey);
    const moved = await sign(tx([spl.createTransferCheckedInstruction(ata, mint, thief, vault, 400_000n, 6)]));
    expect(moved.statusCode).toBe(422);
    expect(moved.json()).toMatchObject({ error: expect.stringContaining("TOKEN_INSTRUCTION") });
    // A burn of a different amount than declared, and malformed amounts.
    expect((await sign(burn, "399999")).json()).toMatchObject({ error: expect.stringContaining("BURN_AMOUNT") });
    expect((await sign(burn, "-1")).statusCode).toBe(400);
    expect((await sign(burn, "0")).statusCode).toBe(400);
    // More than the vault holds fails in simulation: nothing is signed.
    const tooMuch = await sign(tx([spl.createBurnCheckedInstruction(ata, mint, vault, 2_000_000n, 6)]), "2000000");
    expect(tooMuch.statusCode).toBe(422);
    expect(tooMuch.json()).toMatchObject({ error: expect.stringContaining("simulation failed") });

    const signed = await sign(burn);
    expect(signed.statusCode).toBe(200);
    const final = VersionedTransaction.deserialize(Buffer.from(burn, "base64"));
    attachVaultSignature(final, vault, (signed.json() as { signature: string }).signature);
    await reader.send(final.serialize());
    expect((await reader.getAccount(ata))!.data.readBigUInt64LE(64)).toBe(600_000n);
    expect((await reader.getAccount(mint))!.data.readBigUInt64LE(36)).toBe(600_000n); // the supply itself fell
  });

  it("signs a fee collection only when it is nothing but Pump's own collection for the coin", async () => {
    const { app, reader } = setup();
    const created = await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "campaign", refundAddress: CREATOR } });
    const { keyId, address } = created.json() as { keyId: string; address: string };
    const vault = new PublicKey(address);
    reader.svm.airdrop(vault, 5_000_000_000n);
    const { mint } = await createTestMint(reader, { supplyTo: vault, supply: 1_000_000n });
    const { blockhash } = await reader.getLatestBlockhash();
    const { TransactionMessage, VersionedTransaction, SystemProgram, TransactionInstruction } = await import("@solana/web3.js");
    const tx = (instructions: InstanceType<typeof TransactionInstruction>[]) => Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: vault, recentBlockhash: blockhash, instructions }).compileToV0Message()).serialize()).toString("base64");
    const intent = { kind: "COLLECT_FEES", campaignId: "c", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58() };
    const sign = (transaction: string) => app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction, intent } });

    // A plain transfer out of the vault, dressed up as a fee collection.
    const drain = await sign(tx([SystemProgram.transfer({ fromPubkey: vault, toPubkey: Keypair.generate().publicKey, lamports: 1_000_000 })]));
    expect(drain.statusCode).toBe(422);
    expect(drain.json()).toMatchObject({ error: expect.stringContaining("PROGRAM_NOT_ALLOWED") });
    // A Pump purchase with the vault's SOL is not a collection either.
    const pump = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
    const buy = new TransactionInstruction({ programId: pump, data: Buffer.from([102, 6, 61, 18, 1, 218, 235, 234, 0]), keys: [{ pubkey: vault, isSigner: true, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false }] });
    expect((await sign(tx([buy]))).json()).toMatchObject({ error: expect.stringContaining("PUMP_INSTRUCTION") });
    // The real instruction for another coin.
    const other = new TransactionInstruction({ programId: pump, data: Buffer.from([165, 114, 103, 0, 121, 206, 247, 81]), keys: [{ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: false }] });
    expect((await sign(tx([other]))).json()).toMatchObject({ error: expect.stringContaining("OTHER_COIN") });
    // The right instruction for this coin passes the policy; the local VM has no Pump program, so it stops at simulation, unsigned.
    const right = new TransactionInstruction({ programId: pump, data: Buffer.from([165, 114, 103, 0, 121, 206, 247, 81]), keys: [{ pubkey: mint, isSigner: false, isWritable: false }] });
    const stopped = await sign(tx([right]));
    expect(stopped.statusCode).toBe(422);
    expect(stopped.json()).toMatchObject({ error: expect.stringContaining("simulation failed") });
  });

  it("hands the token to the first caller exactly once, only while a fresh pairing file exists", async () => {
    const pair = (app: ReturnType<typeof buildSignerApp>) => app.inject({ method: "POST", url: "/v1/pair" });
    const build = (dir: string, extra: { pairingFile?: string; pairingTtlMs?: number }) =>
      buildSignerApp({ reader: new LiteSvmChainReader(), keys: new EncryptedFileKeyStore(join(dir, "keys"), new LocalAesEncryptor(masterKey)), spendLog: new FileSpendLog(join(dir, "spend.jsonl")), limits: { maxLamportsPerTransaction: 1_000_000_000n, maxLamportsPerDay: null, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, allowedVenuePrograms: new Set() }, authToken: TOKEN, haltFile: join(dir, "HALT"), auditFile: join(dir, "audit.jsonl"), ...extra });

    // Not configured (mainnet): the endpoint gives nothing away.
    const d1 = mkdtempSync(join(tmpdir(), "hf-pair-"));
    expect((await pair(build(d1, {}))).statusCode).toBe(410);

    // Configured but no pairing file: closed.
    const d2 = mkdtempSync(join(tmpdir(), "hf-pair-"));
    const file = join(d2, "PAIRING");
    const app = build(d2, { pairingFile: file });
    expect((await pair(app)).statusCode).toBe(410);

    // File present: several callers at once, exactly one gets the token.
    writeFileSync(file, "");
    const answers = await Promise.all([pair(app), pair(app), pair(app), pair(app)]);
    expect(answers.filter((a) => a.statusCode === 200)).toHaveLength(1);
    expect(answers.filter((a) => a.statusCode === 410)).toHaveLength(3);
    expect(answers.find((a) => a.statusCode === 200)!.json()).toEqual({ token: TOKEN });
    expect((await pair(app)).statusCode).toBe(410);
    expect(readdirSync(d2)).toContain("PAIRING.used");
    // Pairing unlocks nothing else: every other route still needs the token.
    expect((await app.inject({ method: "POST", url: "/v1/vaults", payload: { label: "x", refundAddress: CREATOR } })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/v1/pair" })).statusCode).toBe(401);
    const audit = readFileSync(join(d2, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { kind: string; outcome: string });
    expect(audit.filter((e) => e.kind === "PAIRING" && e.outcome === "GRANTED")).toHaveLength(1);

    // A pairing file left lying around is refused once it is too old — and is consumed by the attempt.
    const d3 = mkdtempSync(join(tmpdir(), "hf-pair-"));
    const stale = join(d3, "PAIRING");
    writeFileSync(stale, "");
    const old = build(d3, { pairingFile: stale, pairingTtlMs: -1 });
    expect((await pair(old)).statusCode).toBe(410);
    expect((await pair(build(d3, { pairingFile: stale }))).statusCode).toBe(410);
  });

  it("signs a refund only to the creator bound at vault creation, over HTTP", async () => {
    const { app, reader } = setup();
    const created = await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "campaign", refundAddress: CREATOR } });
    const { keyId, address } = created.json() as { keyId: string; address: string };
    const vault = new PublicKey(address);
    reader.svm.airdrop(vault, 3_000_000_000n);
    const { mint } = await createTestMint(reader);
    const { blockhash } = await reader.getLatestBlockhash();
    const base = { vault, mint, tokenProgram: TOKEN_PROGRAM_ID, decimals: 6, computeUnitPriceMicroLamports: 1_000n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000 };
    const intent = { kind: "REFUND", campaignId: "c", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6 };
    const tx = (creator: PublicKey) => Buffer.from(buildSolRefundTransaction({ ...base, creator }, 2_000_000_000n, blockhash).serialize()).toString("base64");

    // 2 SOL is above this signer's 1 SOL per-transaction limit: refunds are exempt from it.
    expect((await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction: tx(new PublicKey(CREATOR)), intent } })).statusCode).toBe(200);
    const stolen = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction: tx(Keypair.generate().publicKey), intent } });
    expect(stolen.statusCode).toBe(422);
    expect((stolen.json() as { error: string }).error).toContain("REFUND_DESTINATION");
    // A request cannot smuggle in a destination of its own.
    expect((await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction: tx(new PublicKey(CREATOR)), intent: { ...intent, creator: Keypair.generate().publicKey.toBase58() } } })).statusCode).toBe(200);
  });

  it("with refunds disabled, refuses to pay a vault's funds even to its own creator, and says so", async () => {
    const { app, reader, dir } = setup({ refundsDisabled: true });
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toMatchObject({ features: expect.arrayContaining(["no-refunds"]) });
    const created = await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "campaign", refundAddress: CREATOR } });
    const { keyId, address } = created.json() as { keyId: string; address: string };
    const vault = new PublicKey(address);
    reader.svm.airdrop(vault, 3_000_000_000n);
    const { mint } = await createTestMint(reader);
    const { blockhash } = await reader.getLatestBlockhash();
    const base = { vault, mint, tokenProgram: TOKEN_PROGRAM_ID, decimals: 6, computeUnitPriceMicroLamports: 1_000n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000 };
    const transaction = Buffer.from(buildSolRefundTransaction({ ...base, creator: new PublicKey(CREATOR) }, 2_000_000_000n, blockhash).serialize()).toString("base64");
    const intent = { kind: "REFUND", campaignId: "c", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6 };

    const refused = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction, intent } });
    expect(refused.statusCode).toBe(422);
    expect((refused.json() as { error: string }).error).toContain("refunds are disabled");
    // The same transfer cannot be passed off as another kind of request either.
    const asCollection = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction, intent: { kind: "COLLECT_FEES", campaignId: "c", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58() } } });
    expect(asCollection.statusCode).toBe(422);
    const asDistribution = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction, intent: { kind: "DISTRIBUTION", campaignId: "c", roundId: "r", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amountPerRecipient: "1", recipients: [CREATOR] } } });
    expect(asDistribution.statusCode).toBe(422);
    expect(await reader.getBalance(vault)).toBe(3_000_000_000n);
    const log = readFileSync(join(dir, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { outcome: string });
    expect(log.every((entry) => entry.outcome === "REJECTED")).toBe(true);
    // A signer that allows refunds does not claim otherwise.
    expect(((await setup().app.inject({ method: "GET", url: "/health" })).json() as { features: string[] }).features).not.toContain("no-refunds");
  });

  it("in burn-only mode, refuses to send a vault's tokens to anyone but still burns them, and says so", async () => {
    const { app, reader } = setup({ refundsDisabled: true, transfersDisabled: true });
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toMatchObject({ features: expect.arrayContaining(["burn", "no-refunds", "no-transfers"]) });
    const created = await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "campaign", refundAddress: CREATOR } });
    const { keyId, address } = created.json() as { keyId: string; address: string };
    const vault = new PublicKey(address);
    reader.svm.airdrop(vault, 5_000_000_000n);
    const { mint } = await createTestMint(reader, { supplyTo: vault, supply: 1_000_000n });
    const recipients = [Keypair.generate().publicKey.toBase58()];
    const { blockhash } = await reader.getLatestBlockhash();
    // A payout that an ordinary signer would sign without complaint.
    const params = { vault, mint, tokenProgram: TOKEN_PROGRAM_ID, decimals: 6, amountPerRecipient: 1_000n, computeUnitPriceMicroLamports: 1_000n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000 };
    const payout = Buffer.from(buildDistributionTransaction(params as Parameters<typeof buildDistributionTransaction>[0], recipients, blockhash, 200_000).serialize()).toString("base64");
    const refused = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction: payout, intent: { kind: "DISTRIBUTION", campaignId: "c", roundId: "r", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amountPerRecipient: "1000", recipients } } });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ error: expect.stringContaining("transfers are disabled") });

    const { TransactionMessage, VersionedTransaction } = await import("@solana/web3.js");
    const spl = await import("@solana/spl-token");
    const ata = spl.getAssociatedTokenAddressSync(mint, vault, true);
    const burn = Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: vault, recentBlockhash: blockhash, instructions: [spl.createBurnCheckedInstruction(ata, mint, vault, 1_000n, 6)] }).compileToV0Message()).serialize()).toString("base64");
    const burned = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction: burn, intent: { kind: "BURN", campaignId: "c", roundId: "r", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amount: "1000" } } });
    expect(burned.statusCode).toBe(200);
    // The same transfer dressed as a burn is still refused by the burn policy.
    const disguised = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId, transaction: payout, intent: { kind: "BURN", campaignId: "c", roundId: "r", mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amount: "1000" } } });
    expect(disguised.statusCode).toBe(422);
  });

  it("halts on request and stays halted", async () => {
    const { app } = setup();
    expect((await app.inject({ method: "POST", url: "/v1/halt", headers: auth })).json()).toEqual({ status: "halted" });
    expect((await app.inject({ method: "GET", url: "/health" })).json()).toMatchObject({ status: "halted" });
    expect((await app.inject({ method: "POST", url: "/v1/vaults", headers: auth, payload: { label: "x", refundAddress: CREATOR } })).statusCode).toBe(503);
  });

  it("rejects malformed requests before touching any key", async () => {
    const { app } = setup();
    const response = await app.inject({ method: "POST", url: "/v1/sign", headers: auth, payload: { keyId: "../x", transaction: "AAAA", intent: { kind: "TRANSFER_EVERYTHING" } } });
    expect(response.statusCode).toBe(400);
  });
});
