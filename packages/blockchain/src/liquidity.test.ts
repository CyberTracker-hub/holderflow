import { readDepositArgs, validateLpDepositInstructions } from "@holderflow/security";
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { describe, expect, it } from "vitest";
import { PUMP_AMM_PROGRAM } from "./constants";
import { buildLpDeposit, coinPoolAddress, readCoinPool } from "./liquidity";
import { pumpSwapSdk } from "./pumpSdk";
import { offlineConnection, type TrimmedAccount } from "./testing/offlineConnection";
import recorded from "./testing/pairedPool.mainnet.json";

/**
 * Liquidity against a real pool: the USDC-paired coin recorded from mainnet on 2026-12-22,
 * replayed without a network. Pump's own SDK builds the deposit; the tests check what this code
 * reads from the pool and that what the SDK builds passes the rules the signer applies. The
 * PumpSwap program itself is not run here: whether a deposit lands is a devnet question.
 */
const COIN = new PublicKey("BcHEaaTCvycPwwsJ9yQTXdHP9X2gCLkznDbZ8VySpump");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const POOL = new PublicKey("AKQyQgEifBBhQmANuKzrRuRGoKSkKBv8NVdccc87FrR8");
const VAULT = new PublicKey("5FEmFhSnrvNFTmgRmKNKW5wcfv1tXVKnYjgEkj2JZEUd");
// Accounts that were not recorded do not exist for these tests (the vault's LP account, for one).
const connection = offlineConnection(recorded.accounts as Record<string, TrimmedAccount | null>, { onMissing: () => undefined });
const limits = { maxPriorityFeeMicroLamports: 100_000n, maxComputeUnits: 400_000 };

describe("the coin's own pool (recorded mainnet state)", () => {
  it("is found from the two mints and read with its identity and its balances", async () => {
    expect(coinPoolAddress(COIN, USDC).equals(POOL)).toBe(true);
    const pool = (await readCoinPool(connection, COIN, USDC))!;
    expect(pool.address.equals(POOL)).toBe(true);
    expect(pool.program.equals(PUMP_AMM_PROGRAM)).toBe(true);
    expect(pool.baseMint.equals(COIN) && pool.quoteMint.equals(USDC)).toBe(true);
    expect(pool.baseVaultOwner.equals(POOL) && pool.quoteVaultOwner.equals(POOL)).toBe(true);
    expect(pool.lpMint.equals(pumpSwapSdk.lpMintPda(POOL))).toBe(true);
    expect(pool.baseTokenProgram.equals(TOKEN_2022_PROGRAM_ID)).toBe(true);
    expect(pool.quoteTokenProgram.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect([pool.baseDecimals, pool.quoteDecimals]).toEqual([6, 6]);
    expect(pool.base).toBeGreaterThan(0n);
    expect(pool.lpSupply).toBeGreaterThan(0n);
    // Fees waiting in the pool are not liquidity; the pricing reserve is never below the liquidity.
    expect(pool.quoteLiquidity).toBeGreaterThan(0n);
    expect(pool.quotePricing).toBeGreaterThanOrEqual(pool.quoteLiquidity);
    expect(pool.feeBps).toBeGreaterThan(0);
    expect(pool.feeBps).toBeLessThan(500);
  });

  it("is null for a coin that has no pool", async () => {
    expect(await readCoinPool(connection, Keypair.generate().publicKey, USDC)).toBeNull();
  });
});

describe("a deposit built by Pump's SDK", () => {
  it("stays inside both ceilings and passes the signer's rules, whichever side is short", async () => {
    const pool = (await readCoinPool(connection, COIN, USDC))!;
    // In proportion to the pool: 1 USDC and the coin that goes with it.
    const quote = 1_000_000n;
    const base = (quote * pool.base) / pool.quoteLiquidity;
    for (const [maxBaseIn, maxQuoteIn, short] of [[base * 3n, quote, "quote"], [base, quote * 3n, "base"]] as const) {
      const deposit = await buildLpDeposit(connection, { mint: COIN, quoteMint: USDC, vault: VAULT, maxBaseIn, maxQuoteIn, slippageBps: 100, ...limits });
      expect(deposit.pool.equals(POOL)).toBe(true);
      expect(deposit.lpOut).toBeGreaterThan(0n);
      expect(deposit.maxBaseIn).toBeLessThanOrEqual(maxBaseIn);
      expect(deposit.maxQuoteIn).toBeLessThanOrEqual(maxQuoteIn);
      // The short side is used almost entirely; the other side is left over.
      if (short === "quote") expect(deposit.expectedQuoteIn * 100n).toBeGreaterThan(maxQuoteIn * 98n);
      else expect(deposit.expectedBaseIn * 100n).toBeGreaterThan(maxBaseIn * 98n);
      // The instruction asks for exactly what was sized.
      const instruction = deposit.instructions.find((ix) => ix.programId.equals(PUMP_AMM_PROGRAM))!;
      expect(readDepositArgs(instruction)).toEqual({ lpOut: deposit.lpOut, maxBaseIn: deposit.maxBaseIn, maxQuoteIn: deposit.maxQuoteIn });
      expect(instruction.keys[8]!.pubkey.equals(getAssociatedTokenAddressSync(deposit.lpMint, VAULT, true, TOKEN_2022_PROGRAM_ID))).toBe(true);
      // LP tokens are the depositor's share of the pool: never more than in proportion to what goes in.
      expect(deposit.lpOut * pool.base).toBeLessThanOrEqual(deposit.expectedBaseIn * pool.lpSupply + pool.lpSupply);
    }
  });

  it("refuses a deposit with one side missing, and a coin without a pool", async () => {
    await expect(buildLpDeposit(connection, { mint: COIN, quoteMint: USDC, vault: VAULT, maxBaseIn: 0n, maxQuoteIn: 1_000_000n, slippageBps: 100, ...limits })).rejects.toThrow("both the coin and the quote token");
    await expect(buildLpDeposit(connection, { mint: Keypair.generate().publicKey, quoteMint: USDC, vault: VAULT, maxBaseIn: 1n, maxQuoteIn: 1n, slippageBps: 100, ...limits })).rejects.toThrow();
  });

  it("for a SOL pool wraps only what the deposit may take, and that too passes the rules", async () => {
    // The SDK's own builder, given the recorded pool's state with SOL as the quote token.
    const sdk = new pumpSwapSdk.OnlinePumpAmmSdk(connection);
    const state = await sdk.liquiditySolanaState(POOL, VAULT);
    const solState = { ...state, pool: { ...state.pool, quoteMint: NATIVE_MINT }, quoteTokenProgram: TOKEN_PROGRAM_ID, userQuoteTokenAccount: getAssociatedTokenAddressSync(NATIVE_MINT, VAULT, true), userQuoteAccountInfo: null, quoteTransferFee: null };
    const maxQuote = 2_000_000_000n;
    const instructions = await pumpSwapSdk.PUMP_AMM_SDK.depositInstructionsInternal(solState, new BN(1_000), new BN(5_000), new BN(maxQuote.toString()));
    const policy = { vault: VAULT, mint: COIN, quoteMint: NATIVE_MINT, pool: POOL, lpMint: state.pool.lpMint, ammProgram: PUMP_AMM_PROGRAM, maxWrapLamports: maxQuote, ...limits };
    expect(validateLpDepositInstructions(instructions, policy)).toEqual([]);
    // One lamport less than the SDK wraps is refused.
    expect(validateLpDepositInstructions(instructions, { ...policy, maxWrapLamports: maxQuote - 1n }).map((v) => v.rule)).toEqual(["WRAP_LIMIT"]);
  });
});
