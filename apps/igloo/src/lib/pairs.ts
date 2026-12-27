/** What GET /v1/pairs returns: the pairs a new coin can be launched with besides SOL. */
export interface PairOption {
  mint: string;
  symbol: string;
  name: string;
  decimals: number | null;
  mintable: boolean;
  risks: string[];
  /** From the market-data service named in `marketSource`; null when it has none. Display only. */
  marketCapUsd?: number | null;
  liquidityUsd?: number | null;
  imageUrl?: string | null;
}
export interface PairsResponse {
  enabled: boolean;
  testPhase?: boolean;
  checkedAt: string | null;
  pairs: PairOption[];
  marketSource?: string | null;
  notOffered: Array<{ mint: string; symbol: string; reason: string | null }>;
}

/** What a pair token's issuer can still do, in plain words. Shown before the creator picks the pair. */
export function pairWarnings(pair: PairOption): string[] {
  const out: string[] = [];
  if (pair.risks.includes("FREEZE_AUTHORITY")) out.push(`The issuer of ${pair.symbol} can freeze individual accounts that hold it. That includes a vault.`);
  if (pair.risks.includes("TRANSFER_HOOK")) out.push(`${pair.symbol} is built so that a program can be attached to its transfers. None is attached today.`);
  if (pair.mintable) out.push(`More ${pair.symbol} can be created by its issuer.`);
  return out;
}

/** Why some of Pump.fun's pairs are missing from the list, as one sentence. Null when none are missing. */
export function notOfferedSummary(list: PairsResponse["notOffered"]): string | null {
  if (list.length === 0) return null;
  const count = (reason: string) => list.filter((p) => p.reason === reason).length;
  const parts: string[] = [];
  const issuer = count("ISSUER_CONTROL");
  const route = count("NO_ROUTE_TO_SOL") + count("NO_EXCHANGE");
  const other = list.length - issuer - route;
  if (issuer > 0) parts.push(`${issuer} because the issuer can take the token back, pause it or freeze every account (tokenised stocks are built this way)`);
  if (route > 0) parts.push(`${route} because no checked route exchanges the token for SOL right now`);
  if (other > 0) parts.push(`${other} because the token has not been verified with this mechanism`);
  return `${list.length} more of Pump.fun's pairs are not offered here: ${parts.join("; ")}.`;
}

/** Whole dollars as a short figure: $128M, $2.74M, $180K. A dash when there is no figure. */
export function fmtUsdShort(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const units: Array<[number, string]> = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];
  for (const [size, letter] of units) {
    if (value >= size) {
      const scaled = value / size;
      return `$${scaled >= 100 ? scaled.toFixed(0) : scaled >= 10 ? scaled.toFixed(1) : scaled.toFixed(2)}${letter}`.replace(/\.0+(?=[A-Z])/, "").replace(/(\.\d*?)0+(?=[A-Z])/, "$1");
    }
  }
  return `$${Math.round(value)}`;
}

/** Whether a pair token was itself launched on Pump.fun: its address ends in "pump". */
export const isPumpCoin = (mint: string): boolean => mint.endsWith("pump");

const BLOCK_REASON: Record<string, string> = {
  ISSUER_CONTROL: "its issuer can take it back, pause it or freeze accounts",
  NOT_VERIFIED: "it withholds a fee on transfers, which is not verified here",
  NO_ROUTE_TO_SOL: "no checked route exchanges it for SOL right now",
  NO_EXCHANGE: "it cannot be exchanged for SOL here yet",
  NOT_A_TOKEN: "it could not be read as a token",
};
export const blockReason = (reason: string | null): string => BLOCK_REASON[reason ?? ""] ?? "it did not pass the checks";
