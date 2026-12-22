import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { AccountData, ChainReader } from "./reader";

/** Metaplex Token Metadata: where most tokens keep their name and symbol. */
export const METAPLEX_METADATA_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
/** Token-2022's own metadata extension. */
const TOKEN_METADATA_EXTENSION = 19;

export interface TokenName {
  name: string;
  symbol: string;
}

export const metaplexMetadataPda = (mint: PublicKey): PublicKey => PublicKey.findProgramAddressSync([Buffer.from("metadata"), METAPLEX_METADATA_PROGRAM.toBuffer(), mint.toBuffer()], METAPLEX_METADATA_PROGRAM)[0];

/** Display text from chain is untrusted: control and invisible characters are dropped, and it is cut short. */
const clean = (text: string, max: number): string =>
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
  text.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max);

/** Reads two length-prefixed strings (name, then symbol) starting at `offset`. Null when the bytes do not hold them. */
function twoStrings(data: Buffer, offset: number): TokenName | null {
  const read = (at: number): { text: string; next: number } | null => {
    if (at + 4 > data.length) return null;
    const length = data.readUInt32LE(at);
    if (length > 200 || at + 4 + length > data.length) return null;
    return { text: data.subarray(at + 4, at + 4 + length).toString("utf8"), next: at + 4 + length };
  };
  const name = read(offset);
  const symbol = name ? read(name.next) : null;
  if (!name || !symbol) return null;
  const out = { name: clean(name.text, 40), symbol: clean(symbol.text, 16) };
  return out.name || out.symbol ? out : null;
}

/** A Metaplex metadata account: key (1), update authority (32), mint (32), then name and symbol. */
export function parseMetaplexName(account: AccountData | null, mint: PublicKey): TokenName | null {
  if (!account || !account.owner.equals(METAPLEX_METADATA_PROGRAM) || account.data.length < 69) return null;
  if (!account.data.subarray(33, 65).equals(mint.toBuffer())) return null;
  return twoStrings(account.data, 65);
}

/** A Token-2022 mint carrying its own metadata: update authority (32), mint (32), then name and symbol. */
export function parseToken2022Name(mintAccount: AccountData | null): TokenName | null {
  if (!mintAccount || !mintAccount.owner.equals(TOKEN_2022_PROGRAM_ID) || mintAccount.data.length <= 166) return null;
  // Extensions follow the 165-byte base and one account-type byte: type (u16), length (u16), value.
  let offset = 166;
  const data = mintAccount.data;
  while (offset + 4 <= data.length) {
    const type = data.readUInt16LE(offset);
    const length = data.readUInt16LE(offset + 2);
    if (type === 0) break;
    if (type === TOKEN_METADATA_EXTENSION) return twoStrings(data.subarray(offset + 4, offset + 4 + length), 64);
    offset += 4 + length;
  }
  return null;
}

/**
 * Name and symbol of each mint, from the mint's own Token-2022 metadata when it has one and
 * from its Metaplex metadata account otherwise. A mint with neither is absent from the result.
 */
export async function readTokenNames(reader: ChainReader, mints: Array<{ mint: string; account: AccountData | null }>): Promise<Map<string, TokenName>> {
  const names = new Map<string, TokenName>();
  const rest: PublicKey[] = [];
  for (const { mint, account } of mints) {
    const own = parseToken2022Name(account);
    if (own) names.set(mint, own);
    else rest.push(new PublicKey(mint));
  }
  for (let i = 0; i < rest.length; i += 100) {
    const chunk = rest.slice(i, i + 100);
    const accounts = await reader.getMultipleAccounts(chunk.map(metaplexMetadataPda));
    chunk.forEach((mint, index) => {
      const name = parseMetaplexName(accounts[index] ?? null, mint);
      if (name) names.set(mint.toBase58(), name);
    });
  }
  return names;
}
