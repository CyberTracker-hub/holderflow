import { assertNoViolations, validateLpDepositInstructions } from "@holderflow/security";
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";
import { PUMP_AMM_PROGRAM } from "./constants";
import { pumpSdk, pumpSwapSdk } from "./pumpSdk";

const { OnlinePumpAmmSdk, PUMP_AMM_SDK, lpMintPda } = pumpSwapSdk;

/**
 * A coin's own PumpSwap pool, read from the chain: who it is and what it holds. Everything a
 * caller needs to check that it is the right pool before putting anything into it.
 */
export interface CoinPool {
  address: PublicKey;
  /** The program that owns the pool account. */
  program: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  baseDecimals: number;
  quoteDecimals: number;
  baseTokenProgram: PublicKey;
  quoteTokenProgram: PublicKey;
  /** Owners of the pool's two token accounts. Both must be the pool itself. */
  baseVaultOwner: PublicKey;
  quoteVaultOwner: PublicKey;
  lpMint: PublicKey;
  lpTokenProgram: PublicKey;
  /** The coin the pool holds. */
  base: bigint;
  /** The quote token that is liquidity: the pool's balance less the fees waiting in it. Deposits and withdrawals draw on this. */
  quoteLiquidity: bigint;
  /** The quote reserve the pool prices trades with: its balance plus its virtual reserve. */
  quotePricing: bigint;
  lpSupply: bigint;
  /** LP, protocol and creator fee of the program's general schedule, in basis points. An estimate: a pool can be on another tier. */
  feeBps: number;
}

const bn = (value: bigint) => new BN(value.toString());
const big = (value: { toString(): string } | null | undefined) => BigInt(value?.toString() ?? "0");
/** Decimals of an SPL mint: byte 44 of its account. */
const mintDecimals = (data: Buffer) => data[44] ?? 0;

/** The coin's own pool on this pair: the canonical pool Pump migrates a coin into. */
export const coinPoolAddress = (mint: PublicKey, quoteMint: PublicKey): PublicKey => pumpSdk.canonicalPumpPoolPdaWithQuote(mint, quoteMint);

/** Reads the coin's pool. Null while the coin has none (it still trades on the bonding curve). */
export async function readCoinPool(connection: Connection, mint: PublicKey, quoteMint: PublicKey): Promise<CoinPool | null> {
  const address = coinPoolAddress(mint, quoteMint);
  const account = await connection.getAccountInfo(address);
  if (!account || !account.owner.equals(PUMP_AMM_PROGRAM)) return null;
  // The reader of the pool is nobody's wallet; the pool's own address stands in for the "user".
  const state = await new OnlinePumpAmmSdk(connection).liquiditySolanaState(address, address);
  const { pool } = state;
  const [baseMintAccount, quoteMintAccount] = await connection.getMultipleAccountsInfo([pool.baseMint, pool.quoteMint]);
  if (!baseMintAccount || !quoteMintAccount) return null;
  const quoteBalance = big(state.poolQuoteTokenAccount.amount);
  const waitingFees = big(pool.protocolFees) + big(pool.creatorFees);
  const { globalConfig } = state;
  return {
    address,
    program: account.owner,
    baseMint: pool.baseMint,
    quoteMint: pool.quoteMint,
    baseDecimals: mintDecimals(baseMintAccount.data),
    quoteDecimals: mintDecimals(quoteMintAccount.data),
    baseTokenProgram: state.baseTokenProgram,
    quoteTokenProgram: state.quoteTokenProgram,
    baseVaultOwner: state.poolBaseTokenAccount.owner,
    quoteVaultOwner: state.poolQuoteTokenAccount.owner,
    lpMint: pool.lpMint,
    lpTokenProgram: TOKEN_2022_PROGRAM_ID,
    base: big(state.poolBaseTokenAccount.amount),
    quoteLiquidity: quoteBalance > waitingFees ? quoteBalance - waitingFees : 0n,
    quotePricing: quoteBalance + big(pool.virtualQuoteReserves),
    lpSupply: big(pool.lpSupply),
    feeBps: Number(big(globalConfig.lpFeeBasisPoints) + big(globalConfig.protocolFeeBasisPoints) + big(globalConfig.coinCreatorFeeBasisPoints)),
  };
}

export interface LpDepositInput {
  mint: PublicKey;
  quoteMint: PublicKey;
  /** The depositor: a dam's vault. */
  vault: PublicKey;
  /** Ceilings: at most this much of the coin and of the quote token may leave the vault. */
  maxBaseIn: bigint;
  maxQuoteIn: bigint;
  slippageBps: number;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

export interface LpDeposit {
  instructions: TransactionInstruction[];
  pool: PublicKey;
  lpMint: PublicKey;
  quoteTokenProgram: PublicKey;
  /** The LP tokens the deposit instruction asks for: it receives exactly these or fails. */
  lpOut: bigint;
  /** What the instruction itself allows the pool to take. Never above the ceilings given. */
  maxBaseIn: bigint;
  maxQuoteIn: bigint;
  /** What the pool is expected to take at the state the deposit was sized on. */
  expectedBaseIn: bigint;
  expectedQuoteIn: bigint;
}

/**
 * Builds a deposit into the coin's own pool with Pump's official SDK, sized on the pool's
 * state right now: the largest deposit for which both sides, with the slippage allowance on
 * top, stay inside the two ceilings. The side that is short decides the size; what is left of
 * the other side simply stays in the vault. The instructions are checked against the same
 * rules the signer applies before they are returned.
 */
export async function buildLpDeposit(connection: Connection, input: LpDepositInput): Promise<LpDeposit> {
  if (input.maxBaseIn <= 0n || input.maxQuoteIn <= 0n) throw new Error("A deposit needs both the coin and the quote token");
  if (input.slippageBps < 0 || input.slippageBps > 1_000) throw new Error("Slippage allowance out of range");
  const address = coinPoolAddress(input.mint, input.quoteMint);
  const state = await new OnlinePumpAmmSdk(connection).liquiditySolanaState(address, input.vault);
  const { pool } = state;
  if (!state.poolAccountInfo.owner.equals(PUMP_AMM_PROGRAM)) throw new Error("The coin has no PumpSwap pool on this pair");
  if (!pool.baseMint.equals(input.mint) || !pool.quoteMint.equals(input.quoteMint)) throw new Error("The pool found is not this coin's pool on this pair");
  if (!pool.lpMint.equals(lpMintPda(address))) throw new Error("The pool names an LP mint that is not its own");
  if (big(pool.lpSupply) <= 0n) throw new Error("The pool has no liquidity to add to");

  const slippage = input.slippageBps / 100;
  const withoutAllowance = (ceiling: bigint) => (ceiling * 10_000n) / BigInt(10_000 + input.slippageBps);
  // Sized on the coin first; when that would need more quote than the ceiling, sized on the quote.
  const byBase = PUMP_AMM_SDK.depositBaseInput(state, bn(withoutAllowance(input.maxBaseIn)), slippage);
  let lpOut = big(byBase.lpToken);
  let maxBaseIn = big(byBase.maxBase);
  let maxQuoteIn = big(byBase.maxQuote);
  let expectedBaseIn = withoutAllowance(input.maxBaseIn);
  let expectedQuoteIn = big(byBase.quote);
  if (maxQuoteIn > input.maxQuoteIn) {
    const byQuote = PUMP_AMM_SDK.depositQuoteInput(state, bn(withoutAllowance(input.maxQuoteIn)), slippage);
    lpOut = big(byQuote.lpToken);
    maxBaseIn = big(byQuote.maxBase);
    maxQuoteIn = big(byQuote.maxQuote);
    expectedBaseIn = big(byQuote.base);
    expectedQuoteIn = withoutAllowance(input.maxQuoteIn);
  }
  if (maxBaseIn > input.maxBaseIn) maxBaseIn = input.maxBaseIn;
  if (maxQuoteIn > input.maxQuoteIn) maxQuoteIn = input.maxQuoteIn;
  if (lpOut <= 0n) throw new Error("The deposit is too small to receive any LP tokens");

  const instructions = await PUMP_AMM_SDK.depositInstructionsInternal(state, bn(lpOut), bn(maxBaseIn), bn(maxQuoteIn));
  assertNoViolations(
    validateLpDepositInstructions(instructions, {
      vault: input.vault,
      mint: input.mint,
      quoteMint: input.quoteMint,
      pool: address,
      lpMint: pool.lpMint,
      ammProgram: PUMP_AMM_PROGRAM,
      maxWrapLamports: input.quoteMint.equals(NATIVE_MINT) ? maxQuoteIn : 0n,
      maxPriorityFeeMicroLamports: input.maxPriorityFeeMicroLamports,
      maxComputeUnits: input.maxComputeUnits,
    }),
  );
  return { instructions, pool: address, lpMint: pool.lpMint, quoteTokenProgram: state.quoteTokenProgram, lpOut, maxBaseIn, maxQuoteIn, expectedBaseIn, expectedQuoteIn };
}

/** The LP mint of a PumpSwap pool: derived from the pool's address, never taken from a request. */
export const pumpSwapLpMint = (pool: PublicKey): PublicKey => lpMintPda(pool);
