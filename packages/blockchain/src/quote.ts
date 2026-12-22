import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackMint } from "@solana/spl-token";
import { PublicKey, type AccountInfo } from "@solana/web3.js";
import { PUMP_PROGRAM } from "./constants";
import { pumpSdk } from "./pumpSdk";
import type { AccountData, ChainReader } from "./reader";

const { PUMP_SDK, GLOBAL_PDA, QUOTE_CONTROL_PDA } = pumpSdk;

const asAccountInfo = (a: AccountData): AccountInfo<Buffer> => ({ data: a.data, owner: a.owner, lamports: Number(a.lamports), executable: a.executable, rentEpoch: 0 });

/** Where Pump.fun lists a pair: its own global list, or the larger `QuoteControl` list of custom pairs. */
export type QuoteSource = "global" | "quoteControl";

export interface SupportedQuote {
  mint: string;
  source: QuoteSource;
  /** The starting virtual reserves Pump.fun gives a new curve on this pair, in the pair token's base units. */
  initialVirtualQuoteReserves: bigint;
}

/** What `decodeGlobal` and `decodeQuoteControl` return, reduced to the fields used here. */
export interface PairLists {
  whitelistedQuoteMints: readonly PublicKey[];
  initialVirtualQuoteReserves: { toString(): string };
  quoteControlMints: ReadonlyArray<{ mint: PublicKey; initialVirtualQuoteReserves: { toString(): string } }>;
}

/**
 * The pairs other than SOL that Pump.fun accepts for a new coin, in the order Pump.fun lists
 * them. A mint on both lists is reported once, from the global list, as Pump's own SDK does.
 */
export function supportedQuotesFrom(lists: PairLists): SupportedQuote[] {
  const out: SupportedQuote[] = [];
  const seen = new Set<string>();
  const add = (mint: PublicKey, source: QuoteSource, reserves: { toString(): string }) => {
    const key = mint.toBase58();
    // SOL is not a "pair" in this sense: wrapped SOL and the zero key both mean a SOL-paired coin.
    if (seen.has(key) || pumpSdk.isLegacyQuoteMint(mint)) return;
    seen.add(key);
    out.push({ mint: key, source, initialVirtualQuoteReserves: BigInt(reserves.toString()) });
  };
  for (const mint of lists.whitelistedQuoteMints) add(mint, "global", lists.initialVirtualQuoteReserves);
  for (const entry of lists.quoteControlMints) add(entry.mint, "quoteControl", entry.initialVirtualQuoteReserves);
  return out;
}

/** Reads Pump.fun's two on-chain pair lists. Nothing is assumed: an account that is missing gives an empty list. */
export async function readSupportedQuotes(reader: ChainReader): Promise<SupportedQuote[]> {
  const [global, control] = await reader.getMultipleAccounts([GLOBAL_PDA, QUOTE_CONTROL_PDA]);
  if (!global || !global.owner.equals(PUMP_PROGRAM)) throw new Error("Pump.fun's global account was not found on this cluster");
  const decoded = PUMP_SDK.decodeGlobal(asAccountInfo(global));
  const quoteControl = control && control.owner.equals(PUMP_PROGRAM) ? PUMP_SDK.decodeQuoteControl(asAccountInfo(control)) : null;
  return supportedQuotesFrom({
    whitelistedQuoteMints: decoded.whitelistedQuoteMints ?? [],
    initialVirtualQuoteReserves: decoded.initialVirtualQuoteReserves,
    quoteControlMints: quoteControl?.mints ?? [],
  });
}

/**
 * Powers a pair token's issuer keeps over every holder, a vault included. They matter because a
 * vault holds the pair token between collecting fees and the next purchase.
 */
export type QuoteRisk =
  /** Individual token accounts can be frozen. */
  | "FREEZE_AUTHORITY"
  /** The issuer can move or burn tokens out of any account. */
  | "PERMANENT_DELEGATE"
  /** All transfers can be paused. */
  | "PAUSABLE"
  /** Every transfer runs a program of the issuer's, which can refuse it. */
  | "TRANSFER_HOOK"
  /** A share of every transfer is withheld, so less arrives than was sent. */
  | "TRANSFER_FEE"
  /** New token accounts start frozen until the issuer unfreezes them. */
  | "FROZEN_BY_DEFAULT";

export interface QuoteMintFacts {
  mint: string;
  tokenProgram: string;
  decimals: number;
  mintable: boolean;
  risks: QuoteRisk[];
  /**
   * The program that runs on every transfer, when one is set. A mint can carry the transfer-hook
   * extension with no program (the PUMP token does): then transfers are ordinary.
   */
  hookProgram: string | null;
}

/** Token-2022 extension numbers. Written out because older token libraries do not know the newest ones. */
const EXTENSION = { TRANSFER_FEE_CONFIG: 1, DEFAULT_ACCOUNT_STATE: 6, PERMANENT_DELEGATE: 12, TRANSFER_HOOK: 14, PAUSABLE: 26 } as const;

const RISKY_EXTENSIONS: ReadonlyArray<[number, QuoteRisk]> = [
  [EXTENSION.PERMANENT_DELEGATE, "PERMANENT_DELEGATE"],
  [EXTENSION.PAUSABLE, "PAUSABLE"],
  [EXTENSION.TRANSFER_HOOK, "TRANSFER_HOOK"],
  [EXTENSION.TRANSFER_FEE_CONFIG, "TRANSFER_FEE"],
];

/** Reads a pair token's own mint account. Returns null when it is not a token mint. */
export function describeQuoteMint(address: string, account: AccountData | null): QuoteMintFacts | null {
  if (!account) return null;
  const program = account.owner.equals(TOKEN_PROGRAM_ID) ? TOKEN_PROGRAM_ID : account.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : null;
  if (!program) return null;
  let mint;
  try {
    mint = unpackMint(new PublicKey(address), asAccountInfo(account), program);
  } catch {
    return null;
  }
  const risks: QuoteRisk[] = [];
  let hookProgram: string | null = null;
  if (mint.freezeAuthority) risks.push("FREEZE_AUTHORITY");
  if (program.equals(TOKEN_2022_PROGRAM_ID)) {
    const extensions = readExtensions(mint.tlvData);
    // The extension's value is the authority (32 bytes) and then the program (32 bytes); all zeros means none.
    const hook = extensions.get(EXTENSION.TRANSFER_HOOK);
    if (hook && hook.length >= 64 && hook.subarray(32, 64).some((byte) => byte !== 0)) hookProgram = new PublicKey(hook.subarray(32, 64)).toBase58();
    for (const [extension, risk] of RISKY_EXTENSIONS) if (extensions.has(extension)) risks.push(risk);
    // The extension's single byte is the state new accounts start in: 2 is "frozen".
    if (extensions.get(EXTENSION.DEFAULT_ACCOUNT_STATE)?.[0] === 2) risks.push("FROZEN_BY_DEFAULT");
  }
  return { mint: address, tokenProgram: program.toBase58(), decimals: mint.decimals, mintable: mint.mintAuthority !== null, risks, hookProgram };
}

/** Walks the Token-2022 extension list (type u16, length u16, value) and returns each extension's bytes. */
function readExtensions(tlv: Buffer): Map<number, Buffer> {
  const out = new Map<number, Buffer>();
  let offset = 0;
  while (offset + 4 <= tlv.length) {
    const type = tlv.readUInt16LE(offset);
    const length = tlv.readUInt16LE(offset + 2);
    if (type === 0) break;
    out.set(type, tlv.subarray(offset + 4, offset + 4 + length));
    offset += 4 + length;
  }
  return out;
}
