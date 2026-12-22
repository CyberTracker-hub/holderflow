import { ratioStringToBps } from "@holderflow/core";
import { NATIVE_MINT } from "@solana/spl-token";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { PROGRAM_IDS } from "../constants";
import type { PumpState } from "../pump";
import { BaseSwapAdapter, type AdapterRuntime, type SwapQuote, type SwapRequest } from "./adapter";

/**
 * Jupiter Swap API v2 — `GET {base}/build` (https://developers.jup.ag/docs/api-reference/swap/build).
 * The endpoint returns the quote and raw instructions together, so HOLDERFLOW builds,
 * validates and simulates its own transaction instead of signing one serialized by a
 * third party. Requires an `x-api-key`.
 */
interface JupInstruction {
  programId: string;
  accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
  data: string;
}

export interface JupiterBuildResponse {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  priceImpactPct: string;
  routePlan: Array<{ swapInfo: { ammKey: string; label: string }; percent: number; bps: number }>;
  computeBudgetInstructions: JupInstruction[];
  setupInstructions: JupInstruction[];
  swapInstruction: JupInstruction;
  cleanupInstruction: JupInstruction | null;
  otherInstructions: JupInstruction[];
  tipInstruction: JupInstruction | null;
  addressesByLookupTableAddress: Record<string, string[]> | null;
}

export class JupiterError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
    this.name = "JupiterError";
  }
}

export const toInstruction = (ix: JupInstruction): TransactionInstruction =>
  new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(ix.data, "base64"),
  });

export interface JupiterConfig {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Waits between two questions about the same exchange. Tests replace it. */
  pause?: (ms: number) => Promise<void>;
}

export class JupiterAdapter extends BaseSwapAdapter {
  readonly name = "jupiter-v2";

  constructor(runtime: AdapterRuntime, private readonly config: JupiterConfig) {
    super(runtime);
  }

  /** Jupiter is used for anything that is not on an open Pump bonding curve (PumpSwap pools included). */
  supports(pump: PumpState): boolean {
    // A migrated coin paired with something other than SOL earns its fees in that pair token, so a
    // SOL purchase is the wrong mechanism for it. It has no route here until the paired path exists.
    return pump.venue !== "PUMP_BONDING_CURVE" && (pump.quoteIsSol || pump.venue === "NOT_PUMP");
  }

  async quote(request: SwapRequest): Promise<SwapQuote> {
    const url = new URL(`${this.config.baseUrl.replace(/\/$/, "")}/build`);
    url.searchParams.set("inputMint", NATIVE_MINT.toBase58());
    url.searchParams.set("outputMint", request.mint.toBase58());
    url.searchParams.set("amount", request.inputLamports.toString());
    url.searchParams.set("taker", request.vault.toBase58());
    url.searchParams.set("slippageBps", request.slippageBps.toString());
    url.searchParams.set("wrapAndUnwrapSol", "true");

    const response = await (this.config.fetchImpl ?? fetch)(url, {
      headers: { "x-api-key": this.config.apiKey, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    const fetchedAtMs = (this.config.now ?? Date.now)();
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      throw new JupiterError(body.error ?? `Jupiter responded ${response.status}`, response.status);
    }
    const body = (await response.json()) as JupiterBuildResponse;

    if (body.inputMint !== NATIVE_MINT.toBase58() || body.outputMint !== request.mint.toBase58()) {
      throw new JupiterError("Jupiter returned a route for different mints than requested");
    }
    if (body.swapMode !== "ExactIn") throw new JupiterError(`Unexpected swap mode ${body.swapMode}`);
    if (body.tipInstruction) throw new JupiterError("Unexpected tip instruction in a route that requested none");
    if (body.otherInstructions.length > 0) throw new JupiterError("Route contains instructions HOLDERFLOW does not recognise");

    const instructions = [
      ...body.computeBudgetInstructions,
      ...body.setupInstructions,
      body.swapInstruction,
      ...(body.cleanupInstruction ? [body.cleanupInstruction] : []),
    ].map(toInstruction);

    return {
      quote: {
        adapter: this.name,
        inputLamports: BigInt(body.inAmount),
        expectedOut: BigInt(body.outAmount),
        minOut: BigInt(body.otherAmountThreshold),
        priceImpactBps: ratioStringToBps(body.priceImpactPct),
        slippageBps: BigInt(body.slippageBps),
        fetchedAtMs,
      },
      instructions,
      // Only the table ADDRESSES are taken from the response; contents are read from chain.
      lookupTables: Object.keys(body.addressesByLookupTableAddress ?? {}).map((a) => new PublicKey(a)),
      venuePrograms: [PROGRAM_IDS.JUPITER_V6],
      routeSummary: {
        hops: body.routePlan.length,
        venues: body.routePlan.map((r) => r.swapInfo.label).join(" → ").slice(0, 200),
      },
    };
  }
}
