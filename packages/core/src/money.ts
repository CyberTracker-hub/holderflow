/**
 * Integer money helpers. Every on-chain amount in HOLDERFLOW is a bigint in the
 * smallest unit (lamports or token base units). Nothing in this file touches
 * floating point.
 */

export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const SOL_DECIMALS = 9;
export const BPS_DENOMINATOR = 10_000n;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

const DECIMAL_RE = /^(\d+)(?:\.(\d+))?$/;

/** Parses a non-negative decimal string ("1.25") into base units. Rejects excess precision. */
export function parseUnits(value: string, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new MoneyError(`Unsupported decimals: ${decimals}`);
  }
  const match = DECIMAL_RE.exec(value.trim());
  if (!match) throw new MoneyError(`Not a non-negative decimal: "${value}"`);
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) {
    throw new MoneyError(`"${value}" has more than ${decimals} decimal places`);
  }
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
}

/** Formats base units as an exact decimal string, trimming trailing zeros. */
export function formatUnits(units: bigint, decimals: number): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const fraction = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

export const solToLamports = (sol: string): bigint => parseUnits(sol, SOL_DECIMALS);
export const lamportsToSol = (lamports: bigint): string => formatUnits(lamports, SOL_DECIMALS);

/** Converts database / JSON representations to bigint without precision loss. */
export function toBigInt(value: bigint | string | number): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new MoneyError(`Unsafe integer: ${value}`);
    return BigInt(value);
  }
  if (!/^-?\d+$/.test(value)) throw new MoneyError(`Not an integer string: "${value}"`);
  return BigInt(value);
}

/** amount * bps / 10_000, rounded down. */
export function mulBps(amount: bigint, bps: bigint | number): bigint {
  const b = BigInt(bps);
  if (b < 0n) throw new MoneyError("bps must be non-negative");
  return (amount * b) / BPS_DENOMINATOR;
}

/** Ratio a/b in basis points, rounded down. Returns null when the denominator is zero. */
export function ratioBps(numerator: bigint, denominator: bigint): bigint | null {
  if (denominator === 0n) return null;
  return (numerator * BPS_DENOMINATOR) / denominator;
}

export function minBig(first: bigint, ...rest: bigint[]): bigint {
  return rest.reduce((m, v) => (v < m ? v : m), first);
}

export function maxBig(first: bigint, ...rest: bigint[]): bigint {
  return rest.reduce((m, v) => (v > m ? v : m), first);
}

export function assertNonNegative(value: bigint, label: string): void {
  if (value < 0n) throw new MoneyError(`${label} must not be negative (got ${value})`);
}

export const sumBig = (values: Iterable<bigint>): bigint => {
  let total = 0n;
  for (const v of values) total += v;
  return total;
};
