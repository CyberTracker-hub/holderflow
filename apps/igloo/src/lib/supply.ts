/**
 * How much of a coin's supply is burned, from what the API reports.
 *
 * `total` is how far the supply has fallen on Solana since the coin was registered: every burn,
 * whoever made it. `byVault` is the part the coin's own vault burned, from its books. When the
 * chain could not be read (`fromChain` false), `total` is the vault's own burns and nothing is
 * said about anyone else's.
 */
export interface BurnFigures {
  total: bigint;
  byVault: bigint;
  byOthers: bigint | null;
  fromChain: boolean;
  /** `total` as millionths of the registered supply. Null when the supply is unknown. */
  ppm: string | null;
}

export function burnFigures(c: { tokensBurned?: string | null; supplyBurned?: string | null; burnedByOthers?: string | null; tokenSupply?: string | null }): BurnFigures {
  const byVault = BigInt(c.tokensBurned ?? "0");
  const fromChain = c.supplyBurned !== null && c.supplyBurned !== undefined;
  const total = fromChain ? BigInt(c.supplyBurned as string) : byVault;
  const supply = BigInt(c.tokenSupply ?? "0");
  return {
    total,
    byVault,
    byOthers: fromChain ? BigInt(c.burnedByOthers ?? "0") : null,
    fromChain,
    ppm: supply > 0n ? ((total * 1_000_000n) / supply).toString() : null,
  };
}
