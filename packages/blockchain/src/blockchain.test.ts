import {
  ExtensionType,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createInitializeMintInstruction,
  createInitializeTransferFeeConfigInstruction,
  getAssociatedTokenAddressSync,
  getMintLen,
} from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { beforeEach, describe, expect, it } from "vitest";
import {
  JupiterAdapter,
  PROGRAM_IDS,
  SigningCore,
  SigningRejectedError,
  buildDistributionTransaction,
  buildSolRefundTransaction,
  buildTokenRefundTransaction,
  classifyVaultDeposit,
  classifyWalletAccounts,
  evaluateCreatorEvidence,
  evaluateFeeRouting,
  inspectMint,
  packBatches,
  readTokenBalances,
  runSwap,
  BUDGET_FIT_MAX_LAMPORTS,
  sendDistributionBatch,
  sendRefundTransaction,
  solRefundFeeLamports,
  type DistributionParams,
  type JupiterBuildResponse,
  type PumpState,
  type RefundParams,
  type SigningAuditEntry,
  type SigningLimits,
  type SwapRequest,
  type TxFacts,
} from "./index";
import { LiteSvmChainReader, MEMO_PROGRAM_ID, MemoryKeyStore, MemorySpendLog, PUMP_STATE_NOT_PUMP, WrapFixtureAdapter, createTestMint, sendTestTransaction } from "./testing";

const SOL = 1_000_000_000n;
const noSleep = async () => {};

interface Harness {
  reader: LiteSvmChainReader;
  keys: MemoryKeyStore;
  spendLog: MemorySpendLog;
  audit: SigningAuditEntry[];
  signer: SigningCore;
  halted: { value: boolean };
  vault: PublicKey;
  keyId: string;
  /** The creator wallet the vault key was bound to when it was created. */
  creator: PublicKey;
}

async function harness(limits: Partial<SigningLimits> = {}): Promise<Harness> {
  const reader = new LiteSvmChainReader();
  const keys = new MemoryKeyStore();
  const spendLog = new MemorySpendLog();
  const audit: SigningAuditEntry[] = [];
  const halted = { value: false };
  const signer = new SigningCore({
    reader,
    keys,
    spendLog,
    limits: {
      maxLamportsPerTransaction: 2n * SOL,
      maxLamportsPerDay: 5n * SOL,
      maxPriorityFeeMicroLamports: 200_000n,
      maxComputeUnits: 1_400_000,
      allowedVenuePrograms: new Set([MEMO_PROGRAM_ID.toBase58()]),
      ...limits,
    },
    killSwitch: () => halted.value,
    audit: (entry) => void audit.push(entry),
  });
  const creator = Keypair.generate().publicKey;
  const { keyId, address } = await signer.createVault("campaign", creator.toBase58());
  const vault = new PublicKey(address);
  reader.svm.airdrop(vault, 10n * SOL);
  return { reader, keys, spendLog, audit, signer, halted, vault, keyId, creator };
}

describe("mint validation (real SPL programs in a local VM)", () => {
  it("accepts a plain mint without freeze authority and reports its facts", async () => {
    const reader = new LiteSvmChainReader();
    const holder = Keypair.generate().publicKey;
    const { mint } = await createTestMint(reader, { supplyTo: holder, supply: 1_000_000n });
    const report = await inspectMint(reader, mint.toBase58());
    expect(report).toMatchObject({ tokenProgram: "TOKEN", decimals: 6, supply: 1_000_000n, freezeAuthority: null, supported: true });
    expect(report.issues.map((i) => i.code)).toEqual(expect.arrayContaining(["MINT_AUTHORITY_SET", "METADATA_MISSING"]));
  });

  it("refuses a mint with a freeze authority", async () => {
    const reader = new LiteSvmChainReader();
    const { mint } = await createTestMint(reader, { freezeAuthority: true });
    const report = await inspectMint(reader, mint.toBase58());
    expect(report.supported).toBe(false);
    expect(report.issues).toContainEqual(expect.objectContaining({ code: "FREEZE_AUTHORITY_SET", severity: "BLOCKING" }));
  });

  it("refuses a Token-2022 mint with a transfer-fee extension instead of accepting it silently", async () => {
    const reader = new LiteSvmChainReader();
    const payer = Keypair.generate();
    const mint = Keypair.generate();
    reader.svm.airdrop(payer.publicKey, SOL);
    const space = getMintLen([ExtensionType.TransferFeeConfig]);
    await sendTestTransaction(
      reader,
      payer,
      [
        SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: mint.publicKey, lamports: Number(await reader.getMinimumBalanceForRentExemption(space)), space, programId: TOKEN_2022_PROGRAM_ID }),
        createInitializeTransferFeeConfigInstruction(mint.publicKey, payer.publicKey, payer.publicKey, 100, 1_000n, TOKEN_2022_PROGRAM_ID),
        createInitializeMintInstruction(mint.publicKey, 6, payer.publicKey, null, TOKEN_2022_PROGRAM_ID),
      ],
      [mint],
    );
    const report = await inspectMint(reader, mint.publicKey.toBase58());
    expect(report.tokenProgram).toBe("TOKEN_2022");
    expect(report.extensions).toContain("TransferFeeConfig");
    expect(report.supported).toBe(false);
  });

  it("rejects garbage, missing accounts and non-mint accounts", async () => {
    const reader = new LiteSvmChainReader();
    const wallet = Keypair.generate().publicKey;
    reader.svm.airdrop(wallet, SOL);
    expect((await inspectMint(reader, "not-an-address")).issues[0]?.code).toBe("INVALID_ADDRESS");
    expect((await inspectMint(reader, Keypair.generate().publicKey.toBase58())).issues[0]?.code).toBe("ACCOUNT_NOT_FOUND");
    expect((await inspectMint(reader, wallet.toBase58())).issues[0]?.code).toBe("NOT_A_TOKEN_MINT");
  });
});

describe("creator verification and fee routing", () => {
  const wallet = "CreatorWallet";
  const curve: PumpState = { ...PUMP_STATE_NOT_PUMP, venue: "PUMP_BONDING_CURVE", bondingCurve: "Curve", quoteIsSol: true, quoteMint: null, creator: wallet };
  const sharing = { address: "SharingPda", version: 2, admin: wallet, adminRevoked: false, shareholders: [{ address: "Vault", shareBps: 4_000 }, { address: wallet, shareBps: 6_000 }] };

  it("accepts the on-chain Pump creator and rejects everyone else", () => {
    expect(evaluateCreatorEvidence(wallet, curve, null)).toMatchObject({ verified: true, kind: "PUMP_CREATOR" });
    expect(evaluateCreatorEvidence("SomeoneElse", curve, null).verified).toBe(false);
  });

  it("follows fee sharing: the admin is the creator of record", () => {
    const shared: PumpState = { ...curve, creator: "SharingPda", feeSharing: sharing };
    expect(evaluateCreatorEvidence(wallet, shared, null)).toMatchObject({ verified: true, kind: "PUMP_FEE_SHARING_ADMIN" });
    expect(evaluateCreatorEvidence("SomeoneElse", shared, null).verified).toBe(false);
  });

  it("uses the mint authority only for non-Pump mints", () => {
    expect(evaluateCreatorEvidence(wallet, PUMP_STATE_NOT_PUMP, wallet)).toMatchObject({ verified: true, kind: "MINT_AUTHORITY" });
    expect(evaluateCreatorEvidence(wallet, PUMP_STATE_NOT_PUMP, null).verified).toBe(false);
    expect(evaluateCreatorEvidence("SomeoneElse", curve, "SomeoneElse").verified).toBe(false);
  });

  it("reports whether the vault is a fee shareholder and whether the config is locked", () => {
    expect(evaluateFeeRouting(curve, "Vault").status).toBe("NOT_CONFIGURED");
    expect(evaluateFeeRouting({ ...curve, feeSharing: sharing }, "Vault")).toEqual({ status: "ACTIVE", vaultShareBps: 4_000, locked: false });
    expect(evaluateFeeRouting({ ...curve, feeSharing: { ...sharing, adminRevoked: true } }, "Other")).toEqual({ status: "FEE_SHARING_WITHOUT_VAULT", vaultShareBps: 0, locked: true });
  });
});

describe("deposit detection", () => {
  it("classifies a real direct transfer into the vault", async () => {
    const reader = new LiteSvmChainReader();
    const sender = Keypair.generate();
    const vault = Keypair.generate().publicKey;
    reader.svm.airdrop(sender.publicKey, SOL);
    const signature = await sendTestTransaction(reader, sender, [SystemProgram.transfer({ fromPubkey: sender.publicKey, toPubkey: vault, lamports: 250_000_000 })]);
    const tx = (await reader.getTransaction(signature))!;
    expect(classifyVaultDeposit(tx, vault.toBase58(), "AnyMint")).toMatchObject({ isDeposit: true, source: "DIRECT_DEPOSIT", sourceWallet: sender.publicKey.toBase58(), amountLamports: 250_000_000n });
  });

  // The Pump program cannot run in the local VM; these facts are hand-built from the documented instruction layout.
  const synthetic = (overrides: Partial<TxFacts>): TxFacts => ({
    signature: "sig",
    slot: 1,
    blockTime: 1,
    err: null,
    feeLamports: 5_000n,
    accountKeys: ["Cranker", "Vault", "Mint", PROGRAM_IDS.PUMP],
    signers: ["Cranker"],
    preBalances: [10n, 100n, 0n, 0n],
    postBalances: [5n, 600n, 0n, 0n],
    instructions: [{ programId: PROGRAM_IDS.PUMP, accounts: ["Cranker", "Mint", "Curve", "Sharing", "CreatorVault", "Vault"], data: Uint8Array.from([255, 203, 19, 79, 244, 68, 8, 159, 0]) }],
    preTokenBalances: [],
    postTokenBalances: [],
    ...overrides,
  });

  it("marks a Pump creator-fee distribution for the campaign mint as a verified creator fee", () => {
    expect(classifyVaultDeposit(synthetic({}), "Vault", "Mint")).toMatchObject({ source: "VERIFIED_CREATOR_FEE", amountLamports: 500n });
  });

  it("does not credit a distribution for a different mint, or a look-alike program, as a creator fee", () => {
    expect(classifyVaultDeposit(synthetic({}), "Vault", "OtherMint").source).toBe("UNCLASSIFIED");
    const fake = synthetic({});
    fake.instructions[0]!.programId = "FakeProgram";
    expect(classifyVaultDeposit(fake, "Vault", "Mint").source).toBe("UNCLASSIFIED");
  });

  it("ignores failed transactions", () => {
    expect(classifyVaultDeposit(synthetic({ err: "InstructionError" }), "Vault", "Mint").isDeposit).toBe(false);
  });
});

describe("token distribution through the isolated signer", () => {
  let h: Harness;
  let params: DistributionParams;
  let recipients: string[];

  beforeEach(async () => {
    h = await harness();
    const { mint, decimals } = await createTestMint(h.reader, { supplyTo: h.vault, supply: 1_000_000_000n });
    params = { vault: h.vault, mint, tokenProgram: TOKEN_PROGRAM_ID, decimals, amountPerRecipient: 1_000n, computeUnitPriceMicroLamports: 1_000n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000 };
    recipients = Array.from({ length: 25 }, () => Keypair.generate().publicKey.toBase58());
  });

  const send = (batch: string[], onSigned = async () => {}) =>
    sendDistributionBatch({ runtime: { reader: h.reader, signer: h.signer, sleep: noSleep }, params, recipients: batch, keyId: h.keyId, campaignId: "c1", roundId: "r1", onSigned });

  it("packs recipients into batches that fit Solana's transaction size limit", () => {
    const batches = packBatches(params, recipients);
    expect(batches.flat()).toEqual(recipients);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(buildDistributionTransaction(params, batch, "11111111111111111111111111111111", 1_400_000).serialize().length).toBeLessThanOrEqual(1232);
    }
  });

  it("creates token accounts idempotently and delivers the exact amount to every recipient", async () => {
    for (const batch of packBatches(params, recipients)) {
      expect((await send(batch)).status).toBe("CONFIRMED");
    }
    const balances = await readTokenBalances(h.reader, params.mint, params.tokenProgram, recipients);
    expect([...balances.values()].every((b) => b === 1_000n)).toBe(true);
    expect((await readTokenBalances(h.reader, params.mint, params.tokenProgram, [h.vault.toBase58()])).get(h.vault.toBase58())).toBe(1_000_000_000n - 25_000n);
    expect(h.audit.every((a) => a.outcome === "SIGNED")).toBe(true);
  });

  it("persists the signature before broadcasting", async () => {
    const order: string[] = [];
    const batch = recipients.slice(0, 3);
    await send(batch, async () => {
      order.push(`persisted:${h.reader.sent.length}`);
    });
    expect(order).toEqual([`persisted:${h.reader.sent.length - 1}`]);
  });

  it("reports a lost broadcast as EXPIRED once the blockhash is dead, with no tokens moved", async () => {
    h.reader.dropNextSend = true;
    const batch = recipients.slice(0, 3);
    const pending = sendDistributionBatch({
      runtime: { reader: h.reader, signer: h.signer, sleep: async () => h.reader.advanceBlocks(200) },
      params,
      recipients: batch,
      keyId: h.keyId,
      campaignId: "c1",
      roundId: "r1",
      onSigned: async () => {},
    });
    expect((await pending).status).toBe("EXPIRED");
    expect([...(await readTokenBalances(h.reader, params.mint, params.tokenProgram, batch)).values()]).toEqual([0n, 0n, 0n]);
  });

  it("treats an RPC timeout after broadcast as landed once the signature is found — no resend", async () => {
    h.reader.timeoutAfterNextSend = true;
    const batch = recipients.slice(0, 3);
    const before = h.reader.sent.length;
    const outcome = await send(batch);
    expect(outcome.status).toBe("CONFIRMED");
    expect(h.reader.sent).toHaveLength(before + 1);
    expect([...(await readTokenBalances(h.reader, params.mint, params.tokenProgram, batch)).values()]).toEqual([1_000n, 1_000n, 1_000n]);
  });

  it("signer refuses a transaction that pays a wallet outside the declared recipients", async () => {
    const batch = recipients.slice(0, 2);
    const mallory = Keypair.generate().publicKey.toBase58();
    const { blockhash } = await h.reader.getLatestBlockhash();
    const tampered = buildDistributionTransaction(params, [batch[0]!, mallory], blockhash, 200_000);
    const request = {
      keyId: h.keyId,
      transaction: Buffer.from(tampered.serialize()).toString("base64"),
      intent: { kind: "DISTRIBUTION" as const, campaignId: "c1", roundId: "r1", mint: params.mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amountPerRecipient: "1000", recipients: batch },
    };
    await expect(h.signer.sign(request)).rejects.toThrow(SigningRejectedError);
    expect(h.audit.at(-1)).toMatchObject({ outcome: "REJECTED" });
  });

  describe("when recipients are paid different amounts (holders)", () => {
    const planFor = (batch: string[]) => new Map(batch.map((wallet, i) => [wallet, BigInt(i + 1) * 111n]));
    const intentFor = (batch: string[], amounts: string[]) => ({ kind: "DISTRIBUTION" as const, campaignId: "c1", roundId: "r1", mint: params.mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amountPerRecipient: "0", recipients: batch, amounts });

    it("delivers each recipient its own planned amount, and the vault loses exactly the sum", async () => {
      const batch = recipients.slice(0, 5);
      params = { ...params, amountPerRecipient: 0n, amounts: planFor(batch) };
      expect((await send(batch)).status).toBe("CONFIRMED");
      expect([...(await readTokenBalances(h.reader, params.mint, params.tokenProgram, batch)).values()]).toEqual([111n, 222n, 333n, 444n, 555n]);
      expect((await readTokenBalances(h.reader, params.mint, params.tokenProgram, [h.vault.toBase58()])).get(h.vault.toBase58())).toBe(1_000_000_000n - 1_665n);
    });

    it("refuses to build a transaction for a recipient that has no planned amount", async () => {
      const batch = recipients.slice(0, 2);
      params = { ...params, amountPerRecipient: 0n, amounts: planFor(batch.slice(0, 1)) };
      await expect(send(batch)).rejects.toThrow(/No planned amount/);
    });

    it("signer refuses a transaction whose amounts differ from the declared plan, in either direction", async () => {
      const batch = recipients.slice(0, 2);
      const { blockhash } = await h.reader.getLatestBlockhash();
      const built = buildDistributionTransaction({ ...params, amountPerRecipient: 0n, amounts: new Map([[batch[0]!, 900n], [batch[1]!, 100n]]) }, batch, blockhash, 200_000);
      const transaction = Buffer.from(built.serialize()).toString("base64");
      // The same total, moved between recipients.
      await expect(h.signer.sign({ keyId: h.keyId, transaction, intent: intentFor(batch, ["100", "900"]) })).rejects.toThrow(/TRANSFER_AMOUNT/);
      // One recipient short-changed by a single unit.
      await expect(h.signer.sign({ keyId: h.keyId, transaction, intent: intentFor(batch, ["900", "101"]) })).rejects.toThrow(/TRANSFER_AMOUNT/);
      // A plan that does not cover every declared recipient.
      await expect(h.signer.sign({ keyId: h.keyId, transaction, intent: intentFor(batch, ["900"]) })).rejects.toThrow(SigningRejectedError);
      await expect(h.signer.sign({ keyId: h.keyId, transaction, intent: intentFor(batch, ["900", "0"]) })).rejects.toThrow(/PLANNED_AMOUNT/);
      // The honest plan signs.
      await expect(h.signer.sign({ keyId: h.keyId, transaction, intent: intentFor(batch, ["900", "100"]) })).resolves.toEqual(expect.any(String));
    });
  });

  it("lists who holds a token and how much, including accounts outside the standard address", async () => {
    const batch = recipients.slice(0, 3);
    params = { ...params, amountPerRecipient: 0n, amounts: new Map(batch.map((wallet, i) => [wallet, BigInt(i + 1) * 1_000n])) };
    expect((await send(batch)).status).toBe("CONFIRMED");
    const holdings = await h.reader.getTokenHoldings(params.mint, TOKEN_PROGRAM_ID);
    const byOwner = new Map(holdings.map((holding) => [holding.owner, holding.amount]));
    expect(batch.map((wallet) => byOwner.get(wallet))).toEqual([1_000n, 2_000n, 3_000n]);
    expect(byOwner.get(h.vault.toBase58())).toBe(1_000_000_000n - 6_000n);
    // Nothing from another mint leaks in.
    expect(await h.reader.getTokenHoldings(NATIVE_MINT, TOKEN_PROGRAM_ID)).toEqual([]);
  });

  it("signer refuses everything while the emergency switch is on", async () => {
    h.halted.value = true;
    const before = h.reader.sent.length;
    expect(await send(recipients.slice(0, 2))).toMatchObject({ status: "SIGNING_REJECTED" });
    expect(h.reader.sent).toHaveLength(before);
  });

  it("signer refuses a plain SOL transfer out of the vault dressed up as a distribution", async () => {
    const { blockhash } = await h.reader.getLatestBlockhash();
    const { TransactionMessage } = await import("@solana/web3.js");
    const drain = new VersionedTransaction(
      new TransactionMessage({ payerKey: h.vault, recentBlockhash: blockhash, instructions: [SystemProgram.transfer({ fromPubkey: h.vault, toPubkey: Keypair.generate().publicKey, lamports: 1_000_000 })] }).compileToV0Message(),
    );
    await expect(
      h.signer.sign({
        keyId: h.keyId,
        transaction: Buffer.from(drain.serialize()).toString("base64"),
        intent: { kind: "DISTRIBUTION", campaignId: "c1", roundId: "r1", mint: params.mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, amountPerRecipient: "1000", recipients: [] },
      }),
    ).rejects.toThrow(/PROGRAM_NOT_ALLOWED/);
  });

  it("identifies plain wallets and excludes program-derived and token accounts", async () => {
    const wallet = Keypair.generate().publicKey;
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("pool")], TOKEN_PROGRAM_ID);
    const vaultAta = getAssociatedTokenAddressSync(params.mint, h.vault, true);
    const result = await classifyWalletAccounts(h.reader, [wallet.toBase58(), pda.toBase58(), vaultAta.toBase58(), params.mint.toBase58()]);
    expect([...result.values()]).toEqual([true, false, false, false]);
  });
});

describe("purchase pipeline (TEST FIXTURE venue: wrap SOL 1:1)", () => {
  const policy = { maxPriceImpactBps: 300n, maxSlippageBps: 300n, maxQuoteAgeMs: 10_000, requirePriceImpact: true };
  const requestFor = (h: Harness): SwapRequest => ({ vault: h.vault, mint: NATIVE_MINT, tokenProgram: TOKEN_PROGRAM_ID, decimals: 9, inputLamports: SOL / 2n, slippageBps: 100n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000 });
  const run = (h: Harness, adapter: WrapFixtureAdapter, events: string[] = [], maxLamportsOut = SOL) =>
    runSwap({
      adapter,
      request: requestFor(h),
      policy,
      keyId: h.keyId,
      campaignId: "c1",
      roundId: "r1",
      maxLamportsOut,
      now: Date.now,
      onQuoted: async () => void events.push("quoted"),
      onSigned: async () => void events.push(`signed-before-send:${h.reader.sent.length === 0}`),
    });

  it("quotes, validates, simulates, signs, broadcasts and settles from the landed transaction", async () => {
    const h = await harness();
    const events: string[] = [];
    const outcome = await run(h, new WrapFixtureAdapter({ reader: h.reader, signer: h.signer, sleep: noSleep }), events);
    if (outcome.status !== "CONFIRMED") throw new Error(`unexpected ${outcome.status}`);
    expect(events).toEqual(["quoted", "signed-before-send:true"]);
    expect(outcome.settlement.tokensReceived).toBe(SOL / 2n);
    expect(outcome.settlement.solSpentLamports).toBe(SOL / 2n);
    expect(outcome.settlement.rentLamports).toBeGreaterThan(0n);
    // Every lamport that left the vault is accounted for.
    const spent = 10n * SOL - (await h.reader.getBalance(h.vault));
    expect(outcome.settlement.solSpentLamports + outcome.settlement.rentLamports + outcome.settlement.feeLamports).toBe(spent);
    expect(h.spendLog.entries).toHaveLength(1);
  });

  it("rejects before signing when price impact, staleness or the budget is violated", async () => {
    const h = await harness();
    const adapter = new WrapFixtureAdapter({ reader: h.reader, signer: h.signer, sleep: noSleep });
    adapter.priceImpactBps = 900n;
    expect(await run(h, adapter)).toMatchObject({ status: "REJECTED", quoteRejections: ["PRICE_IMPACT_TOO_HIGH"] });
    adapter.priceImpactBps = 10n;
    adapter.quoteAgeMs = 60_000;
    expect(await run(h, adapter)).toMatchObject({ status: "REJECTED", quoteRejections: ["STALE_QUOTE"] });
    adapter.quoteAgeMs = 0;
    expect((await run(h, adapter, [], SOL / 4n)).status).toBe("REJECTED");
    expect(h.reader.sent).toHaveLength(0);
    expect(h.audit).toHaveLength(0);
  });

  it("makes the purchase smaller when it simulates slightly over the budget, and never spends more than the budget", async () => {
    const h = await harness();
    const events: string[] = [];
    // A budget that covers the purchase and its fee but not the one-time account rent the venue asks for.
    const budget = SOL / 2n + 100_000n;
    const outcome = await run(h, new WrapFixtureAdapter({ reader: h.reader, signer: h.signer, sleep: noSleep }), events, budget);
    if (outcome.status !== "CONFIRMED") throw new Error(`unexpected ${outcome.status}: ${"reason" in outcome ? outcome.reason : ""}`);
    // One quote was recorded and one transaction signed: the first, too large, attempt left no trace.
    expect(events).toEqual(["quoted", "signed-before-send:true"]);
    expect(h.reader.sent).toHaveLength(1);
    expect(outcome.quote.quote.inputLamports).toBeLessThan(SOL / 2n);
    expect(outcome.settlement.tokensReceived).toBe(outcome.quote.quote.inputLamports);
    const spent = 10n * SOL - (await h.reader.getBalance(h.vault));
    expect(spent).toBeLessThanOrEqual(budget);
    // Nearly all of the budget is still used: only the overshoot and a small margin were taken off.
    expect(budget - spent).toBeLessThan(200_000n);
  });

  it("does not shrink a purchase that is far over the budget", async () => {
    const h = await harness();
    const outcome = await run(h, new WrapFixtureAdapter({ reader: h.reader, signer: h.signer, sleep: noSleep }), [], SOL / 2n - BUDGET_FIT_MAX_LAMPORTS);
    expect(outcome).toMatchObject({ status: "REJECTED" });
    expect("reason" in outcome ? outcome.reason : "").toMatch(/exceeds the round budget/);
    expect(h.reader.sent).toHaveLength(0);
  });

  it("rejects when simulation shows fewer tokens than the quote promised", async () => {
    const h = await harness();
    const adapter = new WrapFixtureAdapter({ reader: h.reader, signer: h.signer, sleep: noSleep });
    adapter.overstateOutputBy = 1_000n;
    const outcome = await run(h, adapter);
    expect(outcome).toMatchObject({ status: "REJECTED" });
    expect(h.reader.sent).toHaveLength(0);
  });

  it("is refused by the signer when the venue is not on the signer's own allowlist", async () => {
    const h = await harness({ allowedVenuePrograms: new Set() });
    const outcome = await run(h, new WrapFixtureAdapter({ reader: h.reader, signer: h.signer, sleep: noSleep }));
    expect(outcome).toMatchObject({ status: "REJECTED" });
    expect(h.audit.at(-1)).toMatchObject({ outcome: "REJECTED" });
  });

  it("is refused by the signer once the rolling 24-hour limit would be exceeded", async () => {
    const h = await harness({ maxLamportsPerDay: SOL * 3n / 4n });
    const adapter = new WrapFixtureAdapter({ reader: h.reader, signer: h.signer, sleep: noSleep });
    expect((await run(h, adapter)).status).toBe("CONFIRMED");
    expect(await run(h, adapter)).toMatchObject({ status: "REJECTED" });
    expect(h.reader.sent).toHaveLength(1);
  });

  it("has no daily ceiling when the signer is configured without one", async () => {
    const h = await harness({ maxLamportsPerDay: null });
    const adapter = new WrapFixtureAdapter({ reader: h.reader, signer: h.signer, sleep: noSleep });
    for (let i = 0; i < 4; i++) expect((await run(h, adapter)).status).toBe("CONFIRMED");
    // The per-transaction ceiling is a separate control and still applies.
    const strict = await harness({ maxLamportsPerDay: null, maxLamportsPerTransaction: SOL / 10n });
    expect(await run(strict, new WrapFixtureAdapter({ reader: strict.reader, signer: strict.signer, sleep: noSleep }))).toMatchObject({ status: "REJECTED" });
  });

  it("reports EXPIRED — nothing spent — when the broadcast is lost", async () => {
    const h = await harness();
    h.reader.dropNextSend = true;
    const adapter = new WrapFixtureAdapter({ reader: h.reader, signer: h.signer, sleep: async () => h.reader.advanceBlocks(200) });
    const outcome = await run(h, adapter);
    expect(outcome.status).toBe("EXPIRED");
    expect(await h.reader.getBalance(h.vault)).toBe(10n * SOL);
  });
});

describe("Jupiter adapter (response shape from the published API reference; no live call)", () => {
  const vault = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, vault, true);
  const request: SwapRequest = { vault, mint, tokenProgram: TOKEN_PROGRAM_ID, decimals: 6, inputLamports: 100_000_000n, slippageBps: 100n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000 };
  const jupIx = { programId: PROGRAM_IDS.JUPITER_V6, accounts: [{ pubkey: vault.toBase58(), isSigner: true, isWritable: true }], data: Buffer.from([1, 2, 3]).toString("base64") };
  const response = (overrides: Partial<JupiterBuildResponse> = {}): JupiterBuildResponse => ({
    inputMint: NATIVE_MINT.toBase58(),
    outputMint: mint.toBase58(),
    inAmount: "100000000",
    outAmount: "5000000",
    otherAmountThreshold: "4950000",
    swapMode: "ExactIn",
    slippageBps: 100,
    priceImpactPct: "0.0042",
    routePlan: [{ swapInfo: { ammKey: "Amm", label: "Pump.fun Amm" }, percent: 100, bps: 10_000 }],
    computeBudgetInstructions: [],
    setupInstructions: [
      { programId: SystemProgram.programId.toBase58(), accounts: [{ pubkey: vault.toBase58(), isSigner: true, isWritable: true }, { pubkey: wsol.toBase58(), isSigner: false, isWritable: true }], data: SystemProgram.transfer({ fromPubkey: vault, toPubkey: wsol, lamports: 100_000_000 }).data.toString("base64") },
    ],
    swapInstruction: jupIx,
    cleanupInstruction: null,
    otherInstructions: [],
    tipInstruction: null,
    addressesByLookupTableAddress: null,
    ...overrides,
  });
  const adapterFor = (body: JupiterBuildResponse, calls: Array<{ url: string; key: string | null }> = []) =>
    new JupiterAdapter(
      { reader: new LiteSvmChainReader(), signer: { createVault: async (_label: string, _refundAddress: string) => ({ keyId: "", address: "" }), sign: async () => "" } },
      {
        baseUrl: "https://api.jup.ag/swap/v2",
        apiKey: "test-key",
        now: () => 1_000,
        fetchImpl: (async (url: URL | string, init?: RequestInit) => {
          calls.push({ url: String(url), key: new Headers(init?.headers).get("x-api-key") });
          return new Response(JSON.stringify(body), { status: 200 });
        }) as typeof fetch,
      },
    );
  const policy = { maxPriceImpactBps: 300n, maxSlippageBps: 300n, maxQuoteAgeMs: 10_000, requirePriceImpact: true };

  it("calls /build with integer amounts and the API key, and normalizes the quote", async () => {
    const calls: Array<{ url: string; key: string | null }> = [];
    const adapter = adapterFor(response(), calls);
    const quote = await adapter.quote(request);
    expect(calls[0]!.url).toContain("/swap/v2/build?");
    expect(calls[0]!.url).toContain("amount=100000000");
    expect(calls[0]!.key).toBe("test-key");
    expect(quote.quote).toMatchObject({ expectedOut: 5_000_000n, minOut: 4_950_000n, priceImpactBps: 42n, slippageBps: 100n });
    expect(adapter.validateRoute(quote, request, policy, 1_500)).toEqual({ ok: true });
  });

  it("refuses routes with tips, unknown instructions or different mints", async () => {
    await expect(adapterFor(response({ tipInstruction: jupIx })).quote(request)).rejects.toThrow(/tip/);
    await expect(adapterFor(response({ otherInstructions: [jupIx] })).quote(request)).rejects.toThrow(/does not recognise/);
    await expect(adapterFor(response({ outputMint: Keypair.generate().publicKey.toBase58() })).quote(request)).rejects.toThrow(/different mints/);
  });

  it("fails route validation when the returned instructions would send SOL to a third party", async () => {
    const thief = Keypair.generate().publicKey;
    const malicious = response({
      setupInstructions: [
        { programId: SystemProgram.programId.toBase58(), accounts: [{ pubkey: vault.toBase58(), isSigner: true, isWritable: true }, { pubkey: thief.toBase58(), isSigner: false, isWritable: true }], data: SystemProgram.transfer({ fromPubkey: vault, toPubkey: thief, lamports: 100_000_000 }).data.toString("base64") },
      ],
    });
    const adapter = adapterFor(malicious);
    const check = adapter.validateRoute(await adapter.quote(request), request, policy, 1_500);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.violations.map((v) => v.rule)).toContain("SYSTEM_TRANSFER_DESTINATION");
  });
});

describe("refunds to the creator (real programs in a local VM)", () => {
  const refundParams = (h: Harness, mint: PublicKey): RefundParams => ({
    vault: h.vault,
    creator: h.creator,
    mint,
    tokenProgram: TOKEN_PROGRAM_ID,
    decimals: 6,
    computeUnitPriceMicroLamports: 10_000n,
    maxPriorityFeeMicroLamports: 200_000n,
    maxComputeUnits: 1_400_000,
  });
  const send = (h: Harness, params: RefundParams, build: (blockhash: string) => VersionedTransaction) =>
    sendRefundTransaction({ runtime: { reader: h.reader, signer: h.signer, sleep: noSleep }, params, keyId: h.keyId, campaignId: "c1", build, onSigned: async () => {} });

  it("returns every lamport except the fee, leaving the vault at exactly zero — even above the per-transaction limit", async () => {
    const h = await harness({ maxLamportsPerTransaction: SOL / 10n, maxLamportsPerDay: SOL / 10n });
    const { mint } = await createTestMint(h.reader);
    const params = refundParams(h, mint);
    const fee = solRefundFeeLamports(params);
    const outcome = await send(h, params, (blockhash) => buildSolRefundTransaction(params, 10n * SOL - fee, blockhash));
    expect(outcome.status).toBe("CONFIRMED");
    expect(await h.reader.getBalance(h.vault)).toBe(0n);
    expect(await h.reader.getBalance(h.creator)).toBe(10n * SOL - fee);
    expect(h.audit.at(-1)).toMatchObject({ kind: "REFUND", outcome: "SIGNED", roundId: null });
    // Refunds are not rounds: they are not counted against the vault's spending limits.
    expect(h.spendLog.entries).toHaveLength(0);
  });

  it("returns undistributed tokens to the creator's token account and closes the vault's", async () => {
    const h = await harness();
    const { mint } = await createTestMint(h.reader, { supplyTo: h.vault, supply: 7_000_000n });
    const params = refundParams(h, mint);
    const outcome = await send(h, params, (blockhash) => buildTokenRefundTransaction(params, 7_000_000n, blockhash));
    expect(outcome.status).toBe("CONFIRMED");
    const balances = await readTokenBalances(h.reader, mint, TOKEN_PROGRAM_ID, [h.creator.toBase58(), h.vault.toBase58()]);
    expect(balances.get(h.creator.toBase58())).toBe(7_000_000n);
    expect(await h.reader.getAccount(getAssociatedTokenAddressSync(mint, h.vault, true))).toBeNull();
  });

  it("cannot be pointed at any other wallet: the signer uses the address bound to the key", async () => {
    const h = await harness();
    const { mint } = await createTestMint(h.reader, { supplyTo: h.vault, supply: 1_000_000n });
    const thief = Keypair.generate().publicKey;
    const forged: RefundParams = { ...refundParams(h, mint), creator: thief };
    const sentBefore = h.reader.sent.length;
    // The builder is happy — it was told the thief is the creator. The signer is not.
    const sol = await send(h, forged, (blockhash) => buildSolRefundTransaction(forged, SOL, blockhash));
    expect(sol).toMatchObject({ status: "SIGNING_REJECTED" });
    expect((sol as { error: string }).error).toContain("REFUND_DESTINATION");
    const tokens = await send(h, forged, (blockhash) => buildTokenRefundTransaction(forged, 1_000_000n, blockhash));
    expect(tokens).toMatchObject({ status: "SIGNING_REJECTED" });
    expect(h.reader.sent).toHaveLength(sentBefore);
    expect(await h.reader.getBalance(thief)).toBe(0n);
    expect(await h.reader.getBalance(h.vault)).toBe(10n * SOL);
    expect(h.audit.filter((a) => a.kind === "REFUND").every((a) => a.outcome === "REJECTED")).toBe(true);
  });

  it("is refused while the emergency stop is active", async () => {
    const h = await harness();
    const { mint } = await createTestMint(h.reader);
    const params = refundParams(h, mint);
    h.halted.value = true;
    expect(await send(h, params, (blockhash) => buildSolRefundTransaction(params, SOL, blockhash))).toMatchObject({ status: "SIGNING_REJECTED" });
  });
});
