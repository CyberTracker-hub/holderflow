import type { OnlinePumpSdk as OnlinePumpSdkType } from "@pump-fun/pump-sdk";
import { NATIVE_MINT } from "@solana/spl-token";
import type { Connection } from "@solana/web3.js";
import BN from "bn.js";
import { BPS_DENOMINATOR } from "@holderflow/core";
import { PROGRAM_IDS } from "../constants";
import type { PumpState } from "../pump";
import { pumpSdk } from "../pumpSdk";
import { BaseSwapAdapter, type AdapterRuntime, type SwapQuote, type SwapRequest } from "./adapter";

const { OnlinePumpSdk, PUMP_SDK, getBuyTokenAmountFromSolAmount } = pumpSdk;

/**
 * Buys on an open Pump bonding curve with instructions built by the official
 * @pump-fun/pump-sdk. The SDK's `buy` is exact-out: it buys `amount` tokens and caps the
 * SOL cost at `solAmount × (1 + slippage)`. To keep the cap inside the round budget the
 * adapter quotes with budget / (1 + slippage).
 *
 * Status: type-checked against the SDK; not exercised against a live program from the
 * build environment (no RPC access). See INTEGRATIONS.md.
 */
export class PumpCurveAdapter extends BaseSwapAdapter {
  readonly name = "pump-bonding-curve";
  private readonly sdk: OnlinePumpSdkType;

  constructor(runtime: AdapterRuntime, connection: Connection, private readonly now: () => number = Date.now) {
    super(runtime);
    this.sdk = new OnlinePumpSdk(connection);
  }

  supports(pump: PumpState): boolean {
    return pump.venue === "PUMP_BONDING_CURVE" && pump.quoteIsSol;
  }

  async quote(request: SwapRequest): Promise<SwapQuote> {
    const [global, feeConfig, state] = await Promise.all([
      this.sdk.fetchGlobal(),
      this.sdk.fetchFeeConfig(),
      this.sdk.fetchBuyState(request.mint, request.vault, request.tokenProgram),
    ]);
    const fetchedAtMs = this.now();
    const { bondingCurve, bondingCurveAccountInfo, associatedUserAccountInfo } = state;
    if (bondingCurve.complete) throw new Error("Bonding curve is complete; the coin has migrated");

    const quoteLamports = (request.inputLamports * BPS_DENOMINATOR) / (BPS_DENOMINATOR + request.slippageBps);
    const amount = getBuyTokenAmountFromSolAmount({
      global,
      feeConfig,
      mintSupply: bondingCurve.tokenTotalSupply,
      bondingCurve,
      amount: new BN(quoteLamports.toString()),
      quoteMint: NATIVE_MINT,
    });
    const tokensOut = BigInt(amount.toString());
    if (tokensOut <= 0n) throw new Error("Bonding curve quote returned zero tokens");

    const instructions = await PUMP_SDK.buyInstructions({
      global,
      bondingCurveAccountInfo,
      bondingCurve,
      associatedUserAccountInfo,
      mint: request.mint,
      user: request.vault,
      amount,
      solAmount: new BN(quoteLamports.toString()),
      slippage: Number(request.slippageBps) / 100,
      tokenProgram: request.tokenProgram,
    });

    // Impact vs. the curve's spot price before the trade (includes Pump's trading fees).
    const vToken = BigInt(bondingCurve.virtualTokenReserves.toString());
    const vQuote = BigInt(bondingCurve.virtualQuoteReserves.toString());
    const spotCost = tokensOut * vQuote;
    const priceImpactBps = spotCost === 0n ? null : ((quoteLamports * vToken - spotCost) * BPS_DENOMINATOR + spotCost - 1n) / spotCost;

    return {
      quote: {
        adapter: this.name,
        inputLamports: request.inputLamports,
        expectedOut: tokensOut,
        minOut: tokensOut,
        priceImpactBps,
        slippageBps: request.slippageBps,
        fetchedAtMs,
      },
      instructions,
      lookupTables: [],
      venuePrograms: [PROGRAM_IDS.PUMP],
      routeSummary: { hops: 1, venues: "Pump bonding curve", quotedLamports: quoteLamports.toString() },
    };
  }
}
