import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createBurnCheckedInstruction, createCloseAccountInstruction, createSyncNativeInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AMM_DEPOSIT_DISCRIMINATOR } from "@holderflow/security";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { PUMP_AMM_PROGRAM } from "./constants";
import { pumpSdk, pumpSwapSdk } from "./pumpSdk";
import type { AccountData, ChainReader } from "./reader";
import { MAX_PAIR_TX_COST_LAMPORTS, SigningCore, type SigningAuditEntry, type SigningIntent } from "./signer";
import { MemoryKeyStore, MemorySpendLog } from "./testing";

/**
 * The signer's decisions about liquidity: a deposit into the coin's own pool and the burn of
 * that pool's LP tokens. The chain's answers are under the test's control (what the vault holds
 * before, and what the simulated transaction leaves it with); PumpSwap itself is not run.
 */
const SOL = 1_000_000_000n;
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const COIN = Keypair.generate().publicKey;
const LP_DECIMALS = 6;

const tokenAccount = (amount: bigint, program = TOKEN_PROGRAM_ID): AccountData => {
  const data = Buffer.alloc(165);
  data.writeBigUInt64LE(amount, 64);
  return { owner: program, lamports: 2_039_280n, data, executable: false };
};
const mintAccount = (decimals: number, program: PublicKey): AccountData => {
  const data = Buffer.alloc(82);
  data[44] = decimals;
  return { owner: program, lamports: 1_461_600n, data, executable: false };
};

interface Holdings {
  lamports: bigint;
  coin: bigint;
  lp: bigint;
  quote: bigint;
}

async function setup(quoteMint: PublicKey, before: Holdings, after: Holdings, options: { poolExists?: boolean; perTransaction?: bigint } = {}) {
  const pool = pumpSdk.canonicalPumpPoolPdaWithQuote(COIN, quoteMint);
  const lpMint = pumpSwapSdk.lpMintPda(pool);
  const keys = new MemoryKeyStore();
  const audit: SigningAuditEntry[] = [];
  const holder = { vault: null as PublicKey | null };
  const ata = (mint: PublicKey, program = TOKEN_PROGRAM_ID) => getAssociatedTokenAddressSync(mint, holder.vault!, true, program);
  const state = (h: Holdings) => (address: PublicKey): AccountData | null => {
    if (address.equals(holder.vault!)) return { owner: SystemProgram.programId, lamports: h.lamports, data: Buffer.alloc(0), executable: false };
    if (address.equals(ata(COIN))) return tokenAccount(h.coin);
    if (address.equals(ata(lpMint, TOKEN_2022_PROGRAM_ID))) return tokenAccount(h.lp, TOKEN_2022_PROGRAM_ID);
    if (address.equals(ata(quoteMint))) return tokenAccount(h.quote);
    if (address.equals(pool)) return options.poolExists === false ? null : { owner: PUMP_AMM_PROGRAM, lamports: 1n, data: Buffer.alloc(300), executable: false };
    if (address.equals(lpMint)) return mintAccount(LP_DECIMALS, TOKEN_2022_PROGRAM_ID);
    return null;
  };
  const reader = {
    getAddressLookupTables: async () => [],
    getBalance: async () => before.lamports,
    getAccount: async (address: PublicKey) => state(before)(address),
    getMultipleAccounts: async (addresses: PublicKey[]) => addresses.map(state(before)),
    simulate: async (_tx: unknown, watch: PublicKey[]) => ({ err: null, logs: [], unitsConsumed: 1, accounts: watch.map(state(after)) }),
  } as unknown as ChainReader;
  const signer = new SigningCore({
    reader,
    keys,
    spendLog: new MemorySpendLog(),
    limits: { maxLamportsPerTransaction: options.perTransaction ?? 100n * SOL, maxLamportsPerDay: null, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, allowedVenuePrograms: new Set<string>() },
    killSwitch: () => false,
    audit: (entry) => void audit.push(entry),
    refundsDisabled: true,
    transfersDisabled: true,
  });
  const { keyId, address } = await signer.createVault("dam", Keypair.generate().publicKey.toBase58());
  holder.vault = new PublicKey(address);
  const vault = holder.vault;
  const tx = (instructions: TransactionInstruction[]) =>
    Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: vault, recentBlockhash: "11111111111111111111111111111111", instructions }).compileToV0Message()).serialize()).toString("base64");

  const deposit = (target: PublicKey = pool): TransactionInstruction => {
    const data = Buffer.alloc(32);
    Buffer.from(AMM_DEPOSIT_DISCRIMINATOR).copy(data);
    const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
    return new TransactionInstruction({
      programId: PUMP_AMM_PROGRAM,
      keys: [meta(target, true), meta(Keypair.generate().publicKey), meta(vault, true, true), meta(COIN), meta(quoteMint), meta(lpMint, true), meta(ata(COIN), true), meta(ata(quoteMint), true), meta(ata(lpMint, TOKEN_2022_PROGRAM_ID), true)],
      data,
    });
  };
  const openLp = createAssociatedTokenAccountIdempotentInstruction(vault, ata(lpMint, TOKEN_2022_PROGRAM_ID), vault, lpMint, TOKEN_2022_PROGRAM_ID);
  const depositTx = (target?: PublicKey) =>
    quoteMint.equals(NATIVE_MINT)
      ? tx([createAssociatedTokenAccountIdempotentInstruction(vault, ata(NATIVE_MINT), vault, NATIVE_MINT), SystemProgram.transfer({ fromPubkey: vault, toPubkey: ata(NATIVE_MINT), lamports: 26n * SOL }), createSyncNativeInstruction(ata(NATIVE_MINT)), openLp, deposit(target), createCloseAccountInstruction(ata(NATIVE_MINT), vault, vault)])
      : tx([openLp, deposit(target)]);
  const burnTx = (amount: bigint, mint: PublicKey = lpMint, program = TOKEN_2022_PROGRAM_ID, decimals = LP_DECIMALS) => tx([createBurnCheckedInstruction(ata(mint, program), mint, vault, amount, decimals, [], program)]);
  const depositIntent = (over: Partial<Extract<SigningIntent, { kind: "LP_DEPOSIT" }>> = {}): SigningIntent => ({
    kind: "LP_DEPOSIT", campaignId: "c1", roundId: "lp-1", mint: COIN.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), poolQuoteMint: quoteMint.toBase58(), poolQuoteTokenProgram: TOKEN_PROGRAM_ID.toBase58(), maxBaseIn: "1000000", maxQuoteIn: (26n * SOL).toString(), minLpOut: "500", ...over,
  });
  const burnIntent = (amount: bigint): SigningIntent => ({ kind: "LP_BURN", campaignId: "c1", roundId: "lp-1", mint: COIN.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), poolQuoteMint: quoteMint.toBase58(), amount: amount.toString() });
  const sign = (intent: SigningIntent, transaction: string) => signer.sign({ keyId, transaction, intent });
  return { signer, sign, depositTx, burnTx, depositIntent, burnIntent, audit, pool, lpMint };
}

const held: Holdings = { lamports: 30n * SOL, coin: 1_000_000n, lp: 0n, quote: 0n };

describe("liquidity deposit", () => {
  it("is signed when the coin and SOL stay inside the ceilings and the LP tokens arrive", async () => {
    const t = await setup(NATIVE_MINT, held, { lamports: 4n * SOL - 3_000_000n, coin: 10n, lp: 520n, quote: 0n });
    expect(await t.signer.supports("liquidity")).toBe(true);
    await expect(t.sign(t.depositIntent(), t.depositTx())).resolves.toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
    expect(t.audit.at(-1)).toMatchObject({ outcome: "SIGNED", kind: "LP_DEPOSIT" });
  });

  it("is refused when fewer LP tokens arrive than declared", async () => {
    const t = await setup(NATIVE_MINT, held, { lamports: 4n * SOL, coin: 0n, lp: 499n, quote: 0n });
    await expect(t.sign(t.depositIntent(), t.depositTx())).rejects.toThrow("fewer LP tokens");
  });

  it("is refused when more of the coin or more SOL leaves than declared", async () => {
    const coin = await setup(NATIVE_MINT, { ...held, coin: 2_000_000n }, { lamports: 4n * SOL, coin: 0n, lp: 520n, quote: 0n });
    await expect(coin.sign(coin.depositIntent(), coin.depositTx())).rejects.toThrow("more of the coin");
    const sol = await setup(NATIVE_MINT, held, { lamports: 4n * SOL - MAX_PAIR_TX_COST_LAMPORTS - 1n, coin: 0n, lp: 520n, quote: 0n });
    await expect(sol.sign(sol.depositIntent(), sol.depositTx())).rejects.toThrow("more SOL");
  });

  it("is refused into any pool but the coin's own, and when the coin has no pool", async () => {
    const t = await setup(NATIVE_MINT, held, { lamports: 4n * SOL, coin: 0n, lp: 520n, quote: 0n });
    await expect(t.sign(t.depositIntent(), t.depositTx(Keypair.generate().publicKey))).rejects.toThrow("OTHER_POOL");
    const none = await setup(NATIVE_MINT, held, { lamports: 4n * SOL, coin: 0n, lp: 520n, quote: 0n }, { poolExists: false });
    await expect(none.sign(none.depositIntent(), none.depositTx())).rejects.toThrow("no pool of its own");
    expect(none.audit.at(-1)).toMatchObject({ outcome: "REJECTED" });
  });

  it("respects the signer's per-transaction limit", async () => {
    const t = await setup(NATIVE_MINT, held, { lamports: 4n * SOL, coin: 0n, lp: 520n, quote: 0n }, { perTransaction: 2n * SOL });
    await expect(t.sign(t.depositIntent(), t.depositTx())).rejects.toThrow("per-transaction limit");
  });

  it("in a pair pool bounds the pair token and lets SOL pay only fees and rent", async () => {
    const before: Holdings = { lamports: SOL, coin: 1_000_000n, lp: 0n, quote: 5_000_000n };
    const ok = await setup(USDC, before, { lamports: SOL - 3_000_000n, coin: 0n, lp: 520n, quote: 1_000_000n });
    await expect(ok.sign(ok.depositIntent({ maxQuoteIn: "4000000" }), ok.depositTx())).resolves.toBeTypeOf("string");
    const tooMuch = await setup(USDC, before, { lamports: SOL - 3_000_000n, coin: 0n, lp: 520n, quote: 0n });
    await expect(tooMuch.sign(tooMuch.depositIntent({ maxQuoteIn: "4000000" }), tooMuch.depositTx())).rejects.toThrow("more of the quote token");
    const drains = await setup(USDC, before, { lamports: SOL / 2n, coin: 0n, lp: 520n, quote: 1_000_000n });
    await expect(drains.sign(drains.depositIntent({ maxQuoteIn: "4000000" }), drains.depositTx())).rejects.toThrow("more SOL than fees");
  });

  it("cannot be used to sign a burn or anything else", async () => {
    const t = await setup(NATIVE_MINT, held, { lamports: 4n * SOL, coin: 0n, lp: 520n, quote: 0n });
    await expect(t.sign(t.depositIntent(), t.burnTx(100n))).rejects.toThrow("DEPOSIT_COUNT");
  });
});

describe("LP burn", () => {
  const before: Holdings = { lamports: SOL, coin: 77n, lp: 520n, quote: 0n };

  it("is signed when exactly the declared LP tokens are destroyed and nothing else moves", async () => {
    const t = await setup(NATIVE_MINT, before, { lamports: SOL - 5_000n, coin: 77n, lp: 0n, quote: 0n });
    await expect(t.sign(t.burnIntent(520n), t.burnTx(520n))).resolves.toBeTypeOf("string");
    expect(t.audit.at(-1)).toMatchObject({ outcome: "SIGNED", kind: "LP_BURN" });
  });

  it("is refused when the amount differs, when the coin moves, or when it costs more than a fee", async () => {
    const differs = await setup(NATIVE_MINT, before, { lamports: SOL - 5_000n, coin: 77n, lp: 20n, quote: 0n });
    await expect(differs.sign(differs.burnIntent(520n), differs.burnTx(520n))).rejects.toThrow("does not equal the declared burn");
    const wrongAmount = await setup(NATIVE_MINT, before, { lamports: SOL - 5_000n, coin: 77n, lp: 0n, quote: 0n });
    await expect(wrongAmount.sign(wrongAmount.burnIntent(520n), wrongAmount.burnTx(519n))).rejects.toThrow("BURN_AMOUNT");
    const coinMoves = await setup(NATIVE_MINT, before, { lamports: SOL - 5_000n, coin: 0n, lp: 0n, quote: 0n });
    await expect(coinMoves.sign(coinMoves.burnIntent(520n), coinMoves.burnTx(520n))).rejects.toThrow("must not move the vault's coin");
    const costly = await setup(NATIVE_MINT, before, { lamports: SOL / 2n, coin: 77n, lp: 0n, quote: 0n });
    await expect(costly.sign(costly.burnIntent(520n), costly.burnTx(520n))).rejects.toThrow("more than a network fee");
  });

  it("only burns the LP token of the coin's own pool", async () => {
    const t = await setup(NATIVE_MINT, before, { lamports: SOL - 5_000n, coin: 0n, lp: 520n, quote: 0n });
    // A burn of the coin itself, asked for as an LP burn.
    await expect(t.sign(t.burnIntent(77n), t.burnTx(77n, COIN, TOKEN_PROGRAM_ID, 6))).rejects.toThrow(/PROGRAM_NOT_ALLOWED|BURN_/);
  });
});
