/** What GET /v1/pairs returns: the pairs a new coin can be launched with besides SOL. */
export interface PairOption {
  mint: string;
  symbol: string;
  name: string;
  decimals: number | null;
  mintable: boolean;
  risks: string[];
}
export interface PairsResponse {
  enabled: boolean;
  testPhase?: boolean;
  checkedAt: string | null;
  pairs: PairOption[];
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
