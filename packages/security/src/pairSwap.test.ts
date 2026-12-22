import { NATIVE_MINT, TOKEN_PROGRAM_ID, createApproveInstruction, createAssociatedTokenAccountIdempotentInstruction, createAssociatedTokenAccountInstruction, createCloseAccountInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { validatePairSwapInstructions, type PairSwapPolicy } from "./index";

const vault = Keypair.generate().publicKey;
const coin = Keypair.generate().publicKey;
const usdc = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const venue = Keypair.generate().publicKey;
const stranger = Keypair.generate().publicKey;
const feeRecipient = Keypair.generate().publicKey;

const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID);
const open = (mint: PublicKey, owner: PublicKey) => createAssociatedTokenAccountIdempotentInstruction(vault, ata(mint, owner), owner, mint);
/** Stands in for the venue's own instruction: the vault signs, its accounts are named. */
const trade = (program = venue) =>
  new TransactionInstruction({ programId: program, keys: [{ pubkey: vault, isSigner: true, isWritable: true }, { pubkey: ata(usdc, vault), isSigner: false, isWritable: true }, { pubkey: ata(coin, vault), isSigner: false, isWritable: true }], data: Buffer.from([1, 2, 3]) });
const budget = [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 })];

const policy = (direction: "BUY" | "CONVERT", overrides: Partial<PairSwapPolicy> = {}): PairSwapPolicy => ({ vault, mint: coin, quoteMint: usdc, direction, venuePrograms: new Set([venue.toBase58()]), maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 1_400_000, ...overrides });
const rules = (ixs: TransactionInstruction[], p: PairSwapPolicy) => validatePairSwapInstructions(ixs, p).map((v) => v.rule);

describe("buying the coin with its pair token", () => {
  const buy = policy("BUY");

  it("accepts the shape Pump.fun's purchase has: budget, the vault's coin account, the fee recipient's pair-token account, the purchase", () => {
    expect(rules([...budget, open(coin, vault), open(usdc, feeRecipient), trade()], buy)).toEqual([]);
    expect(rules([open(coin, vault), open(usdc, vault), trade()], buy)).toEqual([]);
  });

  it("never lets SOL or tokens leave the vault by a plain transfer", () => {
    expect(rules([SystemProgram.transfer({ fromPubkey: vault, toPubkey: stranger, lamports: 1 }), trade()], buy)).toContain("SYSTEM_INSTRUCTION");
    expect(rules([createTransferCheckedInstruction(ata(usdc, vault), usdc, ata(usdc, stranger), vault, 1n, 6), trade()], buy)).toContain("TOKEN_INSTRUCTION");
    expect(rules([createTransferCheckedInstruction(ata(coin, vault), coin, ata(coin, stranger), vault, 1n, 6), trade()], buy)).toContain("TOKEN_INSTRUCTION");
    expect(rules([createApproveInstruction(ata(usdc, vault), stranger, vault, 1n), trade()], buy)).toContain("TOKEN_INSTRUCTION");
    expect(rules([createCloseAccountInstruction(ata(usdc, vault), stranger, vault), trade()], buy)).toContain("TOKEN_INSTRUCTION");
  });

  it("opens token accounts only for the vault, plus one pair-token account the venue needs", () => {
    // A second account for someone else, an account of the coin for someone else, the creating (non-idempotent) form, an unrelated mint.
    expect(rules([open(usdc, feeRecipient), open(usdc, stranger), trade()], buy)).toContain("ATA_OWNER");
    expect(rules([open(coin, stranger), trade()], buy)).toContain("ATA_OWNER");
    expect(rules([createAssociatedTokenAccountInstruction(vault, ata(usdc, stranger), stranger, usdc), trade()], buy)).toContain("ATA_OWNER");
    expect(rules([open(NATIVE_MINT, vault), trade()], buy)).toContain("ATA_MINT");
    // Somebody else paying for it is not the vault's transaction.
    expect(rules([createAssociatedTokenAccountIdempotentInstruction(stranger, ata(coin, vault), vault, coin), trade()], buy).length).toBeGreaterThan(0);
  });

  it("needs a venue it was told about, and refuses any other program", () => {
    expect(rules([open(coin, vault)], buy)).toContain("NO_VENUE_INSTRUCTION");
    expect(rules([trade(stranger)], buy)).toEqual(expect.arrayContaining(["PROGRAM_NOT_ALLOWED", "NO_VENUE_INSTRUCTION"]));
    expect(rules([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000_000 }), trade()], buy).length).toBeGreaterThan(0);
  });

  it("refuses to treat the coin itself, or SOL, as a pair token", () => {
    expect(rules([trade()], policy("BUY", { quoteMint: coin }))).toContain("QUOTE_IS_COIN");
    expect(rules([trade()], policy("BUY", { quoteMint: NATIVE_MINT }))).toContain("QUOTE_IS_SOL");
    expect(rules([trade()], policy("CONVERT", { quoteMint: coin }))).toContain("QUOTE_IS_COIN");
  });
});

describe("exchanging a pair token for SOL", () => {
  const convert = policy("CONVERT");
  const wsol = ata(NATIVE_MINT, vault);

  it("accepts the exchange and the unwrapping of the vault's own wSOL into the vault", () => {
    expect(rules([...budget, open(NATIVE_MINT, vault), trade(), createCloseAccountInstruction(wsol, vault, vault)], convert)).toEqual([]);
  });

  it("refuses unwrapping to anyone else, accounts for anyone else, and anything to do with the coin's account", () => {
    expect(rules([trade(), createCloseAccountInstruction(wsol, stranger, vault)], convert)).toContain("TOKEN_INSTRUCTION");
    expect(rules([open(usdc, feeRecipient), trade()], convert)).toContain("ATA_OWNER");
    expect(rules([open(coin, vault), trade()], convert)).toContain("ATA_MINT");
    expect(rules([SystemProgram.transfer({ fromPubkey: vault, toPubkey: wsol, lamports: 1 }), trade()], convert)).toContain("SYSTEM_INSTRUCTION");
    // Unwrapping is not part of a purchase.
    expect(rules([trade(), createCloseAccountInstruction(wsol, vault, vault)], policy("BUY"))).toContain("TOKEN_INSTRUCTION");
  });
});
