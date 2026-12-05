import { ExtensionType, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getExtensionData, getExtensionTypes, unpackMint } from "@solana/spl-token";
import { unpack as unpackTokenMetadata } from "@solana/spl-token-metadata";
import { PublicKey } from "@solana/web3.js";
import { METAPLEX_PROGRAM } from "./constants";
import type { ChainReader } from "./reader";

export type MintIssueCode =
  | "INVALID_ADDRESS"
  | "ACCOUNT_NOT_FOUND"
  | "NOT_A_TOKEN_MINT"
  | "FREEZE_AUTHORITY_SET"
  | "UNSUPPORTED_EXTENSION"
  | "MINT_AUTHORITY_SET"
  | "ZERO_SUPPLY"
  | "METADATA_MISSING";

export interface MintIssue {
  code: MintIssueCode;
  severity: "BLOCKING" | "WARNING";
  message: string;
}

export interface MintReport {
  address: string;
  supported: boolean;
  tokenProgram: "TOKEN" | "TOKEN_2022" | null;
  tokenProgramId: string | null;
  decimals: number | null;
  supply: bigint | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  extensions: string[];
  name: string | null;
  symbol: string | null;
  metadataUri: string | null;
  issues: MintIssue[];
}

/**
 * Token-2022 extensions that change what a plain transfer does, or that let a third
 * party move or freeze recipients' tokens. Campaigns for such mints are refused
 * rather than silently accepted.
 */
const BLOCKING_EXTENSIONS: Partial<Record<ExtensionType, string>> = {
  [ExtensionType.TransferFeeConfig]: "Transfer fees make the received amount differ from the amount sent.",
  [ExtensionType.TransferHook]: "A transfer hook runs an arbitrary program on every transfer.",
  [ExtensionType.PermanentDelegate]: "A permanent delegate can move or burn any holder's tokens.",
  [ExtensionType.NonTransferable]: "Non-transferable tokens cannot be distributed.",
  [ExtensionType.DefaultAccountState]: "New token accounts may be frozen by default.",
  [ExtensionType.ConfidentialTransferMint]: "Confidential transfers prevent balance verification.",
  [ExtensionType.PausableConfig]: "A pause authority can halt all transfers.",
};

const blank = (address: string): MintReport => ({
  address,
  supported: false,
  tokenProgram: null,
  tokenProgramId: null,
  decimals: null,
  supply: null,
  mintAuthority: null,
  freezeAuthority: null,
  extensions: [],
  name: null,
  symbol: null,
  metadataUri: null,
  issues: [],
});

const clean = (s: string): string => s.replace(/\0/g, "").trim().slice(0, 200);

/** Minimal reader for the Metaplex Metadata account: key, update authority, mint, name, symbol, uri. */
function parseMetaplexMetadata(data: Buffer): { name: string; symbol: string; uri: string } | null {
  try {
    let offset = 1 + 32 + 32;
    const readString = () => {
      const length = data.readUInt32LE(offset);
      offset += 4;
      if (length > 1_000 || offset + length > data.length) throw new Error("bad length");
      const value = data.subarray(offset, offset + length).toString("utf8");
      offset += length;
      return clean(value);
    };
    return { name: readString(), symbol: readString(), uri: readString() };
  } catch {
    return null;
  }
}

/** Reads a mint and reports everything a creator and the registration API need to know about it. */
export async function inspectMint(reader: ChainReader, address: string): Promise<MintReport> {
  const report = blank(address);
  let mintKey: PublicKey;
  try {
    mintKey = new PublicKey(address);
  } catch {
    report.issues.push({ code: "INVALID_ADDRESS", severity: "BLOCKING", message: "Not a valid Solana address." });
    return report;
  }

  const account = await reader.getAccount(mintKey);
  if (!account) {
    report.issues.push({ code: "ACCOUNT_NOT_FOUND", severity: "BLOCKING", message: "No account exists at this address on the configured network." });
    return report;
  }

  const isLegacy = account.owner.equals(TOKEN_PROGRAM_ID);
  const is2022 = account.owner.equals(TOKEN_2022_PROGRAM_ID);
  if (!isLegacy && !is2022) {
    report.issues.push({ code: "NOT_A_TOKEN_MINT", severity: "BLOCKING", message: "The account is not owned by the SPL Token or Token-2022 program." });
    return report;
  }

  let mint;
  try {
    mint = unpackMint(mintKey, { ...account, lamports: Number(account.lamports), rentEpoch: 0 }, account.owner);
  } catch {
    report.issues.push({ code: "NOT_A_TOKEN_MINT", severity: "BLOCKING", message: "The account is a token-program account but not a mint." });
    return report;
  }

  report.tokenProgram = isLegacy ? "TOKEN" : "TOKEN_2022";
  report.tokenProgramId = account.owner.toBase58();
  report.decimals = mint.decimals;
  report.supply = mint.supply;
  report.mintAuthority = mint.mintAuthority?.toBase58() ?? null;
  report.freezeAuthority = mint.freezeAuthority?.toBase58() ?? null;

  if (report.freezeAuthority) {
    report.issues.push({ code: "FREEZE_AUTHORITY_SET", severity: "BLOCKING", message: "A freeze authority can freeze recipients' token accounts." });
  }
  if (report.mintAuthority) {
    report.issues.push({ code: "MINT_AUTHORITY_SET", severity: "WARNING", message: "A mint authority can create new supply and dilute holders." });
  }
  if (mint.supply === 0n) {
    report.issues.push({ code: "ZERO_SUPPLY", severity: "WARNING", message: "The mint has no supply." });
  }

  if (is2022) {
    const types = getExtensionTypes(mint.tlvData);
    report.extensions = types.map((t) => ExtensionType[t] ?? `Unknown(${t})`);
    for (const type of types) {
      const reason = BLOCKING_EXTENSIONS[type];
      if (reason) {
        report.issues.push({ code: "UNSUPPORTED_EXTENSION", severity: "BLOCKING", message: `${ExtensionType[type]}: ${reason}` });
      } else if (ExtensionType[type] === undefined) {
        report.issues.push({ code: "UNSUPPORTED_EXTENSION", severity: "BLOCKING", message: `Unknown Token-2022 extension ${type}.` });
      }
    }
    const metadata = getExtensionData(ExtensionType.TokenMetadata, mint.tlvData);
    if (metadata) {
      try {
        const parsed = unpackTokenMetadata(metadata);
        report.name = clean(parsed.name);
        report.symbol = clean(parsed.symbol);
        report.metadataUri = clean(parsed.uri);
      } catch {
        // fall through to Metaplex lookup
      }
    }
  }

  if (!report.name) {
    const [metadataPda] = PublicKey.findProgramAddressSync([Buffer.from("metadata"), METAPLEX_PROGRAM.toBuffer(), mintKey.toBuffer()], METAPLEX_PROGRAM);
    const metadataAccount = await reader.getAccount(metadataPda);
    const parsed = metadataAccount?.owner.equals(METAPLEX_PROGRAM) ? parseMetaplexMetadata(metadataAccount.data) : null;
    if (parsed) {
      report.name = parsed.name;
      report.symbol = parsed.symbol;
      report.metadataUri = parsed.uri;
    }
  }
  if (!report.name) {
    report.issues.push({ code: "METADATA_MISSING", severity: "WARNING", message: "No on-chain metadata was found for this mint." });
  }

  report.supported = !report.issues.some((i) => i.severity === "BLOCKING");
  return report;
}
