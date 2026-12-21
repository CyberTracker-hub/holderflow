import { NATIVE_MINT } from "@solana/spl-token";
import { PublicKey, type AccountInfo } from "@solana/web3.js";
import { PUMP_AMM_PROGRAM, PUMP_FEES_PROGRAM, PUMP_PROGRAM } from "./constants";
import { pumpSdk, pumpSwapSdk } from "./pumpSdk";
import type { AccountData, ChainReader } from "./reader";

const { PUMP_SDK, bondingCurvePda, feeSharingConfigPda } = pumpSdk;
const { PUMP_AMM_SDK, canonicalPumpPoolPda } = pumpSwapSdk;
const { canonicalPumpPoolPdaWithQuote } = pumpSdk;

export type Venue = "PUMP_BONDING_CURVE" | "PUMP_SWAP" | "NOT_PUMP";

export interface FeeSharingState {
  address: string;
  version: number;
  admin: string;
  adminRevoked: boolean;
  shareholders: Array<{ address: string; shareBps: number }>;
}

export interface PumpState {
  venue: Venue;
  bondingCurve: string | null;
  /** True once the bonding curve completed and liquidity moved to PumpSwap. */
  migrated: boolean;
  /** Whether the coin trades against SOL. */
  quoteIsSol: boolean;
  /**
   * The mint the coin is paired with when that is not SOL (USDC, a tokenised stock, another
   * coin…), read from the bonding curve. Null for a SOL-paired coin. Fees, purchases and the
   * coin's pool are all in this asset, and Pump's SDK must be told about it explicitly: left
   * out, it builds the SOL variant of every instruction without complaint.
   */
  quoteMint: string | null;
  /** The account Pump pays creator fees to: a wallet, or the sharing-config PDA when fee sharing is on. */
  creator: string | null;
  pool: string | null;
  feeSharing: FeeSharingState | null;
  virtualTokenReserves: bigint | null;
  virtualQuoteReserves: bigint | null;
}

const asAccountInfo = (a: AccountData): AccountInfo<Buffer> => ({
  data: a.data,
  owner: a.owner,
  lamports: Number(a.lamports),
  executable: a.executable,
  rentEpoch: 0,
});

const NOT_PUMP: PumpState = {
  venue: "NOT_PUMP",
  bondingCurve: null,
  migrated: false,
  quoteIsSol: false,
  quoteMint: null,
  creator: null,
  pool: null,
  feeSharing: null,
  virtualTokenReserves: null,
  virtualQuoteReserves: null,
};

/** Reads a coin's Pump state (bonding curve, migration, creator, fee sharing) using the official SDK decoders. */
export async function readPumpState(reader: ChainReader, mintAddress: string): Promise<PumpState> {
  const mint = new PublicKey(mintAddress);
  const curveKey = bondingCurvePda(mint);
  const sharingKey = feeSharingConfigPda(mint);
  const solPoolKey = canonicalPumpPoolPda(mint);
  const [curveAccount, sharingAccount, solPoolAccount] = await reader.getMultipleAccounts([curveKey, sharingKey, solPoolKey]);

  if (!curveAccount || !curveAccount.owner.equals(PUMP_PROGRAM)) return NOT_PUMP;
  const curve = PUMP_SDK.decodeBondingCurve(asAccountInfo(curveAccount));

  const quoteMint = curve.quoteMint ?? PublicKey.default;
  const quoteIsSol = quoteMint.equals(PublicKey.default) || quoteMint.equals(NATIVE_MINT);
  // A paired coin's pool is a different address: it is derived from the pair mint as well.
  const poolKey = quoteIsSol ? solPoolKey : canonicalPumpPoolPdaWithQuote(mint, quoteMint);
  const poolAccount = quoteIsSol ? solPoolAccount : curve.complete ? await reader.getAccount(poolKey) : null;

  let creator = curve.creator.toBase58();
  let pool: string | null = null;
  if (curve.complete && poolAccount && poolAccount.owner.equals(PUMP_AMM_PROGRAM)) {
    const decoded = PUMP_AMM_SDK.decodePool(asAccountInfo(poolAccount));
    pool = poolKey.toBase58();
    creator = decoded.coinCreator.toBase58();
  }

  let feeSharing: FeeSharingState | null = null;
  if (sharingAccount && sharingAccount.owner.equals(PUMP_FEES_PROGRAM)) {
    const config = PUMP_SDK.decodeSharingConfig(asAccountInfo(sharingAccount));
    feeSharing = {
      address: sharingKey.toBase58(),
      version: config.version,
      admin: config.admin.toBase58(),
      adminRevoked: config.adminRevoked,
      shareholders: config.shareholders.map((s) => ({ address: s.address.toBase58(), shareBps: s.shareBps })),
    };
  }

  return {
    venue: curve.complete ? "PUMP_SWAP" : "PUMP_BONDING_CURVE",
    bondingCurve: curveKey.toBase58(),
    migrated: curve.complete,
    quoteIsSol,
    quoteMint: quoteIsSol ? null : quoteMint.toBase58(),
    creator,
    pool,
    feeSharing,
    virtualTokenReserves: BigInt(curve.virtualTokenReserves.toString()),
    virtualQuoteReserves: BigInt(curve.virtualQuoteReserves.toString()),
  };
}

export type CreatorEvidenceKind = "PUMP_CREATOR" | "PUMP_FEE_SHARING_ADMIN" | "MINT_AUTHORITY";

export interface CreatorEvidence {
  verified: boolean;
  kind: CreatorEvidenceKind | null;
  detail: string;
  /** On-chain account that proves the relationship, for display and audit. */
  account: string | null;
}

/**
 * Decides whether `wallet` controls the coin's creator fees, from on-chain state only:
 *   1. it is the Pump creator (bonding_curve.creator, or pool.coin_creator after migration), or
 *   2. fee sharing is enabled and it is the sharing config's admin, or
 *   3. (non-Pump mints) it is the mint authority.
 * A signed message proves control of the wallet; this proves the wallet's link to the coin.
 */
export function evaluateCreatorEvidence(wallet: string, pump: PumpState, mintAuthority: string | null): CreatorEvidence {
  if (pump.venue !== "NOT_PUMP") {
    if (pump.feeSharing && pump.creator === pump.feeSharing.address) {
      if (pump.feeSharing.admin === wallet) {
        return { verified: true, kind: "PUMP_FEE_SHARING_ADMIN", detail: "Wallet is the admin of the coin's fee-sharing config.", account: pump.feeSharing.address };
      }
      return { verified: false, kind: null, detail: "Creator fees are controlled by a fee-sharing config whose admin is a different wallet.", account: pump.feeSharing.address };
    }
    if (pump.creator === wallet) {
      return { verified: true, kind: "PUMP_CREATOR", detail: "Wallet is the coin creator recorded by the Pump program.", account: pump.pool ?? pump.bondingCurve };
    }
    return { verified: false, kind: null, detail: "Wallet is not the coin creator recorded by the Pump program.", account: pump.pool ?? pump.bondingCurve };
  }
  if (mintAuthority && mintAuthority === wallet) {
    return { verified: true, kind: "MINT_AUTHORITY", detail: "Wallet is the mint authority.", account: null };
  }
  return { verified: false, kind: null, detail: "No supported on-chain evidence links this wallet to the token.", account: null };
}

export type FeeRoutingStatus = "NOT_CONFIGURED" | "FEE_SHARING_WITHOUT_VAULT" | "ACTIVE" | "NOT_PUMP";

export interface FeeRouting {
  status: FeeRoutingStatus;
  /** Share of creator fees routed to the vault, in basis points. */
  vaultShareBps: number;
  /** True when the sharing config can no longer be edited (Pump revokes the admin after the final update). */
  locked: boolean;
}

/** Whether — and with what share — the campaign vault is a shareholder of the coin's creator fees. */
export function evaluateFeeRouting(pump: PumpState, vaultAddress: string): FeeRouting {
  if (pump.venue === "NOT_PUMP") return { status: "NOT_PUMP", vaultShareBps: 0, locked: false };
  if (!pump.feeSharing) return { status: "NOT_CONFIGURED", vaultShareBps: 0, locked: false };
  const share = pump.feeSharing.shareholders.find((s) => s.address === vaultAddress);
  return {
    status: share ? "ACTIVE" : "FEE_SHARING_WITHOUT_VAULT",
    vaultShareBps: share?.shareBps ?? 0,
    locked: pump.feeSharing.adminRevoked,
  };
}
