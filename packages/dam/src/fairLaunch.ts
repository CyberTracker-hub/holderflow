/**
 * Fair Launch, as a model only: a fixed price, a limit per address and nothing set aside
 * beforehand. Pump's programs have no fixed-price sale and no per-address limit, so nothing here
 * is enforced anywhere. It shows what such a sale would do with a list of orders, so that the
 * rules can be judged before anyone builds a program that could enforce them.
 */

export interface FairLaunchInput {
  /** Tokens offered, base units. */
  forSale: bigint;
  /** Quote base units per whole token. */
  pricePerToken: bigint;
  decimals: number;
  /** Most one address may buy in all, base units. */
  capPerAddress: bigint;
  /** In the order they arrive. */
  orders: Array<{ buyer: string; tokens: bigint }>;
}

export interface FairLaunchResult {
  fills: Array<{ buyer: string; requested: bigint; filled: bigint; paid: bigint; reason: "FILLED" | "CAPPED" | "SOLD_OUT" | "NOTHING" }>;
  sold: bigint;
  unsold: bigint;
  raised: bigint;
  buyers: number;
  /** Always zero: nothing is given to anyone before the sale. */
  preAllocated: bigint;
  /** The fewest addresses that could buy everything under the cap. */
  minBuyersToSellOut: bigint;
}

export function simulateFairLaunch(input: FairLaunchInput): FairLaunchResult {
  if (input.forSale <= 0n || input.pricePerToken <= 0n || input.capPerAddress <= 0n) throw new Error("The amount for sale, the price and the limit per address must all be more than nothing");
  const unit = 10n ** BigInt(input.decimals);
  const bought = new Map<string, bigint>();
  let left = input.forSale;
  const fills: FairLaunchResult["fills"] = [];
  for (const order of input.orders) {
    const requested = order.tokens > 0n ? order.tokens : 0n;
    const room = input.capPerAddress - (bought.get(order.buyer) ?? 0n);
    const allowed = requested < room ? requested : room;
    const filled = allowed < left ? (allowed > 0n ? allowed : 0n) : left;
    const reason = requested === 0n ? "NOTHING" : filled === requested ? "FILLED" : filled < allowed || left === 0n ? "SOLD_OUT" : "CAPPED";
    if (filled > 0n) {
      bought.set(order.buyer, (bought.get(order.buyer) ?? 0n) + filled);
      left -= filled;
    }
    // The price is per whole token; a part of a token pays its part, rounded up so the sale is never short.
    fills.push({ buyer: order.buyer, requested, filled, paid: (filled * input.pricePerToken + unit - 1n) / unit, reason });
  }
  const sold = input.forSale - left;
  return { fills, sold, unsold: left, raised: fills.reduce((s, f) => s + f.paid, 0n), buyers: [...bought.values()].filter((v) => v > 0n).length, preAllocated: 0n, minBuyersToSellOut: (input.forSale + input.capPerAddress - 1n) / input.capPerAddress };
}
