import { PublicKey } from "@solana/web3.js";

/**
 * Program IDs. Pump IDs are the `address` fields of the IDLs in
 * github.com/pump-fun/pump-public-docs (checked 2026-11-28); the Jupiter ID is the
 * Aggregator v6 program. See INTEGRATIONS.md for the verification record.
 */
export const PROGRAM_IDS = {
  PUMP: "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
  PUMP_AMM: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",
  PUMP_FEES: "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ",
  JUPITER_V6: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
  METAPLEX_METADATA: "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s",
} as const;

export const PUMP_PROGRAM = new PublicKey(PROGRAM_IDS.PUMP);
export const PUMP_AMM_PROGRAM = new PublicKey(PROGRAM_IDS.PUMP_AMM);
export const PUMP_FEES_PROGRAM = new PublicKey(PROGRAM_IDS.PUMP_FEES);
export const METAPLEX_PROGRAM = new PublicKey(PROGRAM_IDS.METAPLEX_METADATA);

/**
 * Anchor discriminators of Pump's permissionless creator-fee distribution instructions
 * (pump.json IDL) and the position of the `mint` account in each.
 */
export const CREATOR_FEE_DISTRIBUTION_INSTRUCTIONS = [
  { name: "distribute_creator_fees", discriminator: [165, 114, 103, 0, 121, 206, 247, 81], mintAccountIndex: 0 },
  { name: "distribute_creator_fees_v2", discriminator: [255, 203, 19, 79, 244, 68, 8, 159], mintAccountIndex: 1 },
] as const;

export const SIGNATURE_FEE_LAMPORTS = 5_000n;
export const TOKEN_ACCOUNT_SIZE = 165;
/** Solana's maximum serialized transaction size. */
export const MAX_TRANSACTION_BYTES = 1232;

export const solscanTx = (signature: string, network: string): string =>
  `https://solscan.io/tx/${signature}${network === "mainnet-beta" ? "" : `?cluster=${network === "localnet" ? "custom" : network}`}`;

export const solscanAccount = (address: string, network: string): string =>
  `https://solscan.io/account/${address}${network === "mainnet-beta" ? "" : `?cluster=${network === "localnet" ? "custom" : network}`}`;

/** The venue programs a production signer accepts for a SOL purchase unless configured otherwise. */
export const DEFAULT_VENUE_PROGRAMS: readonly string[] = [PROGRAM_IDS.PUMP, PROGRAM_IDS.JUPITER_V6];
/**
 * And for pair-token requests: Pump.fun's curve and its pool program for the purchase, Jupiter
 * for the exchange to SOL.
 */
export const DEFAULT_PAIR_VENUE_PROGRAMS: readonly string[] = [PROGRAM_IDS.PUMP, PROGRAM_IDS.PUMP_AMM, PROGRAM_IDS.JUPITER_V6];
