import BN from "bn.js";
import type { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { PUMP_PROGRAM } from "../constants";
import { pumpSdk } from "../pumpSdk";

const { OnlinePumpSdk, PUMP_SDK, bondingCurvePda, getBuyV3TokenAmountFromQuoteAmount } = pumpSdk;

/** Anchor discriminator of Pump's `buy_exact_quote_in_v3`. */
export const BUY_EXACT_QUOTE_IN_V3 = Buffer.from([225, 247, 80, 30, 213, 179, 132, 136]);

export interface QuoteCurveBuyInput {
  mint: PublicKey;
  /** The buyer: a campaign vault that holds the pair token. */
  vault: PublicKey;
  tokenProgram: PublicKey;
  /** Exactly this much of the pair token is spent, in its base units. Never more. */
  spend: bigint;
  slippageBps: bigint;
}

export interface QuoteCurveBuy {
  instructions: TransactionInstruction[];
  /** The pair token, read from the coin's bonding curve. */
  quoteMint: PublicKey;
  quoteTokenProgram: PublicKey;
  /** Tokens the curve gives for `spend` right now, by Pump's own formula. */
  expectedOut: bigint;
  /** The minimum the purchase instruction itself enforces on chain. */
  minOut: bigint;
  /** How far the price paid is above the curve's price before the purchase, Pump's trading fees included. */
  priceImpactBps: bigint | null;
}

/**
 * Builds the purchase of a coin that is paired with something other than SOL, on its bonding
 * curve, with Pump's official SDK: `buy_exact_quote_in_v3`. The vault pays with the pair token
 * it already holds; SOL is only used for the network fee and for rent of token accounts the
 * purchase creates (the vault's own, and Pump's buyback recipient's if it does not exist yet).
 *
 * Confirmed on mainnet by simulation on 2026-12-21: 10 PUMP bought 16,242.453410 of a
 * PUMP-paired coin, the buyer's PUMP balance fell by exactly 10, and the result equalled the
 * quote computed here. See docs/PAIRING.md.
 */
export async function buildQuoteCurveBuy(connection: Connection, input: QuoteCurveBuyInput): Promise<QuoteCurveBuy> {
  if (input.spend <= 0n) throw new Error("Nothing to spend");
  const sdk = new OnlinePumpSdk(connection);
  const curveAccount = await connection.getAccountInfo(bondingCurvePda(input.mint));
  if (!curveAccount || !curveAccount.owner.equals(PUMP_PROGRAM)) throw new Error("Not a Pump.fun coin: no bonding curve");
  const quoteMint = PUMP_SDK.decodeBondingCurve(curveAccount).quoteMint;
  if (!quoteMint || pumpSdk.isLegacyQuoteMint(quoteMint)) throw new Error("This coin is paired with SOL; it is bought with the SOL purchase path");

  // The pair mint is passed explicitly: without it the SDK assumes SOL.
  const [global, feeConfig, state] = await Promise.all([sdk.fetchGlobal(), sdk.fetchFeeConfig(), sdk.fetchBuyState(input.mint, input.vault, input.tokenProgram, quoteMint)]);
  const { bondingCurve, associatedUserAccountInfo } = state;
  if (bondingCurve.complete) throw new Error("Bonding curve is complete; the coin has migrated");

  const spend = new BN(input.spend.toString());
  const amount = getBuyV3TokenAmountFromQuoteAmount({
    global,
    feeConfig,
    mintSupply: bondingCurve.tokenTotalSupply,
    bondingCurve,
    amount: spend,
    curveBaseTokenBalance: state.curveBaseTokenBalance,
    quoteTransferFee: state.quoteTransferFee,
  });
  const expectedOut = BigInt(amount.toString());
  if (expectedOut <= 0n) throw new Error("Bonding curve quote returned zero tokens");

  const instructions = await PUMP_SDK.buyExactQuoteInV3Instructions({
    bondingCurve,
    associatedUserAccountInfo,
    mint: input.mint,
    user: input.vault,
    amount,
    quoteAmount: spend,
    slippage: Number(input.slippageBps) / 100,
    tokenProgram: input.tokenProgram,
    quoteTokenProgram: state.quoteTokenProgram,
  });

  // Read back what the purchase instruction itself says, rather than trusting the arguments it was
  // built from: the amount of the pair token it may take, and the minimum it must deliver.
  const buy = instructions.find((ix) => ix.programId.equals(PUMP_PROGRAM) && ix.data.subarray(0, 8).equals(BUY_EXACT_QUOTE_IN_V3));
  if (!buy) throw new Error("The SDK did not build a buy_exact_quote_in_v3 instruction");
  const encodedSpend = buy.data.readBigUInt64LE(8);
  const minOut = buy.data.readBigUInt64LE(16);
  if (encodedSpend !== input.spend) throw new Error(`The purchase instruction would spend ${encodedSpend}, not the ${input.spend} that was asked for`);
  if (minOut > expectedOut) throw new Error("The purchase instruction asks for more tokens than the quote");

  // Against the curve's own price before the purchase, the same way the SOL purchase measures it.
  const vToken = BigInt(bondingCurve.virtualTokenReserves.toString());
  const vQuote = BigInt(bondingCurve.virtualQuoteReserves.toString());
  const spotCost = expectedOut * vQuote;
  const priceImpactBps = spotCost === 0n ? null : ((input.spend * vToken - spotCost) * 10_000n + spotCost - 1n) / spotCost;

  return { instructions, quoteMint, quoteTokenProgram: state.quoteTokenProgram, expectedOut, minOut, priceImpactBps };
}
