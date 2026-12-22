import BN from "bn.js";
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { PUMP_AMM_PROGRAM } from "../constants";
import { pumpSdk, pumpSwapSdk } from "../pumpSdk";

const { OnlinePumpAmmSdk, PUMP_AMM_SDK, buyQuoteInput, supportsTradeV2 } = pumpSwapSdk;
const { canonicalPumpPoolPdaWithQuote } = pumpSdk;

/** Anchor discriminator of PumpSwap's `buy_exact_quote_in_v2`. */
export const POOL_BUY_EXACT_QUOTE_IN_V2 = Buffer.from([194, 171, 28, 70, 104, 77, 91, 47]);

export interface QuotePoolBuyInput {
  mint: PublicKey;
  /** The pair token the coin was launched with. Its pool is derived from both mints. */
  quoteMint: PublicKey;
  /** The buyer: a campaign vault that holds the pair token. */
  vault: PublicKey;
  /** Exactly this much of the pair token may be spent, in its base units. Never more. */
  spend: bigint;
  slippageBps: bigint;
}

export interface QuotePoolBuy {
  instructions: TransactionInstruction[];
  pool: PublicKey;
  quoteMint: PublicKey;
  quoteTokenProgram: PublicKey;
  /** Tokens the pool gives for `spend` right now, by Pump's own formula. */
  expectedOut: bigint;
  /** The minimum the purchase instruction itself enforces on chain. */
  minOut: bigint;
  /** How far the price paid is above the pool's price before the purchase, trading fees included. */
  priceImpactBps: bigint | null;
}

/**
 * Builds the purchase of a coin that has left the bonding curve and was launched with a pair
 * token other than SOL, in its own PumpSwap pool, with Pump's official SDK:
 * `buy_exact_quote_in_v2`. The pool trades the coin against the same pair token the curve did,
 * so the vault pays with what it holds, and SOL only pays the network fee and the rent of the
 * vault's own coin account if it is not open yet.
 *
 * Exact-in on purpose: the older pool buy takes "up to" a maximum, which can be more than the
 * amount asked for; this one cannot spend more than `spend`.
 */
export async function buildQuotePoolBuy(connection: Connection, input: QuotePoolBuyInput): Promise<QuotePoolBuy> {
  if (input.spend <= 0n) throw new Error("Nothing to spend");
  if (pumpSdk.isLegacyQuoteMint(input.quoteMint)) throw new Error("This coin is paired with SOL; it is bought with the SOL purchase path");
  const poolKey = canonicalPumpPoolPdaWithQuote(input.mint, input.quoteMint);
  const sdk = new OnlinePumpAmmSdk(connection);
  const state = await sdk.swapSolanaState(poolKey, input.vault);
  const { pool } = state;
  if (!state.poolAccountInfo || !state.poolAccountInfo.owner.equals(PUMP_AMM_PROGRAM)) throw new Error("The coin has no PumpSwap pool on this pair");
  if (!pool.baseMint.equals(input.mint) || !pool.quoteMint.equals(input.quoteMint)) throw new Error("The pool found is not this coin's pool on this pair");
  // A cashback coin's pool only trades through the older instruction, which is not exact-in.
  if (!supportsTradeV2(pool)) throw new Error("This pool does not accept the exact-amount purchase");

  const spend = new BN(input.spend.toString());
  const quoted = buyQuoteInput({
    quote: spend,
    slippage: Number(input.slippageBps) / 100,
    baseReserve: state.poolBaseAmount,
    quoteReserve: state.poolQuoteAmount,
    virtualQuoteReserves: pool.virtualQuoteReserves,
    globalConfig: state.globalConfig,
    baseMintAccount: state.baseMintAccount,
    baseMint: state.baseMint,
    coinCreator: pool.coinCreator,
    creator: pool.creator,
    feeConfig: state.feeConfig,
    quoteMint: pool.quoteMint,
    isMayhemMode: pool.isMayhemMode,
    creatorFeeBps: pool.creatorFeeBps,
    quoteTransferFee: state.quoteTransferFee ?? null,
    tradeV2: true,
  });
  const expectedOut = BigInt(quoted.base.toString());
  if (expectedOut <= 0n) throw new Error("The pool quote returned zero tokens");
  // The minimum is taken off the quote here, in integers, and enforced by the instruction itself.
  const minOut = (expectedOut * (10_000n - input.slippageBps)) / 10_000n;
  if (minOut <= 0n) throw new Error("The purchase is too small to set a minimum for");

  const instructions = await PUMP_AMM_SDK.buyExactQuoteInV2Instructions(state, spend, new BN(minOut.toString()));

  // Against the pool's own price before the purchase: what the same coins cost at the spot price.
  const base = BigInt(state.poolBaseAmount.toString());
  const quote = BigInt(state.poolQuoteAmount.toString()) + BigInt(pool.virtualQuoteReserves?.toString() ?? "0");
  const spotCost = expectedOut * quote;
  const priceImpactBps = spotCost === 0n ? null : ((input.spend * base - spotCost) * 10_000n + spotCost - 1n) / spotCost;

  return { instructions, pool: poolKey, quoteMint: pool.quoteMint, quoteTokenProgram: state.quoteTokenProgram, expectedOut, minOut, priceImpactBps };
}
