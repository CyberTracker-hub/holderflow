import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { PUMP_FEES_PROGRAM, PUMP_PROGRAM } from "./constants";
import type { PumpState } from "./pump";
import { pumpSdk } from "./pumpSdk";
import type { ChainReader } from "./reader";

/**
 * Routing a coin's Pump.fun creator fees to its campaign vault, for good.
 *
 * Pump's fee sharing lets a coin's creator name who receives its creator fees. The split can
 * be set once; Pump then revokes the admin and the creator can never change it again. This
 * module builds that one transaction with the official SDK — the vault as the only
 * shareholder at 100%, or the vault and the platform's central vault in a fixed split — for
 * the creator's own wallet to sign. Nothing here holds a key.
 *
 * Checked read-only against mainnet (2026-12-20): `create_fee_sharing_config` followed by
 * `update_fee_shares_v2` on a newly created coin ran to completion and left a config with one
 * shareholder at 10,000 bps and the admin revoked.
 */

/** Same program wallets use for the assertions they add before signing (see launch.ts). */
const LIGHTHOUSE_PROGRAM = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
/** Anchor discriminators: first 8 bytes of sha256("global:<instruction name>"). */
const SWEEP_CREATOR_FEE = [32, 246, 191, 52, 8, 201, 73, 186];
const CREATE_FEE_SHARING_CONFIG = [195, 78, 86, 76, 111, 52, 251, 213];
const UPDATE_FEE_SHARES_V2 = [111, 251, 49, 6, 78, 78, 106, 18];
const ROUTING_COMPUTE_UNITS = 400_000;
/** Pump.fun allows ten receivers; with the config's own fee account that is the most a payout can need. */
const MAX_OPENED_TOKEN_ACCOUNTS = 11;
const ALL_BPS = 10_000;

export class FeeRoutingError extends Error {
  constructor(
    public readonly code: "NOT_SUPPORTED" | "NOT_THE_CREATOR" | "ALREADY_ROUTED" | "LOCKED_ELSEWHERE",
    message: string,
  ) {
    super(message);
    this.name = "FeeRoutingError";
  }
}

export interface PrepareFeeRoutingInput {
  mint: string;
  /** The wallet that will sign: the coin's creator of record. */
  creator: string;
  /** The campaign vault. It receives everything that does not go to `central`. */
  vault: string;
  /**
   * A second, fixed receiver (the platform's central vault) and its share in basis points.
   * Absent: the campaign vault receives 100%.
   */
  central?: { address: string; shareBps: number } | null;
  /** When true, the transaction also sends the starter (see `vaultStarter`) from the creator to the campaign vault. */
  starter?: boolean;
  /**
   * For a coin that trades against something other than SOL: that pair token and the program
   * that owns it. Its creator fees are paid in this token. Left out, such a coin is refused.
   */
  quote?: { mint: string; tokenProgram: string } | null;
}

/**
 * A vault pays the network fee for collecting its own creator fees, so a vault that has never
 * held SOL cannot collect anything. When a vault holds less than VAULT_STARTER_BELOW, the lock
 * transaction therefore also moves VAULT_STARTER_LAMPORTS from the creator to the vault.
 */
export const VAULT_STARTER_LAMPORTS = 10_000_000n;
export const VAULT_STARTER_BELOW = 5_000_000n;
/**
 * A paired coin's vault earns no SOL at all: its fees arrive in the pair token. With the ordinary
 * starter it would exchange its first fees for SOL to pay network fees with, before buying
 * anything (seen on mainnet, 2026-12-22). So its starter is larger: enough that the first fees
 * go to buying the coin. The vault still tops itself up from its pair token later, when it runs low.
 */
export const PAIR_VAULT_STARTER_LAMPORTS = 30_000_000n;
export const PAIR_VAULT_STARTER_BELOW = 15_000_000n;

/** The starter a lock carries and the balance under which it carries one, for a SOL-paired coin (`paired` false) or a paired one. */
export const vaultStarter = (paired: boolean): { lamports: bigint; below: bigint } => (paired ? { lamports: PAIR_VAULT_STARTER_LAMPORTS, below: PAIR_VAULT_STARTER_BELOW } : { lamports: VAULT_STARTER_LAMPORTS, below: VAULT_STARTER_BELOW });

/** The split a routing sets, in the order it is written on-chain: the campaign vault first. */
export function feeSplit(input: Pick<PrepareFeeRoutingInput, "vault" | "central">): Array<{ address: string; shareBps: number }> {
  const central = input.central;
  if (!central) return [{ address: input.vault, shareBps: ALL_BPS }];
  if (!Number.isInteger(central.shareBps) || central.shareBps <= 0 || central.shareBps >= ALL_BPS) throw new Error("the central share must be between 1 and 9,999 basis points");
  if (central.address === input.vault) throw new Error("the central vault and the campaign vault are the same account");
  return [
    { address: input.vault, shareBps: ALL_BPS - central.shareBps },
    { address: central.address, shareBps: central.shareBps },
  ];
}

export interface PreparedFeeRouting {
  /** base64 unsigned v0 transaction. The creator wallet is its only signer. */
  transaction: string;
  lastValidBlockHeight: number;
  /** Lamports the creator's balance drops by in simulation (rent + fees); null when simulation was not possible. */
  estimatedCostLamports: string | null;
  simulationError: string | null;
  balanceLamports: string | null;
  /** Lamports this transaction also sends from the creator to the vault so it can pay its first network fees; "0" when none. */
  starterLamports: string;
}

const startsWith = (data: Uint8Array, prefix: readonly number[]) => prefix.every((byte, i) => data[i] === byte);

/** The exact instruction data that sets `split`: discriminator, entry count, then address and basis points per entry. */
function splitData(split: ReadonlyArray<{ address: string; shareBps: number }>): Buffer {
  const data = Buffer.alloc(8 + 4 + split.length * 34);
  Buffer.from(UPDATE_FEE_SHARES_V2).copy(data, 0);
  data.writeUInt32LE(split.length, 8);
  split.forEach((entry, i) => {
    new PublicKey(entry.address).toBuffer().copy(data, 12 + i * 34);
    data.writeUInt16LE(entry.shareBps, 12 + i * 34 + 32);
  });
  return data;
}

/**
 * Whose pair-token accounts a routing transaction may open: the fee account owner of the coin's
 * sharing config (a Pump.fun address derived from the coin) and the receivers being paid out.
 */
function feeRoutingTokenAccountOwners(mint: PublicKey, holders: PublicKey[]): PublicKey[] {
  return [pumpSdk.creatorVaultPda(pumpSdk.feeSharingConfigPda(mint)), ...holders];
}

/** The instructions that route all of a coin's creator fees to `vault`, given the coin's current Pump state. */
export async function buildFeeRoutingInstructions(pump: PumpState, input: PrepareFeeRoutingInput): Promise<TransactionInstruction[]> {
  const mint = new PublicKey(input.mint);
  const creator = new PublicKey(input.creator);
  const split = feeSplit(input);
  if (pump.venue !== "PUMP_BONDING_CURVE" || pump.migrated) {
    throw new FeeRoutingError("NOT_SUPPORTED", "This can be done here only while the coin is still on its Pump.fun bonding curve. Otherwise set the fee sharing up on Pump.fun.");
  }
  // A SOL-paired coin's fees are in SOL (wrapped SOL in these instructions); a paired coin's are in its pair token.
  let quoteMint = NATIVE_MINT;
  let quoteTokenProgram = TOKEN_PROGRAM_ID;
  if (!pump.quoteIsSol) {
    if (!input.quote || !pump.quoteMint || input.quote.mint !== pump.quoteMint) {
      throw new FeeRoutingError("NOT_SUPPORTED", "This coin trades against a token other than SOL, and locking the fees of such a coin is not switched on here.");
    }
    quoteMint = new PublicKey(input.quote.mint);
    quoteTokenProgram = new PublicKey(input.quote.tokenProgram);
  }
  const { PUMP_SDK } = pumpSdk;
  const update = (currentShareholders: PublicKey[]) =>
    PUMP_SDK.updateFeeSharesV2({ authority: creator, mint, currentShareholders, newShareholders: split.map((entry) => ({ address: new PublicKey(entry.address), shareBps: entry.shareBps })), quoteMint, quoteTokenProgram, bondingCurveComplete: false });
  // Creator fees still sitting on the curve must be paid to the current creator first; Pump refuses otherwise. Harmless when there are none.
  const sweep = (current: PublicKey) => PUMP_SDK.sweepCreatorFeeInstruction({ payer: creator, mint, creator: current, quoteMint, quoteTokenProgram });
  const budget = ComputeBudgetProgram.setComputeUnitLimit({ units: ROUTING_COMPUTE_UNITS });
  const starter = input.starter ? [SystemProgram.transfer({ fromPubkey: creator, toPubkey: new PublicKey(input.vault), lamports: vaultStarter(!pump.quoteIsSol).lamports })] : [];

  // Setting the split first pays out what the current receivers are owed, in the coin's own fee
  // asset. For a pair token that payout reads two kinds of token account and Pump refuses the
  // whole instruction when one is missing: the fee account of the sharing config itself (nothing
  // opens it before the first fees are swept into it) and one for each current receiver. SOL
  // needs none. The creator pays to open any that is missing; an account that exists is left alone.
  // Confirmed by simulation on mainnet for a newly created paired coin (2026-12-22).
  const accountsFor = (holders: PublicKey[]) =>
    quoteMint.equals(NATIVE_MINT)
      ? []
      : feeRoutingTokenAccountOwners(mint, holders).map((owner) => createAssociatedTokenAccountIdempotentInstruction(creator, getAssociatedTokenAddressSync(quoteMint, owner, true, quoteTokenProgram), owner, quoteMint, quoteTokenProgram));

  const sharing = pump.feeSharing;
  if (sharing) {
    const same = sharing.shareholders.length === split.length && split.every((entry, i) => sharing.shareholders[i]?.address === entry.address && sharing.shareholders[i]?.shareBps === entry.shareBps);
    if (same) throw new FeeRoutingError("ALREADY_ROUTED", "The creator fees of this coin are already routed this way.");
    if (sharing.adminRevoked || sharing.version !== 2) throw new FeeRoutingError("LOCKED_ELSEWHERE", "The fee split of this coin has already been set and Pump.fun has locked it. It cannot be changed.");
    if (sharing.admin !== input.creator) throw new FeeRoutingError("NOT_THE_CREATOR", "Only the wallet that controls this coin's fee sharing can set the split.");
    const current = sharing.shareholders.map((s) => new PublicKey(s.address));
    return [budget, await sweep(new PublicKey(sharing.address)), ...accountsFor(current), await update(current), ...starter];
  }
  if (pump.creator !== input.creator) throw new FeeRoutingError("NOT_THE_CREATOR", "Only the coin's creator wallet can route its creator fees.");
  // A new sharing config starts with the creator as its only shareholder.
  return [budget, await sweep(creator), await PUMP_SDK.createFeeSharingConfig({ creator, mint, pool: null }), ...accountsFor([creator]), await update([creator]), ...starter];
}

/** Builds the unsigned routing transaction and simulates it, so a wallet is never asked to sign something that cannot succeed. */
export async function prepareFeeRouting(reader: ChainReader, pump: PumpState, input: PrepareFeeRoutingInput): Promise<PreparedFeeRouting> {
  const creator = new PublicKey(input.creator);
  // An explicit choice is kept; otherwise the vault gets its starter exactly when it is too empty to pay a fee.
  const amounts = vaultStarter(!pump.quoteIsSol);
  const starter = input.starter ?? (await reader.getBalance(new PublicKey(input.vault))) < amounts.below;
  const instructions = await buildFeeRoutingInstructions(pump, { ...input, starter });
  const latest = await reader.getLatestBlockhash();
  const transaction = new VersionedTransaction(new TransactionMessage({ payerKey: creator, recentBlockhash: latest.blockhash, instructions }).compileToV0Message());
  // What this module builds must pass the same check the relay applies to what comes back signed.
  assertFeeRoutingInstructions(transaction, input.creator, input.mint, feeSplit(input), pump.quoteIsSol ? null : input.quote);

  let estimatedCostLamports: string | null = null;
  let simulationError: string | null = null;
  let balanceLamports: string | null = null;
  try {
    const before = await reader.getBalance(creator);
    balanceLamports = before.toString();
    const simulation = await reader.simulate(transaction, [creator]);
    if (simulation.err) simulationError = JSON.stringify(simulation.err);
    else {
      const after = simulation.accounts[0]?.lamports ?? before;
      estimatedCostLamports = ((before > after ? before - after : 0n) + 5_000n).toString();
    }
  } catch (error) {
    simulationError = (error as Error).message;
  }
  return { transaction: Buffer.from(transaction.serialize()).toString("base64"), lastValidBlockHeight: latest.lastValidBlockHeight, estimatedCostLamports, simulationError, balanceLamports, starterLamports: starter ? amounts.lamports.toString() : "0" };
}

/**
 * Throws unless the transaction does exactly one thing: set the fee split of `mint` to
 * exactly `split`, paid and signed by `creator` alone. Besides that one instruction it may
 * contain compute-budget settings, a wallet's Lighthouse assertions, Pump's permissionless
 * fee sweep for this coin, the creation of this coin's sharing config, at most one transfer
 * of exactly the starter amount from the creator to the campaign vault and, for a coin
 * paired with something other than SOL (`quote`), the opening of missing pair-token accounts.
 */
function assertFeeRoutingInstructions(transaction: VersionedTransaction, creator: string, mint: string, split: ReadonlyArray<{ address: string; shareBps: number }>, quote: PrepareFeeRoutingInput["quote"] = null): void {
  const message = transaction.message;
  if (message.addressTableLookups.length > 0) throw new Error("A fee-routing transaction does not use address lookup tables.");
  const keys = message.staticAccountKeys;
  if (message.header.numRequiredSignatures !== 1 || keys[0]?.toBase58() !== creator) throw new Error("The transaction must be signed by exactly the signed-in wallet.");
  const expected = splitData(split);
  const vault = split[0]!.address;
  const starterData = Buffer.alloc(12);
  starterData.writeUInt32LE(2, 0); // SystemProgram: Transfer
  // The fixed starter for this kind of coin, and no other amount: 0.01 SOL for a SOL-paired coin, 0.03 SOL for a paired one.
  starterData.writeBigUInt64LE(vaultStarter(Boolean(quote)).lamports, 4);
  let updates = 0;
  let starters = 0;
  let opened = 0;
  for (const instruction of message.compiledInstructions) {
    const program = keys[instruction.programIdIndex];
    if (program?.equals(ComputeBudgetProgram.programId) || program?.equals(LIGHTHOUSE_PROGRAM)) continue;
    const forThisCoin = instruction.accountKeyIndexes.some((index) => keys[index]?.toBase58() === mint);
    if (program?.equals(PUMP_PROGRAM) && startsWith(instruction.data, SWEEP_CREATOR_FEE) && forThisCoin) continue;
    if (program?.equals(PUMP_FEES_PROGRAM) && startsWith(instruction.data, CREATE_FEE_SHARING_CONFIG) && forThisCoin) continue;
    if (program?.equals(PUMP_FEES_PROGRAM) && startsWith(instruction.data, UPDATE_FEE_SHARES_V2) && forThisCoin) {
      if (!Buffer.from(instruction.data).equals(expected)) throw new Error("The transaction sets a fee split other than the one this campaign must have.");
      updates += 1;
      continue;
    }
    if (program?.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      // Only for a paired coin, and only this: the creator pays to open, if it is missing, a
      // token account for this coin's pair token at its owner's standard address (the payout needs
      // the config's own fee account and one per current receiver). "Open if missing" moves no
      // tokens, cannot touch an account that exists, and costs only the creator's own rent.
      if (!quote) throw new Error("A fee-routing transaction for a SOL-paired coin opens no token accounts.");
      const [payer, account, owner, tokenMint, system, tokenProgram] = instruction.accountKeyIndexes.map((index) => keys[index]);
      const idempotent = instruction.data.length === 1 && instruction.data[0] === 1 && instruction.accountKeyIndexes.length === 6;
      const expected = owner && idempotent ? getAssociatedTokenAddressSync(new PublicKey(quote.mint), owner, true, new PublicKey(quote.tokenProgram)) : null;
      const exact = idempotent && payer?.toBase58() === creator && tokenMint?.toBase58() === quote.mint && tokenProgram?.toBase58() === quote.tokenProgram && system?.equals(SystemProgram.programId) === true && expected !== null && account?.equals(expected) === true;
      if (!exact || ++opened > MAX_OPENED_TOKEN_ACCOUNTS) throw new Error("The only token accounts a fee-routing transaction may open are pair-token accounts for this coin's fee payout, paid by the creator.");
      continue;
    }
    if (program?.equals(SystemProgram.programId)) {
      const [from, to] = instruction.accountKeyIndexes.map((index) => keys[index]?.toBase58());
      const exact = instruction.accountKeyIndexes.length === 2 && from === creator && to === vault && Buffer.from(instruction.data).equals(starterData);
      if (!exact || ++starters > 1) throw new Error("The only transfer a fee-routing transaction may carry is the fixed starter amount from the creator to this campaign's vault, once.");
      continue;
    }
    throw new Error("The transaction contains something other than routing this coin's creator fees to its vault.");
  }
  if (updates !== 1) throw new Error("The transaction must set the fee split exactly once.");
}

export interface CheckedFeeRouting {
  transaction: VersionedTransaction;
  /** The transaction's own signature (the creator's), base58. */
  signature: string;
}

/** Accepts only a fully signed fee-routing transaction for this coin and vault. The API relays nothing else. */
export function checkSignedFeeRouting(raw: Uint8Array, creator: string, mint: string, vault: string, central: PrepareFeeRoutingInput["central"] = null, quote: PrepareFeeRoutingInput["quote"] = null): CheckedFeeRouting {
  let transaction: VersionedTransaction;
  try {
    transaction = VersionedTransaction.deserialize(raw);
  } catch {
    throw new Error("That is not a valid transaction.");
  }
  assertFeeRoutingInstructions(transaction, creator, mint, feeSplit({ vault, central }), quote);
  if (transaction.signatures.length !== 1 || transaction.signatures[0]!.every((byte) => byte === 0)) throw new Error("The transaction is not signed.");
  return { transaction, signature: bs58.encode(transaction.signatures[0]!) };
}
