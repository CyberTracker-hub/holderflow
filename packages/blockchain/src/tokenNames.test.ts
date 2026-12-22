import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import type { AccountData, ChainReader } from "./reader";
import recorded from "./testing/pairedCoin.mainnet.json";
import { METAPLEX_METADATA_PROGRAM, metaplexMetadataPda, parseMetaplexName, parseToken2022Name, readTokenNames } from "./tokenNames";

const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const PUMP = new PublicKey("pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn");
/** The first 120 bytes of USDC's real Metaplex metadata account, read from mainnet on 2026-12-22. */
const USDC_METADATA = Buffer.from("BBzjWe1aAS4E+hQrnHUaHF6Hz9CgFhuchf/TG3jN/Nj2xvp6877brTo9ZfNqq8l0MbG75MLS9uDkfKYCA0UvXWEgAAAAVVNEIENvaW4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKAAAAVVNEQwAAAAAAAMgAAAAA", "base64");
const usdcMetadata: AccountData = { owner: METAPLEX_METADATA_PROGRAM, lamports: 2_078_025n, data: USDC_METADATA, executable: false };
const pumpMint = (): AccountData => {
  const a = (recorded.accounts as Record<string, { owner: string; lamports: number; len: number; head: string } | null>)[PUMP.toBase58()]!;
  const data = Buffer.alloc(a.len);
  Buffer.from(a.head, "base64").copy(data);
  return { owner: new PublicKey(a.owner), lamports: BigInt(a.lamports), data, executable: false };
};

describe("a pair token's name and symbol, from chain", () => {
  it("reads USDC's from its real Metaplex metadata, without the padding", () => {
    expect(metaplexMetadataPda(USDC).toBase58()).toBe("5x38Kp4hvdomTCnCrAny4UtMUt5rQBdB6px2K1Ui45Wq");
    expect(parseMetaplexName(usdcMetadata, USDC)).toEqual({ name: "USD Coin", symbol: "USDC" });
  });

  it("reads the PUMP token's from the metadata its own Token-2022 mint carries", () => {
    expect(parseToken2022Name(pumpMint())).toEqual({ name: "Pump", symbol: "PUMP" });
  });

  it("does not take a name from an account that is not that mint's metadata", () => {
    expect(parseMetaplexName(usdcMetadata, PUMP)).toBeNull();
    expect(parseMetaplexName({ ...usdcMetadata, owner: Keypair.generate().publicKey }, USDC)).toBeNull();
    expect(parseMetaplexName(null, USDC)).toBeNull();
    expect(parseToken2022Name({ owner: TOKEN_PROGRAM_ID, lamports: 1n, data: Buffer.alloc(82), executable: false })).toBeNull();
    expect(parseToken2022Name({ owner: TOKEN_2022_PROGRAM_ID, lamports: 1n, data: Buffer.alloc(82), executable: false })).toBeNull();
  });

  it("drops invisible and control characters, and cuts overlong text", () => {
    const evil = Buffer.alloc(200);
    evil[0] = 4;
    USDC.toBuffer().copy(evil, 33);
    const name = Buffer.from("USD\u202eCoin\u0000\u0007" + "x".repeat(60), "utf8");
    evil.writeUInt32LE(name.length, 65);
    name.copy(evil, 69);
    const symbol = Buffer.from("U\u200bS", "utf8");
    evil.writeUInt32LE(symbol.length, 69 + name.length);
    symbol.copy(evil, 73 + name.length);
    const parsed = parseMetaplexName({ ...usdcMetadata, data: evil }, USDC)!;
    expect(parsed.name).toBe(("USDCoin" + "x".repeat(60)).slice(0, 40));
    expect(parsed.symbol).toBe("US");
  });

  it("asks the chain only for mints that do not carry their own, and leaves out those with neither", async () => {
    const asked: string[] = [];
    const nameless = Keypair.generate().publicKey;
    const reader = { getMultipleAccounts: async (keys: PublicKey[]) => keys.map((k) => (asked.push(k.toBase58()), k.equals(metaplexMetadataPda(USDC)) ? usdcMetadata : null)) } as unknown as ChainReader;
    const names = await readTokenNames(reader, [{ mint: PUMP.toBase58(), account: pumpMint() }, { mint: USDC.toBase58(), account: null }, { mint: nameless.toBase58(), account: null }]);
    expect(Object.fromEntries(names)).toEqual({ [PUMP.toBase58()]: { name: "Pump", symbol: "PUMP" }, [USDC.toBase58()]: { name: "USD Coin", symbol: "USDC" } });
    expect(asked).toEqual([metaplexMetadataPda(USDC).toBase58(), metaplexMetadataPda(nameless).toBase58()]);
  });
});
