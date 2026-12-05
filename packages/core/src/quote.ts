import { BPS_DENOMINATOR } from "./money";

export interface NormalizedQuote {
  adapter: string;
  inputLamports: bigint;
  /** Expected output in token base units. */
  expectedOut: bigint;
  /** Minimum output the transaction enforces on-chain. */
  minOut: bigint;
  /** Price impact in basis points as reported by the venue; null when the venue does not report one. */
  priceImpactBps: bigint | null;
  slippageBps: bigint;
  fetchedAtMs: number;
}

export interface QuotePolicy {
  maxPriceImpactBps: bigint;
  maxSlippageBps: bigint;
  maxQuoteAgeMs: number;
  /** Reject venues that do not report price impact. */
  requirePriceImpact: boolean;
}

export type QuoteRejection =
  | "ZERO_OUTPUT"
  | "STALE_QUOTE"
  | "PRICE_IMPACT_TOO_HIGH"
  | "PRICE_IMPACT_UNKNOWN"
  | "SLIPPAGE_TOO_HIGH"
  | "MIN_OUT_BELOW_SLIPPAGE_FLOOR"
  | "INPUT_MISMATCH";

export interface QuoteCheck {
  ok: boolean;
  rejections: QuoteRejection[];
}

/** Validates a venue quote against campaign policy before anything is signed. */
export function checkQuote(quote: NormalizedQuote, policy: QuotePolicy, expectedInputLamports: bigint, nowMs: number): QuoteCheck {
  const rejections: QuoteRejection[] = [];
  if (quote.inputLamports !== expectedInputLamports) rejections.push("INPUT_MISMATCH");
  if (quote.expectedOut <= 0n || quote.minOut <= 0n) rejections.push("ZERO_OUTPUT");
  if (nowMs - quote.fetchedAtMs > policy.maxQuoteAgeMs) rejections.push("STALE_QUOTE");
  if (quote.priceImpactBps === null) {
    if (policy.requirePriceImpact) rejections.push("PRICE_IMPACT_UNKNOWN");
  } else if (quote.priceImpactBps > policy.maxPriceImpactBps) {
    rejections.push("PRICE_IMPACT_TOO_HIGH");
  }
  if (quote.slippageBps > policy.maxSlippageBps) rejections.push("SLIPPAGE_TOO_HIGH");
  // The enforced minimum must not be looser than expectedOut × (1 − maxSlippage).
  const floor = (quote.expectedOut * (BPS_DENOMINATOR - policy.maxSlippageBps)) / BPS_DENOMINATOR;
  if (quote.minOut < floor) rejections.push("MIN_OUT_BELOW_SLIPPAGE_FLOOR");
  return { ok: rejections.length === 0, rejections };
}

/** Parses a decimal ratio string such as "0.0123" (1.23%) into basis points, rounding up. */
export function ratioStringToBps(ratio: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(ratio.trim());
  if (!match) throw new Error(`Not a decimal ratio: "${ratio}"`);
  const fraction = (match[3] ?? "").padEnd(4, "0");
  const head = BigInt(match[2] ?? "0") * BPS_DENOMINATOR + BigInt(fraction.slice(0, 4) || "0");
  const roundUp = /[1-9]/.test(fraction.slice(4)) ? 1n : 0n;
  const value = head + roundUp;
  return match[1] === "-" ? -value : value;
}
