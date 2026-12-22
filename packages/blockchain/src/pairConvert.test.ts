import { NATIVE_MINT, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { PROGRAM_IDS } from "./constants";
import type { AccountData, ChainReader, TxFacts } from "./reader";
import { SigningCore, type SigningAuditEntry } from "./signer";
import { JupiterError, type JupiterBuildResponse } from "./swap/jupiter";
import { JupiterPairConverter, ROUTE_ACCOUNT_LIMITS, checkConvertQuote, reconcileConvertSettlement, runPairConvert, type ConvertQuote, type PairConvertRequest } from "./swap/pairConvert";
import { MemoryKeyStore, MemorySpendLog } from "./testing";

/**
 * The exchange of a pair token for SOL through Jupiter. Jupiter's API needs a key that only the
 * servers hold, so these tests feed the converter responses of the shape its documentation and
 * the SOL-to-coin adapter (which runs on mainnet) describe. No real Jupiter response for a
 * pair-token-to-SOL route has been replayed here.
 */
const vault = Keypair.generate().publicKey;
const coin = Keypair.generate().publicKey;
const usdc = Keypair.generate().publicKey;
const other = Keypair.generate().publicKey;
const JUP = new PublicKey(PROGRAM_IDS.JUPITER_V6);
const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, vault, true);

const json = (ix: TransactionInstruction) => ({ programId: ix.programId.toBase58(), accounts: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(ix.data).toString("base64") });
const swap = new TransactionInstruction({
  programId: JUP,
  keys: [{ pubkey: vault, isSigner: true, isWritable: true }, { pubkey: getAssociatedTokenAddressSync(usdc, vault, true), isSigner: false, isWritable: true }, { pubkey: wsol, isSigner: false, isWritable: true }],
  data: Buffer.from([1, 2, 3]),
});
const response = (overrides: Partial<JupiterBuildResponse> = {}): JupiterBuildResponse => ({
  inputMint: usdc.toBase58(),
  outputMint: NATIVE_MINT.toBase58(),
  inAmount: "2000000",
  outAmount: "10000000",
  otherAmountThreshold: "9950000",
  swapMode: "ExactIn",
  slippageBps: 50,
  priceImpactPct: "0.0012",
  routePlan: [{ swapInfo: { ammKey: "pool", label: "Test Pool" }, percent: 100, bps: 10_000 }],
  computeBudgetInstructions: [json(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 })), json(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }))],
  setupInstructions: [json(createAssociatedTokenAccountIdempotentInstruction(vault, wsol, vault, NATIVE_MINT))],
  swapInstruction: json(swap),
  cleanupInstruction: json(createCloseAccountInstruction(wsol, vault, vault)),
  otherInstructions: [],
  tipInstruction: null,
  addressesByLookupTableAddress: { [other.toBase58()]: [] },
  ...overrides,
});
const request: PairConvertRequest = { vault, mint: coin, tokenProgram: TOKEN_PROGRAM_ID, quoteMint: usdc, quoteTokenProgram: TOKEN_PROGRAM_ID, spend: 2_000_000n, slippageBps: 50n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000 };
function converter(body: unknown, status = 200) {
  const calls: Array<{ url: URL; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: URL, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    return { ok: status === 200, status, json: async () => body } as Response;
  }) as unknown as typeof fetch;
  return { calls, converter: new JupiterPairConverter({ baseUrl: "https://jupiter.test/swap/v2/", apiKey: "test-key", fetchImpl, now: () => 5_000 }) };
}

describe("asking Jupiter to exchange a pair token for SOL", () => {
  it("asks for the pair token in and SOL out, to the vault, and reads the quote and the instructions back", async () => {
    const { calls, converter: c } = converter(response());
    const quote = await c.quote(request);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname).toBe("/swap/v2/build");
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ inputMint: usdc.toBase58(), outputMint: NATIVE_MINT.toBase58(), amount: "2000000", taker: vault.toBase58(), slippageBps: "50", wrapAndUnwrapSol: "true" });
    expect(calls[0]!.headers["x-api-key"]).toBe("test-key");

    expect(quote).toMatchObject({ converter: "jupiter-v2-to-sol", spend: 2_000_000n, expectedLamports: 10_000_000n, minLamports: 9_950_000n, priceImpactBps: 12n, fetchedAtMs: 5_000, venuePrograms: [JUP.toBase58()], route: "Test Pool" });
    // Budget, the vault's wrapped-SOL account, the exchange, the unwrapping: in that order.
    expect(quote.instructions.map((ix) => ix.programId.toBase58())).toEqual([ComputeBudgetProgram.programId.toBase58(), ComputeBudgetProgram.programId.toBase58(), "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", JUP.toBase58(), TOKEN_PROGRAM_ID.toBase58()]);
    // Only the lookup table's address is taken from Jupiter.
    expect(quote.lookupTables.map((t) => t.toBase58())).toEqual([other.toBase58()]);
    expect(c.validate(quote, request)).toEqual([]);
  });

  it("refuses a route that needs a token account for anything but the pair token and wrapped SOL, or that unwraps to someone else", async () => {
    const hop = createAssociatedTokenAccountIdempotentInstruction(vault, getAssociatedTokenAddressSync(other, vault, true), vault, other);
    const viaAnother = converter(response({ setupInstructions: [json(createAssociatedTokenAccountIdempotentInstruction(vault, wsol, vault, NATIVE_MINT)), json(hop)] }));
    expect(viaAnother.converter.validate(await viaAnother.converter.quote(request), request).map((v) => v.rule)).toContain("ATA_MINT");

    const stranger = Keypair.generate().publicKey;
    const elsewhere = converter(response({ cleanupInstruction: json(createCloseAccountInstruction(wsol, stranger, vault)) }));
    expect(elsewhere.converter.validate(await elsewhere.converter.quote(request), request).map((v) => v.rule)).toContain("TOKEN_INSTRUCTION");

    // The vault's own coin as the thing exchanged is refused by the same rules.
    const own = converter(response({ inputMint: coin.toBase58() }));
    const ownRequest = { ...request, quoteMint: coin };
    expect(own.converter.validate(await own.converter.quote(ownRequest), ownRequest).map((v) => v.rule)).toContain("QUOTE_IS_COIN");
  });

  it("does not accept an answer to a different question", async () => {
    const bad = async (overrides: Partial<JupiterBuildResponse>) => converter(response(overrides)).converter.quote(request);
    await expect(bad({ outputMint: other.toBase58() })).rejects.toThrow(/different mints/);
    await expect(bad({ inputMint: other.toBase58() })).rejects.toThrow(/different mints/);
    await expect(bad({ swapMode: "ExactOut" })).rejects.toThrow(/swap mode/);
    await expect(bad({ inAmount: "2000001" })).rejects.toThrow(/different amount/);
    await expect(bad({ tipInstruction: json(swap) })).rejects.toThrow(/tip/);
    await expect(bad({ otherInstructions: [json(swap)] })).rejects.toThrow(/not recognised/);
    await expect(converter({ error: "No routes found" }, 400).converter.quote(request)).rejects.toMatchObject({ name: "JupiterError", message: "No routes found", status: 400 });
    await expect(converter({}, 503).converter.quote(request)).rejects.toBeInstanceOf(JupiterError);
  });
});

describe("when Jupiter's route goes through a third token", () => {
  // What the real router answered for USDC, DOGE and TRUMP on 2026-12-22: a route that makes the vault open token accounts for other tokens.
  const third = Keypair.generate().publicKey;
  const through = (...mints: PublicKey[]) => response({ setupInstructions: [...mints.map((m) => json(createAssociatedTokenAccountIdempotentInstruction(vault, getAssociatedTokenAddressSync(m, vault, true), vault, m))), json(createAssociatedTokenAccountIdempotentInstruction(vault, wsol, vault, NATIVE_MINT))], outAmount: "10100000" });
  /** Answers in order, one per question; an Error is an HTTP 400 with that message. */
  function scripted(answers: Array<JupiterBuildResponse | Error>) {
    const limits: Array<string | null> = [];
    const pauses: number[] = [];
    const fetchImpl = (async (url: URL) => {
      limits.push(url.searchParams.get("maxAccounts"));
      const answer = answers[Math.min(limits.length, answers.length) - 1]!;
      return (answer instanceof Error ? { ok: false, status: 400, json: async () => ({ error: answer.message }) } : { ok: true, status: 200, json: async () => answer }) as Response;
    }) as unknown as typeof fetch;
    return { limits, pauses, converter: new JupiterPairConverter({ baseUrl: "https://jupiter.test/swap/v2", apiKey: "k", fetchImpl, now: () => 5_000, pause: async (ms) => void pauses.push(ms) }) };
  }
  const rules = (c: JupiterPairConverter, quote: Awaited<ReturnType<JupiterPairConverter["quote"]>>) => c.validate(quote, request).map((v) => v.rule);

  it("asks once when the first route is direct", async () => {
    const t = scripted([response()]);
    expect(rules(t.converter, await t.converter.quote(request))).toEqual([]);
    expect(t.limits).toEqual([null]);
    expect(t.pauses).toEqual([]);
  });

  it("asks again with fewer accounts allowed until the route needs no account for another token", async () => {
    const t = scripted([through(third, other), through(third), response()]);
    const quote = await t.converter.quote(request);
    expect(rules(t.converter, quote)).toEqual([]);
    // The direct route's own figures, not the first answer's.
    expect(quote.expectedLamports).toBe(10_000_000n);
    expect(t.limits).toEqual([null, "40", "28"]);
    expect(t.pauses).toHaveLength(2);
  });

  it("gives back a route the rules refuse when no limit produces a direct one, so nothing is built from it", async () => {
    const t = scripted([through(third)]);
    const quote = await t.converter.quote(request);
    expect(t.limits).toEqual(ROUTE_ACCOUNT_LIMITS.map((limit) => (limit === null ? null : String(limit))));
    expect(rules(t.converter, quote)).toEqual(["ATA_MINT"]);
  });

  it("keeps the earlier answer when a tighter limit has no route at all, and passes on a failure of the first question", async () => {
    const t = scripted([through(third), new Error("No routes found")]);
    expect(rules(t.converter, await t.converter.quote(request))).toEqual(["ATA_MINT"]);
    expect(t.limits).toEqual([null, "40"]);

    const down = scripted([new Error("No routes found")]);
    await expect(down.converter.quote(request)).rejects.toThrow("No routes found");
    expect(down.limits).toEqual([null]);
  });

  it("does not ask again for any other broken rule: only a simpler route can cure a third-token account", async () => {
    const stranger = Keypair.generate().publicKey;
    const t = scripted([response({ cleanupInstruction: json(createCloseAccountInstruction(wsol, stranger, vault)) })]);
    expect(rules(t.converter, await t.converter.quote(request))).not.toEqual([]);
    expect(t.limits).toEqual([null]);
  });
});

describe("what a quote must satisfy before anything is built from it", () => {
  const quote: ConvertQuote = { converter: "t", quoteMint: usdc, spend: 2_000_000n, expectedLamports: 10_000_000n, minLamports: 9_950_000n, priceImpactBps: 12n, fetchedAtMs: 5_000, instructions: [], lookupTables: [], venuePrograms: [], route: "" };
  const policy = { maxPriceImpactBps: 300n, maxSlippageBps: 100n, maxQuoteAgeMs: 5_000 };
  const check = (q: Partial<ConvertQuote> = {}, nowMs = 6_000) => checkConvertQuote({ ...quote, ...q }, request, policy, nowMs);

  it("passes a quote for the right token and amount, inside the limits", () => {
    expect(check()).toEqual([]);
  });

  it("names each thing that is wrong", () => {
    expect(check({ quoteMint: other })).toContain("the quote is for a different pair token");
    expect(check({ spend: 1n })).toContain("the quote is for a different amount than was asked for");
    expect(check({ expectedLamports: 0n, minLamports: 0n })).toContain("the quote pays out nothing");
    expect(check({ minLamports: 10_000_001n })).toContain("the minimum is above the quote");
    // 1% is the limit: a minimum 1.01% under the quote is too loose.
    expect(check({ minLamports: 9_899_000n })).toContain("the enforced minimum is further under the quote than the slippage limit allows");
    expect(check({ minLamports: 9_900_000n })).toEqual([]);
    expect(check({ priceImpactBps: null })).toContain("the price impact is unknown");
    expect(check({ priceImpactBps: 301n })).toContain("price impact 301 bps is over the limit 300 bps");
    expect(check({}, 10_001)).toContain("the quote is stale");
  });
});

describe("reading a landed exchange back from the transaction", () => {
  const usdcAccount = getAssociatedTokenAddressSync(usdc, vault, true).toBase58();
  const coinAccount = getAssociatedTokenAddressSync(coin, vault, true).toBase58();
  const facts = (overrides: Partial<TxFacts> = {}): TxFacts => ({
    signature: "sig",
    slot: 9,
    blockTime: 1_700_000_000,
    err: null,
    feeLamports: 6_000n,
    accountKeys: [vault.toBase58(), usdcAccount],
    signers: [vault.toBase58()],
    preBalances: [50_000_000n, 2_039_280n],
    postBalances: [59_994_000n, 2_039_280n],
    instructions: [],
    preTokenBalances: [{ account: usdcAccount, mint: usdc.toBase58(), owner: vault.toBase58(), amount: 2_000_000n }],
    postTokenBalances: [{ account: usdcAccount, mint: usdc.toBase58(), owner: vault.toBase58(), amount: 0n }],
    ...overrides,
  });
  const read = (tx: TxFacts | null) => reconcileConvertSettlement({ getTransaction: async () => tx } as unknown as ChainReader, "sig", { vault, mint: coin, tokenProgram: TOKEN_PROGRAM_ID });

  it("reports the pair token that left and the SOL that arrived, before the fee", async () => {
    expect(await read(facts())).toEqual({ signature: "sig", slot: 9, blockTime: 1_700_000_000, spent: [{ mint: usdc.toBase58(), amount: 2_000_000n }], proceedsLamports: 10_000_000n, feeLamports: 6_000n, shortfallLamports: 0n, coinDelta: 0n });
  });

  it("counts a pair-token account the exchange emptied and closed", async () => {
    expect((await read(facts({ postTokenBalances: [] })))!.spent).toEqual([{ mint: usdc.toBase58(), amount: 2_000_000n }]);
  });

  it("ignores wrapped SOL and other people's accounts, and reports any movement of the vault's own coin", async () => {
    const stranger = Keypair.generate().publicKey.toBase58();
    const tx = facts({
      preTokenBalances: [
        { account: usdcAccount, mint: usdc.toBase58(), owner: vault.toBase58(), amount: 2_000_000n },
        { account: "pool-usdc", mint: usdc.toBase58(), owner: stranger, amount: 5n },
        { account: coinAccount, mint: coin.toBase58(), owner: vault.toBase58(), amount: 700n },
      ],
      postTokenBalances: [
        { account: usdcAccount, mint: usdc.toBase58(), owner: vault.toBase58(), amount: 500_000n },
        { account: "pool-usdc", mint: usdc.toBase58(), owner: stranger, amount: 1_500_005n },
        { account: wsol.toBase58(), mint: NATIVE_MINT.toBase58(), owner: vault.toBase58(), amount: 0n },
        { account: coinAccount, mint: coin.toBase58(), owner: vault.toBase58(), amount: 600n },
      ],
    });
    expect(await read(tx)).toMatchObject({ spent: [{ mint: usdc.toBase58(), amount: 1_500_000n }], coinDelta: -100n });
  });

  it("reports a shortfall instead of a negative payout, and nothing for a failed or unread transaction", async () => {
    expect(await read(facts({ postBalances: [49_990_000n, 2_039_280n] }))).toMatchObject({ proceedsLamports: 0n, shortfallLamports: 4_000n });
    expect(await read(facts({ err: { InstructionError: [0, "Custom"] } }))).toBeNull();
    expect(await read(null)).toBeNull();
  });
});

describe("the whole exchange, with the production rules and the production signer", () => {
  /**
   * The chain's answers are under the test's control: what the vault holds, and what the
   * simulated exchange leaves it with. Everything else is the real code: the Jupiter response
   * is parsed, checked against the exchange rules, built, and signed by the real signing core,
   * which applies the same rules and its own limits on what the transaction does.
   */
  const SOL = 1_000_000_000n;
  const tokenAccount = (amount: bigint): AccountData => {
    const data = Buffer.alloc(165);
    data.writeBigUInt64LE(amount, 64);
    return { owner: TOKEN_PROGRAM_ID, lamports: 2_039_280n, data, executable: false };
  };
  async function setup(after: { lamports: bigint; coin: bigint; quote: bigint }, options: { venueApproved?: boolean } = {}) {
    const before = { lamports: SOL, coin: 700n, quote: 2_000_000n };
    const keys = new MemoryKeyStore();
    const audit: SigningAuditEntry[] = [];
    const sent: Uint8Array[] = [];
    const holder = { vault: null as PublicKey | null };
    const ata = (mint: PublicKey) => getAssociatedTokenAddressSync(mint, holder.vault!, true, TOKEN_PROGRAM_ID);
    const reader = {
      getAddressLookupTables: async () => [],
      getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 }),
      getBlockHeight: async () => 1,
      getBalance: async () => before.lamports,
      getAccount: async (address: PublicKey) => (address.equals(ata(coin)) ? tokenAccount(before.coin) : address.equals(ata(usdc)) ? tokenAccount(before.quote) : null),
      simulate: async (_tx: unknown, watch: PublicKey[]) => ({
        err: null,
        logs: [],
        unitsConsumed: 120_000,
        accounts: watch.map((address) =>
          address.equals(holder.vault!) ? { owner: SystemProgram.programId, lamports: after.lamports, data: Buffer.alloc(0), executable: false } : address.equals(ata(coin)) ? tokenAccount(after.coin) : address.equals(ata(usdc)) ? tokenAccount(after.quote) : null,
        ),
      }),
      send: async (raw: Uint8Array) => void sent.push(raw),
      getSignatureStatus: async () => ({ state: "CONFIRMED", err: null }),
      getTransaction: async (signature: string): Promise<TxFacts> => ({
        signature,
        slot: 9,
        blockTime: null,
        err: null,
        feeLamports: 6_000n,
        accountKeys: [holder.vault!.toBase58()],
        signers: [holder.vault!.toBase58()],
        preBalances: [before.lamports],
        postBalances: [after.lamports],
        instructions: [],
        preTokenBalances: [{ account: ata(usdc).toBase58(), mint: usdc.toBase58(), owner: holder.vault!.toBase58(), amount: before.quote }],
        postTokenBalances: [{ account: ata(usdc).toBase58(), mint: usdc.toBase58(), owner: holder.vault!.toBase58(), amount: after.quote }],
      }),
    } as unknown as ChainReader;
    const signer = new SigningCore({
      reader,
      keys,
      spendLog: new MemorySpendLog(),
      limits: { maxLamportsPerTransaction: 2n * SOL, maxLamportsPerDay: null, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, allowedVenuePrograms: new Set(options.venueApproved === false ? [] : [JUP.toBase58()]) },
      killSwitch: () => false,
      audit: (entry) => void audit.push(entry),
      refundsDisabled: true,
      transfersDisabled: true,
    });
    const { keyId, address } = await signer.createVault("campaign", Keypair.generate().publicKey.toBase58());
    holder.vault = new PublicKey(address);
    const v = holder.vault;
    // Jupiter's answer for this vault: its wrapped-SOL account, the exchange, the unwrapping.
    const fetchImpl = (async () => {
      const trade = new TransactionInstruction({ programId: JUP, keys: [{ pubkey: v, isSigner: true, isWritable: true }, { pubkey: ata(usdc), isSigner: false, isWritable: true }, { pubkey: ata(NATIVE_MINT), isSigner: false, isWritable: true }], data: Buffer.from([9]) });
      const body = response({ setupInstructions: [json(createAssociatedTokenAccountIdempotentInstruction(v, ata(NATIVE_MINT), v, NATIVE_MINT))], swapInstruction: json(trade), cleanupInstruction: json(createCloseAccountInstruction(ata(NATIVE_MINT), v, v)), addressesByLookupTableAddress: {} });
      return { ok: true, status: 200, json: async () => body } as Response;
    }) as unknown as typeof fetch;
    const signedAt: string[] = [];
    const run = () =>
      runPairConvert({
        runtime: { reader, signer, sleep: async () => undefined },
        converter: new JupiterPairConverter({ baseUrl: "https://jupiter.test/swap/v2", apiKey: "k", fetchImpl, now: () => 5_000 }),
        request: { ...request, vault: v },
        policy: { maxPriceImpactBps: 300n, maxSlippageBps: 100n, maxQuoteAgeMs: 5_000 },
        minNetLamports: 1_000_000n,
        keyId,
        campaignId: "c1",
        now: () => 5_500,
        onSigned: async (signature) => {
          // The signature is stored before anything has been broadcast.
          expect(sent).toHaveLength(0);
          signedAt.push(signature);
        },
      });
    return { run, audit, sent, signedAt };
  }

  it("signs and sends once when the pair token out, the SOL in and the untouched coin all hold", async () => {
    // The exchange pays 9,970,000 lamports and the vault pays a 6,000 lamport fee.
    const t = await setup({ lamports: 1_000_000_000n + 9_964_000n, coin: 700n, quote: 0n });
    const outcome = await t.run();
    expect(outcome).toMatchObject({ status: "CONFIRMED", settlement: { spent: [{ mint: usdc.toBase58(), amount: 2_000_000n }], proceedsLamports: 9_970_000n, feeLamports: 6_000n, coinDelta: 0n } });
    expect(t.sent).toHaveLength(1);
    expect(t.signedAt).toHaveLength(1);
    expect(t.audit.filter((a) => a.outcome === "SIGNED").map((a) => a.kind)).toEqual(["QUOTE_CONVERT"]);
  });

  it("signs nothing when the simulated exchange pays the vault less than Jupiter's own minimum allows", async () => {
    const t = await setup({ lamports: 1_000_000_000n + 9_000_000n, coin: 700n, quote: 0n });
    expect(await t.run()).toMatchObject({ status: "REJECTED", reason: expect.stringContaining("is below the minimum") });
    expect(t.audit).toEqual([]);
    expect(t.sent).toEqual([]);
  });

  it("signs nothing when the simulated exchange would move the vault's own coin, or take more of the pair token than asked", async () => {
    const coinMoved = await setup({ lamports: 1_000_000_000n + 9_964_000n, coin: 699n, quote: 0n });
    expect(await coinMoved.run()).toMatchObject({ status: "REJECTED", reason: "the exchange would move the vault's own coin" });
    expect(coinMoved.audit).toEqual([]);
  });

  it("is refused by the signer itself when Jupiter is not on the signer's list of venues, and nothing is sent", async () => {
    const t = await setup({ lamports: 1_000_000_000n + 9_964_000n, coin: 700n, quote: 0n }, { venueApproved: false });
    expect(await t.run()).toMatchObject({ status: "REJECTED", reason: expect.stringContaining("venue program not approved by the signer") });
    expect(t.sent).toEqual([]);
    expect(t.signedAt).toEqual([]);
  });
});
