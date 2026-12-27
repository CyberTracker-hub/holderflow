import { projectBuy, projectDeposit, zapSwapAmount, type PoolReserves } from "./amm";

/**
 * Liquidity is the building: a dam section exists only for LP shares that were deposited by the
 * dam and then verifiably locked for good. This file holds the pure parts: checking that a pool
 * really is the token's pool, sizing the deposit, and deciding what a lock proves.
 */

export interface PoolIdentity {
  address: string;
  /** Program that owns the pool account. */
  program: string;
  baseMint: string;
  quoteMint: string;
  baseDecimals: number;
  quoteDecimals: number;
  baseTokenProgram: string;
  quoteTokenProgram: string;
  /** Owner of the pool's two token accounts. Must be the pool itself. */
  baseVaultOwner: string;
  quoteVaultOwner: string;
  lpMint: string;
}

export interface PoolExpectation {
  mint: string;
  decimals: number;
  quoteMint: string;
  quoteDecimals: number;
  allowedPrograms: string[];
  allowedTokenPrograms: string[];
}

export type PoolProblem = "WRONG_PROGRAM" | "WRONG_BASE_MINT" | "WRONG_QUOTE_MINT" | "WRONG_DECIMALS" | "UNSUPPORTED_TOKEN_PROGRAM" | "WRONG_VAULT_OWNER";

/**
 * A pool is identified by its accounts, never by a ticker: two tokens may share a symbol, and
 * anyone may open a pool against any pair.
 */
export function verifyPool(pool: PoolIdentity, expected: PoolExpectation): { ok: boolean; problems: PoolProblem[] } {
  const problems: PoolProblem[] = [];
  if (!expected.allowedPrograms.includes(pool.program)) problems.push("WRONG_PROGRAM");
  if (pool.baseMint !== expected.mint) problems.push("WRONG_BASE_MINT");
  if (pool.quoteMint !== expected.quoteMint) problems.push("WRONG_QUOTE_MINT");
  if (pool.baseDecimals !== expected.decimals || pool.quoteDecimals !== expected.quoteDecimals) problems.push("WRONG_DECIMALS");
  if (!expected.allowedTokenPrograms.includes(pool.baseTokenProgram) || !expected.allowedTokenPrograms.includes(pool.quoteTokenProgram)) problems.push("UNSUPPORTED_TOKEN_PROGRAM");
  if (pool.baseVaultOwner !== pool.address || pool.quoteVaultOwner !== pool.address) problems.push("WRONG_VAULT_OWNER");
  return { ok: problems.length === 0, problems };
}

export interface LpPlan {
  /** Quote to exchange for the token first. */
  swapQuote: bigint;
  /** Quote kept for the deposit. */
  keepQuote: bigint;
  /** Tokens the exchange is expected to return (plus any the dam already holds for this deposit). */
  expectedBase: bigint;
  minBaseFromSwap: bigint;
  /** The deposit as the pool will take it after the exchange. */
  lpOut: bigint;
  minLpOut: bigint;
  maxBaseIn: bigint;
  maxQuoteIn: bigint;
  /** What the deposit is expected to leave unused. Stays in the dam's liquidity budget. */
  expectedBaseLeft: bigint;
  expectedQuoteLeft: bigint;
}

const BPS = 10_000n;

/**
 * Sizes the exchange and the deposit for a quote budget from the pool's current reserves.
 * `heldBase` are tokens already bought for liquidity by an earlier attempt of the same job
 * (an exchange that landed before a deposit failed): they are used first.
 */
export function planLpDeposit(input: { pool: PoolReserves; budgetQuote: bigint; heldBase?: bigint; slippageBps: number }): LpPlan {
  const heldBase = input.heldBase ?? 0n;
  if (input.budgetQuote <= 0n) throw new Error("Nothing to deposit");
  const slip = BigInt(input.slippageBps);

  // Tokens already held reduce how much has to be exchanged: only the quote that those tokens cannot pair with is zapped.
  const pairedQuote = heldBase > 0n ? (heldBase * input.pool.quote) / input.pool.base : 0n;
  const zapBudget = input.budgetQuote > pairedQuote ? input.budgetQuote - pairedQuote : 0n;
  const swapQuote = zapBudget > 0n ? zapSwapAmount(input.pool, zapBudget) : 0n;
  const swap = swapQuote > 0n ? projectBuy(input.pool, swapQuote) : null;
  const poolAfterSwap = swap ? swap.after : input.pool;
  const expectedBase = heldBase + (swap ? swap.out : 0n);
  const keepQuote = input.budgetQuote - swapQuote;
  const deposit = projectDeposit(poolAfterSwap, expectedBase, keepQuote);
  return {
    swapQuote,
    keepQuote,
    expectedBase,
    minBaseFromSwap: swap ? (swap.out * (BPS - slip)) / BPS : 0n,
    lpOut: deposit.lpOut,
    minLpOut: (deposit.lpOut * (BPS - slip)) / BPS,
    maxBaseIn: expectedBase,
    maxQuoteIn: keepQuote,
    expectedBaseLeft: deposit.baseLeft,
    expectedQuoteLeft: deposit.quoteLeft,
  };
}

/**
 * The simplified, fee-free example from the brief: at a flat reference price half of the
 * liquidity budget is kept and half is exchanged. 52 SOL becomes 26 kept and 26 exchanged.
 * Production sizing uses `planLpDeposit` on a real quote.
 */
export function flatHalves(budgetQuote: bigint): { keepQuote: bigint; swapQuote: bigint } {
  const swapQuote = budgetQuote / 2n;
  return { keepQuote: budgetQuote - swapQuote, swapQuote };
}

/* ─────────────── What a lock proves ─────────────── */

export type LockMethod =
  /** The LP tokens were burned directly: nobody can ever withdraw that share of the pool. */
  | "LP_BURN"
  /** Held by a lock program with no withdraw or recovery authority and no end date. */
  | "LOCK_PROGRAM_PERMANENT"
  /** Held by a lock program until a date. */
  | "LOCK_PROGRAM_TIMED"
  | "UNKNOWN";

export interface LockEvidence {
  method: LockMethod;
  /** LP tokens the evidence covers. */
  lpAmount: bigint;
  /** Finalized on chain. */
  finalized: boolean;
  /** Any authority that could withdraw or recover the position. */
  withdrawAuthority: string | null;
  recoveryAuthority: string | null;
  /** Unlock time for a timed lock, ms since epoch. */
  unlocksAtMs: number | null;
  /** The LP mint could not be re-issued to the dam outside a deposit. */
  lpMintAuthorityIsPool: boolean;
}

export type LockStatus = "PERMANENT" | "TIMED" | "LOCK_UNVERIFIED" | "LOCK_PENDING";

export function classifyLock(e: LockEvidence | null): { status: LockStatus; permanentLp: bigint; label: string; reason: string } {
  if (!e) return { status: "LOCK_PENDING", permanentLp: 0n, label: "Lock pending", reason: "The deposit is confirmed; the lock has not been made yet." };
  if (!e.finalized) return { status: "LOCK_PENDING", permanentLp: 0n, label: "Lock pending", reason: "The lock transaction is not final yet." };
  if (e.method === "LP_BURN") {
    if (!e.lpMintAuthorityIsPool) return { status: "LOCK_UNVERIFIED", permanentLp: 0n, label: "Lock unverified", reason: "The LP token could be issued outside the pool, so a burn proves nothing." };
    return { status: "PERMANENT", permanentLp: e.lpAmount, label: "Locked for good", reason: "These LP tokens were burned. That share of the pool can never be withdrawn." };
  }
  if (e.method === "LOCK_PROGRAM_PERMANENT") {
    if (e.withdrawAuthority || e.recoveryAuthority || e.unlocksAtMs !== null) return { status: "LOCK_UNVERIFIED", permanentLp: 0n, label: "Lock unverified", reason: "The lock still has an authority that could withdraw or recover it, or an end date." };
    return { status: "PERMANENT", permanentLp: e.lpAmount, label: "Locked for good", reason: "The lock has no withdraw authority, no recovery authority and no end date." };
  }
  if (e.method === "LOCK_PROGRAM_TIMED" && e.unlocksAtMs !== null) {
    return { status: "TIMED", permanentLp: 0n, label: `Locked until ${new Date(e.unlocksAtMs).toISOString().slice(0, 10)}`, reason: "A time lock ends. It does not count as a permanent dam section." };
  }
  return { status: "LOCK_UNVERIFIED", permanentLp: 0n, label: "Lock unverified", reason: "No verifiable locking method was found for these LP tokens." };
}

/* ─────────────── Seal or fracture: what happens to tokens a buyback bought ─────────────── */

export interface BurnDecision {
  decision: "SEAL" | "FRACTURE";
  burn: bigint;
  lockedAfter: bigint;
}

/**
 * The existing Igloo rule, unchanged. A purchase at or above the price of the previous one (or
 * the first purchase) seals: everything the dam holds is burned. A purchase below it fractures:
 * half of the new tokens are burned and the rest stay locked in the dam until the next seal.
 * Compared on integers: spent × line.tokens ≥ line.spent × bought.
 */
export function burnDecision(input: { spent: bigint; bought: bigint; lockedBefore: bigint; line: { spent: bigint; tokens: bigint } | null }): BurnDecision {
  const seal = !input.line || input.spent * input.line.tokens >= input.line.spent * input.bought;
  if (seal) return { decision: "SEAL", burn: input.lockedBefore + input.bought, lockedAfter: 0n };
  const burn = input.bought / 2n;
  return { decision: "FRACTURE", burn, lockedAfter: input.lockedBefore + input.bought - burn };
}
