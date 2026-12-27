import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createSyncNativeInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { AMM_DEPOSIT_DISCRIMINATOR, readDepositArgs, validateLpDepositInstructions, type LpDepositPolicy } from "./txPolicy";

/**
 * What a liquidity deposit may and may not contain. The deposit instruction here has the layout
 * of PumpSwap's `deposit` (pump_amm IDL); the program itself is not run.
 */
const AMM = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
const vault = Keypair.generate().publicKey;
const coin = Keypair.generate().publicKey;
const usdc = Keypair.generate().publicKey;
const pool = Keypair.generate().publicKey;
const lpMint = Keypair.generate().publicKey;
const other = Keypair.generate().publicKey;
const ata = (mint: PublicKey, owner = vault, program = TOKEN_PROGRAM_ID) => getAssociatedTokenAddressSync(mint, owner, true, program);

function policy(quoteMint: PublicKey, over: Partial<LpDepositPolicy> = {}): LpDepositPolicy {
  return { vault, mint: coin, quoteMint, pool, lpMint, ammProgram: AMM, maxWrapLamports: quoteMint.equals(NATIVE_MINT) ? 5_000_000_000n : 0n, maxPriorityFeeMicroLamports: 200_000n, maxComputeUnits: 400_000, ...over };
}

function args(discriminator: readonly number[], lpOut: bigint, maxBase: bigint, maxQuote: bigint): Buffer {
  const data = Buffer.alloc(32);
  Buffer.from(discriminator).copy(data);
  data.writeBigUInt64LE(lpOut, 8);
  data.writeBigUInt64LE(maxBase, 16);
  data.writeBigUInt64LE(maxQuote, 24);
  return data;
}

function deposit(quoteMint: PublicKey, change: { pool?: PublicKey; user?: PublicKey; lp?: PublicKey; userLp?: PublicKey; userBase?: PublicKey; baseMint?: PublicKey; discriminator?: readonly number[]; lpProgram?: PublicKey } = {}): TransactionInstruction {
  const user = change.user ?? vault;
  const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
  return new TransactionInstruction({
    programId: AMM,
    keys: [
      meta(change.pool ?? pool, true),
      meta(Keypair.generate().publicKey),
      meta(user, true, true),
      meta(change.baseMint ?? coin),
      meta(quoteMint),
      meta(change.lp ?? lpMint, true),
      meta(change.userBase ?? ata(coin), true),
      meta(ata(quoteMint), true),
      meta(change.userLp ?? ata(lpMint, vault, change.lpProgram ?? TOKEN_2022_PROGRAM_ID), true),
      meta(Keypair.generate().publicKey, true),
      meta(Keypair.generate().publicKey, true),
      meta(TOKEN_PROGRAM_ID),
      meta(TOKEN_2022_PROGRAM_ID),
      meta(Keypair.generate().publicKey),
      meta(AMM),
    ],
    data: args(change.discriminator ?? AMM_DEPOSIT_DISCRIMINATOR, 1_000n, 2_000n, 3_000n),
  });
}

const budget = [ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000n })];
const openLp = createAssociatedTokenAccountIdempotentInstruction(vault, ata(lpMint, vault, TOKEN_2022_PROGRAM_ID), vault, lpMint, TOKEN_2022_PROGRAM_ID);
const rules = (violations: Array<{ rule: string }>) => violations.map((v) => v.rule);

function solDeposit(wrap = 3_000n): TransactionInstruction[] {
  return [
    ...budget,
    createAssociatedTokenAccountIdempotentInstruction(vault, ata(NATIVE_MINT), vault, NATIVE_MINT),
    SystemProgram.transfer({ fromPubkey: vault, toPubkey: ata(NATIVE_MINT), lamports: wrap }),
    createSyncNativeInstruction(ata(NATIVE_MINT)),
    openLp,
    deposit(NATIVE_MINT),
    createCloseAccountInstruction(ata(NATIVE_MINT), vault, vault),
  ];
}

describe("liquidity deposit rules", () => {
  it("accepts a deposit into a SOL pool with wrapping, and one into a pair pool without", () => {
    expect(validateLpDepositInstructions(solDeposit(), policy(NATIVE_MINT))).toEqual([]);
    expect(validateLpDepositInstructions([...budget, openLp, deposit(usdc)], policy(usdc))).toEqual([]);
  });

  it("reads the amounts a deposit asks for", () => {
    expect(readDepositArgs(deposit(usdc))).toEqual({ lpOut: 1_000n, maxBaseIn: 2_000n, maxQuoteIn: 3_000n });
    expect(readDepositArgs(deposit(usdc, { discriminator: [183, 18, 70, 156, 148, 109, 161, 34] }))).toBeNull();
  });

  it("refuses any other instruction of the pool program: a withdrawal, a trade", () => {
    const withdraw = deposit(usdc, { discriminator: [183, 18, 70, 156, 148, 109, 161, 34] });
    expect(rules(validateLpDepositInstructions([...budget, withdraw], policy(usdc)))).toEqual(["AMM_INSTRUCTION", "DEPOSIT_COUNT"]);
    const sell = deposit(usdc, { discriminator: [51, 230, 133, 164, 1, 127, 131, 173] });
    expect(rules(validateLpDepositInstructions([...budget, deposit(usdc), sell], policy(usdc)))).toContain("AMM_INSTRUCTION");
  });

  it("refuses a deposit into another pool, for another depositor, or with LP tokens going elsewhere", () => {
    expect(rules(validateLpDepositInstructions([deposit(usdc, { pool: other })], policy(usdc)))).toContain("OTHER_POOL");
    expect(rules(validateLpDepositInstructions([deposit(usdc, { user: other })], policy(usdc)))).toEqual(expect.arrayContaining(["UNEXPECTED_SIGNER", "DEPOSITOR"]));
    expect(rules(validateLpDepositInstructions([deposit(usdc, { userLp: ata(lpMint, other) })], policy(usdc)))).toContain("LP_DESTINATION");
    expect(rules(validateLpDepositInstructions([deposit(usdc, { lp: other })], policy(usdc)))).toContain("LP_MINT");
    expect(rules(validateLpDepositInstructions([deposit(usdc, { userBase: ata(coin, other) })], policy(usdc)))).toContain("DEPOSIT_SOURCE");
    expect(rules(validateLpDepositInstructions([deposit(usdc, { baseMint: other })], policy(usdc)))).toContain("POOL_MINTS");
  });

  it("refuses two deposits, and a transaction with none", () => {
    expect(rules(validateLpDepositInstructions([deposit(usdc), deposit(usdc)], policy(usdc)))).toEqual(["DEPOSIT_COUNT"]);
    expect(rules(validateLpDepositInstructions([...budget], policy(usdc)))).toEqual(["DEPOSIT_COUNT"]);
  });

  it("refuses SOL leaving the vault, wrapping above the ceiling, and wrapping in a pair pool", () => {
    const pay = SystemProgram.transfer({ fromPubkey: vault, toPubkey: other, lamports: 1n });
    expect(rules(validateLpDepositInstructions([pay, ...solDeposit()], policy(NATIVE_MINT)))).toContain("SYSTEM_TRANSFER_DESTINATION");
    expect(rules(validateLpDepositInstructions(solDeposit(6_000_000_000n), policy(NATIVE_MINT)))).toEqual(["WRAP_LIMIT"]);
    const wrap = SystemProgram.transfer({ fromPubkey: vault, toPubkey: ata(NATIVE_MINT), lamports: 1n });
    expect(rules(validateLpDepositInstructions([wrap, deposit(usdc)], policy(usdc)))).toContain("SYSTEM_INSTRUCTION");
  });

  it("refuses token transfers, accounts for others, unknown programs and oversized fees", () => {
    const send = createTransferInstruction(ata(coin), ata(coin, other), vault, 1n);
    expect(rules(validateLpDepositInstructions([send, deposit(usdc)], policy(usdc)))).toContain("TOKEN_INSTRUCTION");
    const forOther = createAssociatedTokenAccountIdempotentInstruction(vault, ata(coin, other), other, coin);
    expect(rules(validateLpDepositInstructions([forOther, deposit(usdc)], policy(usdc)))).toContain("ATA_OWNER");
    const strangeMint = createAssociatedTokenAccountIdempotentInstruction(vault, ata(other), vault, other);
    expect(rules(validateLpDepositInstructions([strangeMint, deposit(usdc)], policy(usdc)))).toContain("ATA_MINT");
    const unknown = new TransactionInstruction({ programId: other, keys: [], data: Buffer.alloc(0) });
    expect(rules(validateLpDepositInstructions([unknown, deposit(usdc)], policy(usdc)))).toContain("PROGRAM_NOT_ALLOWED");
    const greedy = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000_000n });
    expect(rules(validateLpDepositInstructions([greedy, deposit(usdc)], policy(usdc)))).toContain("PRIORITY_FEE_CAP");
    // Closing the wSOL account is only for SOL pools.
    expect(rules(validateLpDepositInstructions([deposit(usdc), createCloseAccountInstruction(ata(NATIVE_MINT), vault, vault)], policy(usdc)))).toContain("TOKEN_INSTRUCTION");
    expect(ASSOCIATED_TOKEN_PROGRAM_ID.equals(forOther.programId)).toBe(true);
  });
});
