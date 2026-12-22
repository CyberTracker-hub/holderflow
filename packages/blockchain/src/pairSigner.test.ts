import { NATIVE_MINT, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_PAIR_VENUE_PROGRAMS, DEFAULT_VENUE_PROGRAMS, PROGRAM_IDS, PUMP_AMM_PROGRAM, PUMP_PROGRAM } from "./constants";
import type { AccountData, ChainReader } from "./reader";
import { MAX_PAIR_TX_COST_LAMPORTS, SIGNER_FEATURES, SigningCore, type SigningAuditEntry, type SigningIntent } from "./signer";
import { MemoryKeyStore, MemorySpendLog } from "./testing";

/**
 * The signer's decisions about pair-token transactions, with the chain's answers under the
 * test's control: what the vault holds before, and what the simulated transaction leaves it
 * with. (The instruction rules have their own tests; here it is the measured effect that counts.)
 */
const SOL = 1_000_000_000n;
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const VENUE = Keypair.generate().publicKey;
const COIN = Keypair.generate().publicKey;

const tokenAccount = (amount: bigint): AccountData => {
  const data = Buffer.alloc(165);
  data.writeBigUInt64LE(amount, 64);
  return { owner: TOKEN_PROGRAM_ID, lamports: 2_039_280n, data, executable: false };
};

interface State {
  lamports: bigint;
  coin: bigint;
  quote: bigint;
}

async function setup(before: State, after: State, production: { venue: PublicKey } | null = null) {
  // `production`: the lists a production signer starts with, and a trade in the named program.
  const venue = production?.venue ?? VENUE;
  const keys = new MemoryKeyStore();
  const audit: SigningAuditEntry[] = [];
  const holder = { vault: null as PublicKey | null };
  const ata = (mint: PublicKey) => getAssociatedTokenAddressSync(mint, holder.vault!, true, TOKEN_PROGRAM_ID);
  const reader = {
    getAddressLookupTables: async () => [],
    getBalance: async () => before.lamports,
    getAccount: async (address: PublicKey) => (address.equals(ata(COIN)) ? tokenAccount(before.coin) : address.equals(ata(USDC)) ? tokenAccount(before.quote) : null),
    simulate: async (_tx: unknown, watch: PublicKey[]) => ({
      err: null,
      logs: [],
      unitsConsumed: 1,
      accounts: watch.map((address) => (address.equals(holder.vault!) ? { owner: SystemProgram.programId, lamports: after.lamports, data: Buffer.alloc(0), executable: false } : address.equals(ata(COIN)) ? tokenAccount(after.coin) : address.equals(ata(USDC)) ? tokenAccount(after.quote) : null)),
    }),
  } as unknown as ChainReader;
  const signer = new SigningCore({
    reader,
    keys,
    spendLog: new MemorySpendLog(),
    limits: { maxLamportsPerTransaction: 2n * SOL, maxLamportsPerDay: null, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, ...(production ? { allowedVenuePrograms: new Set(DEFAULT_VENUE_PROGRAMS), allowedPairVenuePrograms: new Set(DEFAULT_PAIR_VENUE_PROGRAMS) } : { allowedVenuePrograms: new Set([VENUE.toBase58()]) }) },
    killSwitch: () => false,
    audit: (entry) => void audit.push(entry),
    refundsDisabled: true,
    transfersDisabled: true,
  });
  const { keyId, address } = await signer.createVault("campaign", Keypair.generate().publicKey.toBase58());
  holder.vault = new PublicKey(address);
  const vault = holder.vault;
  const trade = new TransactionInstruction({ programId: venue, keys: [{ pubkey: vault, isSigner: true, isWritable: true }, { pubkey: ata(USDC), isSigner: false, isWritable: true }, { pubkey: ata(COIN), isSigner: false, isWritable: true }], data: Buffer.from([7]) });
  const tx = (instructions: TransactionInstruction[]) =>
    Buffer.from(new VersionedTransaction(new TransactionMessage({ payerKey: vault, recentBlockhash: "11111111111111111111111111111111", instructions }).compileToV0Message()).serialize()).toString("base64");
  const buyTx = tx([createAssociatedTokenAccountIdempotentInstruction(vault, ata(COIN), vault, COIN), trade]);
  const convertTx = tx([createAssociatedTokenAccountIdempotentInstruction(vault, ata(NATIVE_MINT), vault, NATIVE_MINT), trade, createCloseAccountInstruction(ata(NATIVE_MINT), vault, vault)]);
  const sign = (intent: SigningIntent, transaction: string) => signer.sign({ keyId, transaction, intent });
  return { signer, sign, buyTx, convertTx, audit, vault, reader, keys, keyId };
}

const base = { campaignId: "c1", mint: COIN.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), quoteMint: USDC.toBase58(), quoteTokenProgram: TOKEN_PROGRAM_ID.toBase58(), venuePrograms: [VENUE.toBase58()] };
const buy = (over: Partial<Extract<SigningIntent, { kind: "QUOTE_SWAP" }>> = {}): SigningIntent => ({ kind: "QUOTE_SWAP", roundId: "r1", maxQuoteOut: "10000000", minTokensIn: "500", ...base, ...over });
const convert = (over: Partial<Extract<SigningIntent, { kind: "QUOTE_CONVERT" }>> = {}): SigningIntent => ({ kind: "QUOTE_CONVERT", maxQuoteOut: "10000000", minLamportsIn: "40000000", ...base, ...over });

describe("buying the coin with its pair token", () => {
  it("signs when the pair token spent is within budget, the coin arrives, and SOL only pays fees and rent", async () => {
    const t = await setup({ lamports: SOL, coin: 0n, quote: 10_000_000n }, { lamports: SOL - 2_100_000n, coin: 1_000n, quote: 0n });
    expect(await t.sign(buy(), t.buyTx)).toMatch(/^[1-9A-HJ-NP-Za-km-z]{60,90}$/);
    expect(t.audit.at(-1)).toMatchObject({ kind: "QUOTE_SWAP", outcome: "SIGNED" });
    expect(SIGNER_FEATURES).toContain("pair-tokens");
  });

  it("refuses when more of the pair token leaves than the budget, too few coins arrive, or SOL leaves beyond fees and rent", async () => {
    const over = await setup({ lamports: SOL, coin: 0n, quote: 20_000_000n }, { lamports: SOL - 5_000n, coin: 1_000n, quote: 9_999_999n });
    await expect(over.sign(buy(), over.buyTx)).rejects.toThrow(/more of the pair token than the round budget/);
    const few = await setup({ lamports: SOL, coin: 0n, quote: 10_000_000n }, { lamports: SOL - 5_000n, coin: 499n, quote: 0n });
    await expect(few.sign(buy(), few.buyTx)).rejects.toThrow(/fewer tokens than the enforced minimum/);
    const drained = await setup({ lamports: SOL, coin: 0n, quote: 10_000_000n }, { lamports: SOL - MAX_PAIR_TX_COST_LAMPORTS, coin: 1_000n, quote: 0n });
    await expect(drained.sign(buy(), drained.buyTx)).rejects.toThrow(/more SOL than fees and account rent/);
    expect(drained.audit.at(-1)).toMatchObject({ outcome: "REJECTED" });
  });

  it("refuses a venue the signer was not configured with, the coin or SOL as pair token, and a purchase that unwraps SOL", async () => {
    const t = await setup({ lamports: SOL, coin: 0n, quote: 10_000_000n }, { lamports: SOL, coin: 1_000n, quote: 0n });
    await expect(t.sign(buy({ venuePrograms: [Keypair.generate().publicKey.toBase58()] }), t.buyTx)).rejects.toThrow(/venue program not approved/);
    await expect(t.sign(buy({ quoteMint: COIN.toBase58() }), t.buyTx)).rejects.toThrow(/cannot be the campaign's own coin/);
    await expect(t.sign(buy({ quoteMint: NATIVE_MINT.toBase58() }), t.buyTx)).rejects.toThrow(/paired with SOL uses the ordinary purchase/);
    await expect(t.sign(buy(), t.convertTx)).rejects.toThrow();
  });
});

describe("the venues a production signer starts with", () => {
  const before = { lamports: SOL, coin: 0n, quote: 10_000_000n };
  const after = { lamports: SOL - 5_000n, coin: 1_000n, quote: 0n };

  it("signs a pair purchase on Pump.fun's curve and in its pool program, the two places a paired coin is bought", async () => {
    for (const venue of [PUMP_PROGRAM, PUMP_AMM_PROGRAM]) {
      const t = await setup(before, after, { venue });
      await t.sign(buy({ venuePrograms: [venue.toBase58()] }), t.buyTx);
      expect(t.audit.at(-1)).toMatchObject({ kind: "QUOTE_SWAP", outcome: "SIGNED" });
    }
  });

  it("refuses a pair purchase anywhere else, and does not add the pool program to what a SOL purchase may name", async () => {
    const elsewhere = Keypair.generate().publicKey;
    const t = await setup(before, after, { venue: elsewhere });
    await expect(t.sign(buy({ venuePrograms: [elsewhere.toBase58()] }), t.buyTx)).rejects.toThrow(/venue program not approved/);
    expect(DEFAULT_VENUE_PROGRAMS).toEqual([PROGRAM_IDS.PUMP, PROGRAM_IDS.JUPITER_V6]);
    expect(DEFAULT_PAIR_VENUE_PROGRAMS).toEqual([PROGRAM_IDS.PUMP, PROGRAM_IDS.PUMP_AMM, PROGRAM_IDS.JUPITER_V6]);
  });

  it("without the pair list, the pool program is refused: the gap this list closes", async () => {
    const t = await setup(before, after, { venue: PUMP_AMM_PROGRAM });
    const narrow = new SigningCore({ reader: t.reader, keys: t.keys, spendLog: new MemorySpendLog(), limits: { maxLamportsPerTransaction: 2n * SOL, maxLamportsPerDay: null, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, allowedVenuePrograms: new Set(DEFAULT_VENUE_PROGRAMS) }, killSwitch: () => false, audit: () => {}, refundsDisabled: true, transfersDisabled: true });
    await expect(narrow.sign({ keyId: t.keyId, transaction: t.buyTx, intent: buy({ venuePrograms: [PROGRAM_IDS.PUMP_AMM] }) })).rejects.toThrow(/venue program not approved by the signer/);
  });
});

describe("exchanging a pair token for SOL", () => {
  it("signs when the vault gains at least the minimum SOL and its own coin is untouched", async () => {
    const t = await setup({ lamports: 10_000_000n, coin: 777n, quote: 10_000_000n }, { lamports: 60_000_000n, coin: 777n, quote: 0n });
    expect(await t.sign(convert(), t.convertTx)).toMatch(/^[1-9A-HJ-NP-Za-km-z]{60,90}$/);
    expect(t.audit.at(-1)).toMatchObject({ kind: "QUOTE_CONVERT", outcome: "SIGNED", roundId: null });
  });

  it("can never be used to sell the campaign's own coin", async () => {
    // The coin balance falls in the simulated result: refused, whatever else the transaction does.
    const t = await setup({ lamports: 10_000_000n, coin: 777n, quote: 10_000_000n }, { lamports: 60_000_000n, coin: 0n, quote: 10_000_000n });
    await expect(t.sign(convert(), t.convertTx)).rejects.toThrow(/must not move the vault's own coin/);
    // And naming the coin as the "pair token" is refused before anything is simulated.
    await expect(t.sign(convert({ quoteMint: COIN.toBase58() }), t.convertTx)).rejects.toThrow(/cannot be the campaign's own coin/);
  });

  it("refuses when too little SOL arrives or more of the pair token leaves than was asked for", async () => {
    const little = await setup({ lamports: 10_000_000n, coin: 0n, quote: 10_000_000n }, { lamports: 50_000_000n, coin: 0n, quote: 0n });
    // Gains 40,000,000 before the 5,000 network fee: 5,000 short of the minimum.
    await expect(little.sign(convert(), little.convertTx)).rejects.toThrow(/less SOL than the enforced minimum/);
    const more = await setup({ lamports: 10_000_000n, coin: 0n, quote: 30_000_000n }, { lamports: 90_000_000n, coin: 0n, quote: 19_999_999n });
    await expect(more.sign(convert(), more.convertTx)).rejects.toThrow(/converts more of the pair token than was asked for/);
  });
});

describe("collecting fees paid in a pair token", () => {
  // The instruction rules for fee collection are tested with Pump.fun's real instructions elsewhere; here only the limits that differ.
  it("is declared with the pair token, so the request is checked against the right account", async () => {
    const t = await setup({ lamports: SOL, coin: 0n, quote: 0n }, { lamports: SOL, coin: 0n, quote: 5n });
    // A purchase transaction is not a fee collection: refused by the instruction rules, and audited.
    await expect(t.sign({ kind: "COLLECT_FEES", campaignId: "c1", mint: COIN.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58(), quoteMint: USDC.toBase58(), quoteTokenProgram: TOKEN_PROGRAM_ID.toBase58() }, t.buyTx)).rejects.toThrow();
    expect(t.audit.at(-1)).toMatchObject({ kind: "COLLECT_FEES", outcome: "REJECTED" });
  });
});
