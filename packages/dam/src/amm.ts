/**
 * A constant-product pool in integers. Used to project how one order changes the pool for the
 * next (so that split orders are never priced as if each met an untouched pool), to size a
 * liquidity deposit, and by the deterministic local adapter. Production quotes come from the
 * venue's own SDK; this model is for planning and for tests.
 */

export interface PoolReserves {
  /** Token (base) reserve, base units. */
  base: bigint;
  /** Quote reserve (lamports for SOL pools), base units. */
  quote: bigint;
  /** Trading fee charged on the quote paid in, basis points. PumpSwap: 20 LP + 5 protocol + creator fee. */
  feeBps: number;
  /** LP tokens outstanding. */
  lpSupply: bigint;
}

export interface BuyProjection {
  input: bigint;
  /** Fee part of `input`. Already reflected in `out`; never subtract it again. */
  tradeFee: bigint;
  out: bigint;
  /** How far the price paid (before fee) is above the pool's price before the order, parts per million, rounded up. */
  impactPpm: number;
  after: PoolReserves;
}

const BPS = 10_000n;
const PPM = 1_000_000n;

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

export function projectBuy(pool: PoolReserves, input: bigint): BuyProjection {
  if (input <= 0n) throw new Error("A buy must spend something");
  if (pool.base <= 0n || pool.quote <= 0n) throw new Error("The pool is empty");
  const tradeFee = ceilDiv(input * BigInt(pool.feeBps), BPS);
  const net = input - tradeFee;
  const out = (pool.base * net) / (pool.quote + net);
  // Impact of a constant-product buy: net / (quote + net).
  const impactPpm = Number(ceilDiv(net * PPM, pool.quote + net));
  return { input, tradeFee, out, impactPpm, after: { ...pool, base: pool.base - out, quote: pool.quote + net } };
}

export interface SellProjection {
  /** Tokens sold, base units. */
  input: bigint;
  /** Fee taken from the quote paid out. Already reflected in `out`. */
  tradeFee: bigint;
  /** Quote received after the fee. */
  out: bigint;
  /** How far the price received (before fee) is below the pool's price before the order, parts per million, rounded up. */
  impactPpm: number;
  after: PoolReserves;
}

/** A constant-product sell: tokens in, quote out, with the pool's fee taken from the quote. */
export function projectSell(pool: PoolReserves, input: bigint): SellProjection {
  if (input <= 0n) throw new Error("A sell must sell something");
  if (pool.base <= 0n || pool.quote <= 0n) throw new Error("The pool is empty");
  const gross = (pool.quote * input) / (pool.base + input);
  const tradeFee = ceilDiv(gross * BigInt(pool.feeBps), BPS);
  const impactPpm = Number(ceilDiv(input * PPM, pool.base + input));
  return { input, tradeFee, out: gross - tradeFee, impactPpm, after: { ...pool, base: pool.base + input, quote: pool.quote - gross } };
}

/** Runs orders one after another on the same pool: each one meets the pool the previous left behind. */
export function projectSequence(pool: PoolReserves, orders: bigint[]): { fills: BuyProjection[]; out: bigint; tradeFees: bigint; after: PoolReserves } {
  const fills: BuyProjection[] = [];
  let current = pool;
  for (const order of orders) {
    const fill = projectBuy(current, order);
    fills.push(fill);
    current = fill.after;
  }
  return { fills, out: fills.reduce((s, f) => s + f.out, 0n), tradeFees: fills.reduce((s, f) => s + f.tradeFee, 0n), after: current };
}

export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new Error("Square root of a negative number");
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  // Newton steps correct the float estimate for large inputs.
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y === x || y === x + 1n || y === x - 1n) {
      x = y;
      break;
    }
    x = y;
  }
  while (x * x > n) x -= 1n;
  while ((x + 1n) * (x + 1n) <= n) x += 1n;
  return x;
}

/**
 * How much of a quote budget to exchange for the token so that what is left of the budget and
 * what the exchange returned enter the pool in its ratio after the exchange, with nothing
 * needed from outside. Solves s for a constant-product pool with fee f:
 *   (1-f)²s² + Q(2-f)s - QB = 0
 * (the fee is modelled as leaving the pool, as in `projectBuy`).
 */
export function zapSwapAmount(pool: Pick<PoolReserves, "quote" | "feeBps">, budget: bigint): bigint {
  if (budget <= 0n) return 0n;
  const k = BPS - BigInt(pool.feeBps); // (1-f) scaled by 10^4
  const twoMinusF = 2n * BPS - BigInt(pool.feeBps); // (2-f) scaled by 10^4
  const Q = pool.quote;
  // s = (sqrt(Q²(2-f)² + 4(1-f)²QB) - Q(2-f)) / (2(1-f)²), with f in basis points.
  const disc = Q * Q * twoMinusF * twoMinusF + 4n * k * k * Q * budget;
  const s = (BPS * (isqrt(disc) - Q * twoMinusF)) / (2n * k * k);
  return s < 0n ? 0n : s > budget ? budget : s;
}

export interface DepositProjection {
  lpOut: bigint;
  baseIn: bigint;
  quoteIn: bigint;
  /** What the deposit could not use, because the two sides must enter in the pool's ratio. */
  baseLeft: bigint;
  quoteLeft: bigint;
  after: PoolReserves;
}

/** LP tokens for the largest deposit the two amounts allow, in the pool's current ratio. No fee is charged on a deposit. */
export function projectDeposit(pool: PoolReserves, baseAvailable: bigint, quoteAvailable: bigint): DepositProjection {
  if (pool.lpSupply <= 0n || pool.base <= 0n || pool.quote <= 0n) throw new Error("The pool has no liquidity to join");
  const byBase = (baseAvailable * pool.lpSupply) / pool.base;
  const byQuote = (quoteAvailable * pool.lpSupply) / pool.quote;
  const lpOut = byBase < byQuote ? byBase : byQuote;
  // The depositor pays rounded up, so the pool never gives LP tokens for less than their worth.
  const baseIn = lpOut === 0n ? 0n : ceilDiv(lpOut * pool.base, pool.lpSupply);
  const quoteIn = lpOut === 0n ? 0n : ceilDiv(lpOut * pool.quote, pool.lpSupply);
  return {
    lpOut,
    baseIn,
    quoteIn,
    baseLeft: baseAvailable - baseIn,
    quoteLeft: quoteAvailable - quoteIn,
    after: { ...pool, base: pool.base + baseIn, quote: pool.quote + quoteIn, lpSupply: pool.lpSupply + lpOut },
  };
}

/** Mid price as a fraction (quote per base), for comparisons without floating point. */
export const midPrice = (pool: Pick<PoolReserves, "base" | "quote">) => ({ quote: pool.quote, base: pool.base });

/** How far price `a` is above price `b`, parts per million (negative when below). */
export function priceDeviationPpm(a: { quote: bigint; base: bigint }, b: { quote: bigint; base: bigint }): number {
  // (a.q/a.b) / (b.q/b.b) - 1
  const num = a.quote * b.base;
  const den = a.base * b.quote;
  if (den === 0n) throw new Error("Price with an empty side");
  return Number(((num - den) * PPM) / den);
}
