/**
 * The DAM engine against a real chain's interface: the chain adapter with the chain's answers
 * under the test's control, and one whole worker pass over a registered coin in PostgreSQL.
 * No Pump program runs here; what the adapter asks the signer for and how it reads a landed
 * transaction is what is checked.
 */
import { PROGRAM_IDS, coinPoolAddress, pumpSwapLpMint, type ChainReader, type PumpState, type SignRequest, type SwapAdapter, type SwapQuote, type SwapRequest, type TxFacts, type VaultSigner } from "@holderflow/blockchain";
import { WSOL, createReader } from "@holderflow/dam";
import { SOL, SimChain } from "@holderflow/dam/sim";
import { bigToDec } from "@holderflow/database";
import { startTestDatabase, type TestDatabase } from "@holderflow/database/testing";
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EngineContext } from "./context";
import { CompositeDamStore, LegacyDamSource, PgDamStore } from "./dam";
import { DAM_PURCHASE_ALLOWANCE_LAMPORTS, LiveDamChain, MemoryPreparedStore, PgPreparedStore, type DamVault } from "./damChain";
import { runDamTick, type DamRunDeps } from "./damRun";
import { runCampaignRound } from "./rounds";

const NOW = Date.UTC(2027, 0, 4, 12);
/** Base58, as Solana writes signatures. */
function base58(bytes: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let out = "";
  for (; value > 0n; value /= 58n) out = alphabet[Number(value % 58n)]! + out;
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = "1" + out;
  }
  return out;
}
const VENUE = new PublicKey(PROGRAM_IDS.PUMP);

function world(options: { network?: "devnet" | "mainnet-beta"; mainnetExecution?: boolean; quoteMint?: string } = {}) {
  const keypair = Keypair.generate();
  const mint = Keypair.generate().publicKey;
  const vault: DamVault = { campaignId: "camp-1", keyId: "key-1", address: keypair.publicKey.toBase58(), mint: mint.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, quoteMint: options.quoteMint ?? WSOL };
  const pool = coinPoolAddress(mint, NATIVE_MINT);
  const lpMint = pumpSwapLpMint(pool);
  const chain = { height: 100, statuses: new Map<string, { state: "NOT_FOUND" | "CONFIRMED" | "FINALIZED"; err: unknown }>(), transactions: new Map<string, TxFacts>(), sent: [] as Uint8Array[], lpMintAuthority: pool as PublicKey | null };
  const signed: SignRequest[] = [];
  const price = { expectedOut: 1_000_000n, impactBps: 30n as bigint | null };

  const lpMintData = () => {
    const data = Buffer.alloc(82);
    if (chain.lpMintAuthority) {
      data.writeUInt32LE(1, 0);
      chain.lpMintAuthority.toBuffer().copy(data, 4);
    }
    data[44] = 9;
    return data;
  };
  const reader = {
    getBlockHeight: async () => chain.height,
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: chain.height + 150 }),
    getAddressLookupTables: async () => [],
    getAccount: async (address: PublicKey) => (address.equals(lpMint) ? { owner: TOKEN_2022_PROGRAM_ID, lamports: 1n, data: lpMintData(), executable: false } : null),
    getSignatureStatus: async (signature: string) => ({ state: chain.statuses.get(signature)?.state ?? "NOT_FOUND", err: chain.statuses.get(signature)?.err ?? null, slot: 1 }),
    getTransaction: async (signature: string) => chain.transactions.get(signature) ?? null,
    send: async (raw: Uint8Array) => {
      chain.sent.push(raw);
      return "sent";
    },
  } as unknown as ChainReader;
  const signer = {
    sign: async (request: SignRequest) => {
      signed.push(request);
      const transaction = VersionedTransaction.deserialize(Buffer.from(request.transaction, "base64"));
      transaction.sign([keypair]);
      return base58(transaction.signatures[0]!);
    },
  } as unknown as VaultSigner;
  // A venue that answers like the purchase adapters do: a quote, a transaction, a simulated effect.
  const quotes: SwapRequest[] = [];
  const adapter = {
    name: "test-venue",
    supports: () => true,
    quote: async (request: SwapRequest): Promise<SwapQuote> => {
      quotes.push(request);
      const expectedOut = (price.expectedOut * request.inputLamports) / SOL;
      return {
        quote: { adapter: "test-venue", inputLamports: request.inputLamports, expectedOut, minOut: (expectedOut * (10_000n - request.slippageBps)) / 10_000n, priceImpactBps: price.impactBps, slippageBps: request.slippageBps, fetchedAtMs: NOW },
        instructions: [new TransactionInstruction({ programId: VENUE, keys: [{ pubkey: request.vault, isSigner: true, isWritable: true }], data: Buffer.from([1]) })],
        lookupTables: [],
        venuePrograms: [VENUE.toBase58()],
        routeSummary: {},
      };
    },
    validateRoute: () => ({ ok: true as const }),
    buildTransaction: async (quote: SwapQuote, request: SwapRequest, units: number) => ({
      transaction: new VersionedTransaction(new TransactionMessage({ payerKey: request.vault, recentBlockhash: "11111111111111111111111111111111", instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units }), ...quote.instructions] }).compileToV0Message()),
      lastValidBlockHeight: chain.height + 150,
    }),
    simulate: async () => ({ lamportsOut: 0n, tokensIn: 0n, unitsConsumed: 50_000 }),
  } as unknown as SwapAdapter;
  const prepared = new MemoryPreparedStore();
  const live = new LiveDamChain({
    network: options.network ?? "devnet",
    reader,
    connection: {} as never,
    signer,
    adapters: [adapter],
    readPumpState: async () => ({ venue: "PUMP_BONDING_CURVE", pool: null }) as unknown as PumpState,
    vaultOf: async (m) => (m === vault.mint ? vault : null),
    prepared,
    fees: { slippageBps: 100, priorityFeeMicroLamports: 10_000n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 400_000 },
    mainnetExecution: options.mainnetExecution ?? false,
    now: () => NOW,
  });
  return { live, vault, mint, pool, lpMint, chain, signed, quotes, price, prepared, owner: keypair.publicKey };
}

describe("quotes", () => {
  it("come from the purchase venue, with the price impact in parts per million and the price before the order", async () => {
    const w = world();
    const quote = (await w.live.quoteBuy(w.vault.mint, 4n * SOL))!;
    expect(quote).toMatchObject({ input: 4n * SOL, expectedOut: 4_000_000n, impactPpm: 3_000, simulationOk: true, fetchedAtMs: NOW });
    // 0.3% impact: the price before the order is 0.3% better than what the order pays.
    expect(quote.mid.quote * 4_000_000n * 1_003n).toBe(quote.mid.base * 4n * SOL * 1_000n);
    w.price.impactBps = null;
    expect((await w.live.quoteBuy(w.vault.mint, SOL))!.impactPpm).toBeNull();
  });

  it("are not given for a coin without a vault, for a coin paired with another token, or for nothing", async () => {
    const w = world();
    expect(await w.live.quoteBuy(Keypair.generate().publicKey.toBase58(), SOL)).toBeNull();
    expect(await w.live.quoteBuy(w.vault.mint, 0n)).toBeNull();
    const paired = world({ quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" });
    expect(await paired.live.quoteBuy(paired.vault.mint, SOL)).toBeNull();
    expect(await paired.live.pool(paired.vault.mint)).toBeNull();
  });
});

describe("preparing a step", () => {
  it("asks the signer for a purchase bounded by the order and by the planned minimum", async () => {
    const w = world();
    const minOut = 3_980_000n; // planned with 0.5% room below 4,000,000
    const { signature, expiresAtMs } = await w.live.prepare({ kind: "BUY", mint: w.vault.mint, order: 4n * SOL, minOut }, "buy:1:BUY:0");
    expect(expiresAtMs).toBeGreaterThan(NOW);
    expect(w.signed).toHaveLength(1);
    const intent = w.signed[0]!.intent;
    expect(intent).toMatchObject({ kind: "SWAP", campaignId: "camp-1", mint: w.vault.mint, maxLamportsOut: (4n * SOL + DAM_PURCHASE_ALLOWANCE_LAMPORTS).toString(), venuePrograms: [VENUE.toBase58()] });
    expect(w.signed[0]!.keyId).toBe("key-1");
    // The venue was asked again with exactly the room there is, so the transaction enforces the planned minimum.
    expect(w.quotes.at(-1)!.slippageBps).toBe(50n);
    expect(BigInt((intent as { minTokensIn: string }).minTokensIn)).toBeGreaterThanOrEqual(minOut);
    expect((intent as { roundId: string }).roundId).toMatch(/^dam-[0-9a-f]{24}$/);
    // The stored transaction carries the vault's signature.
    const stored = (await w.prepared.bySignature(signature))!;
    const transaction = VersionedTransaction.deserialize(Buffer.from(stored.raw, "base64"));
    expect(base58(transaction.signatures[0]!)).toBe(signature);
    expect(transaction.message.staticAccountKeys[0]!.equals(w.owner)).toBe(true);
  });

  it("returns the same signature for the same step while it can still land, and signs anew only after", async () => {
    const w = world();
    const intent = { kind: "BUY" as const, mint: w.vault.mint, order: SOL, minOut: 1n };
    const first = await w.live.prepare(intent, "buy:1:BUY:0");
    const again = await w.live.prepare(intent, "buy:1:BUY:0");
    expect(again.signature).toBe(first.signature);
    expect(w.signed).toHaveLength(1);
    w.chain.height += 151;
    await w.live.prepare(intent, "buy:1:BUY:0");
    expect(w.signed).toHaveLength(2);
  });

  it("signs nothing when the price has moved past the planned minimum", async () => {
    const w = world();
    await expect(w.live.prepare({ kind: "BUY", mint: w.vault.mint, order: SOL, minOut: 1_000_001n }, "buy:1:BUY:0")).rejects.toThrow("moved past the planned minimum");
    expect(w.signed).toHaveLength(0);
  });

  it("signs nothing on mainnet unless mainnet execution is on", async () => {
    const off = world({ network: "mainnet-beta" });
    await expect(off.live.prepare({ kind: "BUY", mint: off.vault.mint, order: SOL, minOut: 1n }, "k")).rejects.toThrow("switched off");
    expect(off.signed).toHaveLength(0);
    const on = world({ network: "mainnet-beta", mainnetExecution: true });
    await expect(on.live.prepare({ kind: "BUY", mint: on.vault.mint, order: SOL, minOut: 1n }, "k")).resolves.toHaveProperty("signature");
  });

  it("burns bought tokens under a burn intent and LP tokens under an LP-burn intent, never mixed", async () => {
    const w = world();
    await w.live.prepare({ kind: "BURN", mint: w.vault.mint, amount: 500n }, "buy:1:BURN:0");
    expect(w.signed[0]!.intent).toMatchObject({ kind: "BURN", amount: "500", decimals: 6, mint: w.vault.mint });
    await w.live.prepare({ kind: "LP_LOCK", mint: w.vault.mint, pool: w.pool.toBase58(), lpAmount: 777n }, "lp:1:LOCK:0");
    expect(w.signed[1]!.intent).toMatchObject({ kind: "LP_BURN", amount: "777", poolQuoteMint: WSOL, mint: w.vault.mint });
    // The burn is of the pool's LP mint, from the vault's own account.
    const transaction = VersionedTransaction.deserialize(Buffer.from(w.signed[1]!.transaction, "base64"));
    const keys = transaction.message.staticAccountKeys.map((k) => k.toBase58());
    expect(keys).toContain(w.lpMint.toBase58());
    expect(keys).toContain(getAssociatedTokenAddressSync(w.lpMint, w.owner, true, TOKEN_2022_PROGRAM_ID).toBase58());
  });

  it("refuses a step that names another pool than the coin's own", async () => {
    const w = world();
    await expect(w.live.prepare({ kind: "LP_LOCK", mint: w.vault.mint, pool: Keypair.generate().publicKey.toBase58(), lpAmount: 1n }, "k")).rejects.toThrow("not this coin's own pool");
    expect(w.signed).toHaveLength(0);
  });
});

describe("sending and reading back", () => {
  const facts = (w: ReturnType<typeof world>, signature: string, over: Partial<TxFacts>): TxFacts => ({ signature, slot: 5, blockTime: NOW / 1_000, err: null, feeLamports: 5_000n, accountKeys: [w.vault.address], signers: [w.vault.address], preBalances: [10n * SOL], postBalances: [10n * SOL], instructions: [], preTokenBalances: [], postTokenBalances: [], ...over });

  it("sends exactly the stored transaction", async () => {
    const w = world();
    const { signature } = await w.live.prepare({ kind: "BUY", mint: w.vault.mint, order: SOL, minOut: 1n }, "k");
    await w.live.broadcast(signature);
    expect(Buffer.from(w.chain.sent[0]!).toString("base64")).toBe((await w.prepared.bySignature(signature))!.raw);
    await expect(w.live.broadcast("unknown")).rejects.toThrow();
  });

  it("calls a transaction gone only when the chain has passed its last block and still does not know it", async () => {
    const w = world();
    const { signature } = await w.live.prepare({ kind: "BUY", mint: w.vault.mint, order: SOL, minOut: 1n }, "k");
    expect(await w.live.outcome(signature)).toEqual({ status: "PENDING" });
    w.chain.height += 150;
    expect(await w.live.outcome(signature)).toEqual({ status: "PENDING" });
    w.chain.height += 1;
    expect(await w.live.outcome(signature)).toEqual({ status: "NOT_FOUND" });
    // Seen but not final yet: still pending, never a reason to send again.
    w.chain.statuses.set(signature, { state: "CONFIRMED", err: null });
    expect(await w.live.outcome(signature)).toEqual({ status: "PENDING" });
  });

  it("reads a landed purchase from the transaction: what was spent, the fee, the rent, the tokens", async () => {
    const w = world();
    const { signature } = await w.live.prepare({ kind: "BUY", mint: w.vault.mint, order: 4n * SOL, minOut: 1n }, "k");
    const ata = getAssociatedTokenAddressSync(w.mint, w.owner, true).toBase58();
    w.chain.statuses.set(signature, { state: "FINALIZED", err: null });
    w.chain.transactions.set(signature, facts(w, signature, {
      accountKeys: [w.vault.address, ata],
      preBalances: [10n * SOL, 0n],
      postBalances: [10n * SOL - 4n * SOL - 5_000n - 2_039_280n, 2_039_280n],
      instructions: [{ programId: PROGRAM_IDS.PUMP, accounts: [], data: new Uint8Array() }],
      postTokenBalances: [{ account: ata, mint: w.vault.mint, owner: w.vault.address, amount: 3_990_000n }],
    }));
    const outcome = await w.live.outcome(signature);
    expect(outcome).toEqual({ status: "FINALIZED", atMs: NOW, effects: { quote: -4n * SOL, base: 3_990_000n, lp: 0n, networkFee: 5_000n, rent: 2_039_280n, program: PROGRAM_IDS.PUMP } });
  });

  it("reports a failed transaction with the fee it still cost", async () => {
    const w = world();
    const { signature } = await w.live.prepare({ kind: "BUY", mint: w.vault.mint, order: SOL, minOut: 1n }, "k");
    w.chain.statuses.set(signature, { state: "FINALIZED", err: { InstructionError: [1, "Custom"] } });
    w.chain.transactions.set(signature, facts(w, signature, { err: { InstructionError: [1, "Custom"] } }));
    expect(await w.live.outcome(signature)).toMatchObject({ status: "FAILED", networkFee: 5_000n });
  });

  it("counts an LP burn as a lock only when the tokens were burned and only the pool can issue them", async () => {
    const w = world();
    const lock = async (authority: PublicKey | null, burnInTx: boolean) => {
      w.chain.lpMintAuthority = authority;
      w.chain.height += 200;
      const { signature } = await w.live.prepare({ kind: "LP_LOCK", mint: w.vault.mint, pool: w.pool.toBase58(), lpAmount: 777n }, "lp:1:LOCK:0");
      const lpAta = getAssociatedTokenAddressSync(w.lpMint, w.owner, true, TOKEN_2022_PROGRAM_ID).toBase58();
      w.chain.statuses.set(signature, { state: "FINALIZED", err: null });
      w.chain.transactions.set(signature, facts(w, signature, {
        accountKeys: [w.vault.address, lpAta],
        preBalances: [SOL, 2_074_080n],
        postBalances: [SOL - 5_000n, 2_074_080n],
        instructions: burnInTx ? [{ programId: TOKEN_2022_PROGRAM_ID.toBase58(), accounts: [lpAta, w.lpMint.toBase58(), w.vault.address], data: new Uint8Array([15, 0, 0, 0, 0, 0, 0, 0, 0, 9]) }] : [],
        preTokenBalances: [{ account: lpAta, mint: w.lpMint.toBase58(), owner: w.vault.address, amount: 777n }],
        postTokenBalances: [{ account: lpAta, mint: w.lpMint.toBase58(), owner: w.vault.address, amount: 0n }],
      }));
      const outcome = await w.live.outcome(signature);
      return outcome.status === "FINALIZED" ? outcome.effects : null;
    };
    const good = (await lock(w.pool, true))!;
    expect(good).toMatchObject({ lp: -777n, quote: 0n, rent: 0n, networkFee: 5_000n });
    expect(good.lock).toEqual({ method: "LP_BURN", lpAmount: 777n, finalized: true, withdrawAuthority: null, recoveryAuthority: null, unlocksAtMs: null, lpMintAuthorityIsPool: true });
    // A mint with no authority at all can be issued by nobody: also fine.
    expect((await lock(null, true))!.lock).toMatchObject({ method: "LP_BURN", lpMintAuthorityIsPool: true });
    // Someone else can issue the LP token: a burn proves nothing.
    expect((await lock(Keypair.generate().publicKey, true))!.lock).toMatchObject({ lpMintAuthorityIsPool: false });
    // The tokens left the account without a burn.
    expect((await lock(w.pool, false))!.lock).toMatchObject({ method: "UNKNOWN" });
  });
});

describe("one worker pass over a registered coin (PostgreSQL)", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await startTestDatabase();
  }, 120_000);
  afterAll(async () => {
    await t?.stop();
  });
  beforeEach(async () => {
    await t.reset();
  });

  const MINT = "DamCoinMint1111111111111111111111111111111";
  async function seed(mint = MINT, symbol = "DAMC") {
    await t.db.token.create({ data: { mint, name: symbol, symbol, decimals: 6, tokenProgram: TOKEN_PROGRAM_ID.toBase58(), supply: bigToDec(10n ** 15n), venue: "PUMP_SWAP", validatedAt: new Date(NOW) } });
    const campaign = await t.db.campaign.create({ data: { mint, creatorWallet: `Creator-${symbol}`, state: "READY", creatorEvidence: {}, riskDisclosureVersion: "test", createdAt: new Date(NOW) } });
    await t.db.campaignVault.create({ data: { campaignId: campaign.id, address: `Vault-${symbol}`, custody: "CUSTODIAL_ISOLATED_SIGNER", signerKeyId: `key-${symbol}` } });
    return campaign;
  }
  function deps(chain: SimChain, over: Partial<DamRunDeps> = {}): DamRunDeps {
    const split = { shareholders: [{ address: "Vault-DAMC", shareBps: 8_000 }, { address: "Vault-MAIN", shareBps: 2_000 }], final: true };
    return {
      db: t.db,
      store: new PgDamStore(t.db),
      source: new LegacyDamSource({ db: t.db, network: "devnet", mainMint: "MainMint", hidden: async () => [], readSplit: async () => split }),
      chain,
      mints: new Set([MINT]),
      executionEnabled: true,
      mainnetExecution: false,
      executionBlocks: async () => [],
      vaultOf: async (mint) => ({ campaignId: "c", keyId: "k", address: "Vault-DAMC", mint, tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, quoteMint: WSOL }),
      owner: "worker-test",
      ...over,
    };
  }
  function simChain(mint = MINT): SimChain {
    const chain = new SimChain(NOW);
    const quote = 13_000n * SOL;
    chain.addMarket({ mint, quoteMint: WSOL, decimals: 6, quoteDecimals: 9, venue: "POOL", pool: "SimPoolOfTheCoin", reserves: { quote, base: quote * 1_000n, feeBps: 25, lpSupply: 1_000_000_000_000n }, lock: "BURN", tokenAccountOpen: false });
    return chain;
  }

  it("creates the dam, books each final deposit once, measures, and advances; a second pass books nothing twice", async () => {
    const main = await seed("MainMint", "MAIN");
    await t.db.campaignVault.update({ where: { campaignId: main.id }, data: { address: "Vault-MAIN" } });
    const campaign = await seed();
    await t.db.feeDeposit.createMany({
      data: [
        { campaignId: campaign.id, signature: "PAYOUT-1", source: "VERIFIED_CREATOR_FEE", amountLamports: 80n * SOL, slot: 1n, commitment: "FINALIZED", blockTime: new Date(NOW - 60_000) },
        { campaignId: campaign.id, signature: "PAYOUT-2", source: "VERIFIED_CREATOR_FEE", amountLamports: 1n * SOL, slot: 2n, commitment: "CONFIRMED" },
      ],
    });
    const chain = simChain();
    const d = deps(chain);
    const [first] = await runDamTick(d);
    expect(first).toMatchObject({ mint: MINT, skipped: null, error: null, feesBooked: 1, measured: true });
    const config = (await d.store.getConfig(MINT))!;
    expect(config).toMatchObject({ engine: "DAM", vault: "Vault-DAMC", pool: "SimPoolOfTheCoin", stage: "ACTIVE" });
    expect(config.split).toMatchObject({ status: "LOCKED_80_20" });
    const events = await d.store.events(MINT);
    // Pump had already divided the fees: 80 SOL is booked as it arrived, not divided again.
    expect(events.filter((e) => e.kind === "FEES_RECEIVED")).toMatchObject([{ key: "fee:PAYOUT-1", amount: 80n * SOL, source: "PUMP_DISTRIBUTED" }]);
    expect(events.some((e) => e.kind === "BIG_DAM_SHARE")).toBe(false);
    expect(events.filter((e) => e.kind === "IMPACT_OBSERVED")).toHaveLength(1);
    // The liquidity level needs several measurements, some time apart, before a cycle opens.
    expect(first!.waiting.map((w) => w.code)).toEqual(["TOO_FEW_OBSERVATIONS"]);
    expect(events.some((e) => e.kind === "CYCLE_OPENED")).toBe(false);

    // Two more passes, a minute apart each: nothing is booked twice, and the cycle opens.
    let last = first!;
    for (let pass = 0; pass < 2; pass++) {
      chain.setTime(chain.nowMs() + 61_000);
      last = (await runDamTick(d))[0]!;
      expect(last).toMatchObject({ feesBooked: 0, measured: true, error: null });
    }
    const after = await d.store.events(MINT);
    expect(after.filter((e) => e.kind === "FEES_RECEIVED")).toHaveLength(1);
    expect(after.filter((e) => e.kind === "IMPACT_OBSERVED")).toHaveLength(3);
    expect(after.some((e) => e.kind === "CYCLE_OPENED")).toBe(true);
    expect(after.some((e) => e.kind === "BUYBACK_FILLED")).toBe(true);
    // The pool is not PumpSwap's (this is the simulation's): nothing is deposited into it.
    expect(last.waiting.map((w) => w.code)).toContain("POOL_NOT_VERIFIED");
    expect(after.some((e) => e.kind === "LP_SWAPPED" || e.kind === "LIQUIDITY_ADDED")).toBe(false);
    // The site reads both the old tables and the dam's own: the deposit is shown once, not twice.
    const reader = createReader(new CompositeDamStore(d.store, d.source as LegacyDamSource), { executionEnabled: true });
    expect((await reader.detail(MINT))!.received).toBe((80n * SOL).toString());

    // The deposit becomes final: it is booked then, once.
    await t.db.feeDeposit.updateMany({ where: { signature: "PAYOUT-2" }, data: { commitment: "FINALIZED" } });
    expect((await runDamTick(d))[0]).toMatchObject({ feesBooked: 1 });
  });

  it("signs nothing while execution is off or blocked, and still books and measures", async () => {
    const campaign = await seed();
    await t.db.feeDeposit.create({ data: { campaignId: campaign.id, signature: "PAYOUT-1", source: "VERIFIED_CREATOR_FEE", amountLamports: 80n * SOL, slot: 1n, commitment: "FINALIZED" } });
    for (const over of [{ executionEnabled: false }, { executionBlocks: async () => ["GLOBAL_PAUSE"] }]) {
      await t.db.$executeRawUnsafe('TRUNCATE "DamEvent", "DamJob", "DamConfig", "DamLock"');
      const chain = simChain();
      const d = deps(chain, over);
      const [report] = await runDamTick(d);
      expect(report).toMatchObject({ feesBooked: 1, measured: true, error: null });
      // Enough measurements for a cycle to open: the accounting runs, and still nothing is signed.
      for (let pass = 0; pass < 3; pass++) {
        chain.setTime(chain.nowMs() + 61_000);
        expect((await runDamTick(d))[0]).toMatchObject({ error: null });
      }
      const events = await d.store.events(MINT);
      expect(events.filter((e) => e.kind === "IMPACT_OBSERVED").length).toBeGreaterThanOrEqual(3);
      expect(events.some((e) => e.kind === "BUYBACK_FILLED" || e.kind === "LP_SWAPPED")).toBe(false);
      expect((await d.store.jobs(MINT)).every((job) => job.signature === null)).toBe(true);
    }
  });

  it("leaves alone a coin that is not registered, is paired with another token, or has run Igloo rounds", async () => {
    const chain = simChain();
    expect((await runDamTick(deps(chain)))[0]).toMatchObject({ skipped: "not registered with a vault" });
    const campaign = await seed();
    expect((await runDamTick(deps(chain, { vaultOf: async (mint) => ({ campaignId: "c", keyId: "k", address: "V", mint, tokenProgram: "T", decimals: 6, quoteMint: "USDC" }) })))[0]!.skipped).toContain("paired with another token");
    await t.db.distributionRound.create({ data: { campaignId: campaign.id, number: 1, status: "COMPLETED", trigger: "TEST", availableLamports: SOL, budgetLamports: SOL, selectionAlgorithm: "igloo-seal-v1" } });
    const d = deps(chain);
    expect((await runDamTick(d))[0]!.skipped).toContain("stays on the Igloo engine");
    expect(await d.store.getConfig(MINT)).toBeNull();
    expect(await runDamTick(deps(chain, { mints: new Set() }))).toEqual([]);
  });

  it("keeps the Igloo round runner off a coin that is on the DAM engine", async () => {
    const campaign = await seed();
    const ctx = { db: t.db, damMints: new Set([MINT]), executionBlocks: async () => [], now: () => new Date(NOW) } as unknown as EngineContext;
    expect(await runCampaignRound(ctx, campaign.id, { jobId: "job-1", trigger: "SCHEDULE" })).toEqual({ outcome: "SKIPPED", reason: "this coin is run by the DAM engine" });
    // Nothing was locked or started for it.
    expect(await t.db.distributionRound.count({ where: { campaignId: campaign.id } })).toBe(0);
  });

  it("keeps prepared transactions in PostgreSQL by step and by signature", async () => {
    const store = new PgPreparedStore(t.db);
    const tx = { key: "buy:1:BUY:0", signature: "sig-1", raw: "AAAA", lastValidBlockHeight: 10, expiresAtMs: NOW, kind: "BUY" as const, mint: MINT, vault: "V", lpMint: null, pool: null };
    await store.put(tx);
    expect(await store.get("buy:1:BUY:0")).toEqual(tx);
    expect(await store.bySignature("sig-1")).toEqual(tx);
    await store.put({ ...tx, signature: "sig-2" });
    expect(await store.bySignature("sig-1")).toBeNull();
    expect((await store.get("buy:1:BUY:0"))!.signature).toBe("sig-2");
  });
});
