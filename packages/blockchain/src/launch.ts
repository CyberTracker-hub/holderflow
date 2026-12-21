import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { PROGRAM_IDS, PUMP_PROGRAM } from "./constants";
import { pumpSdk } from "./pumpSdk";
import type { ChainReader } from "./reader";
import { describeQuoteMint, readSupportedQuotes } from "./quote";

/**
 * Lighthouse: an immutable program of assertion-only instructions. Wallets (Phantom among them)
 * append its checks to a transaction before signing, so a signed launch may carry them. They
 * cannot move funds; a failed assertion only aborts the transaction.
 */
const LIGHTHOUSE_PROGRAM = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");

/** Anchor discriminator of Pump's `create_v2` (pump.json IDL); accounts: [0] mint … [5] user. */
const CREATE_V2_DISCRIMINATOR = [214, 144, 76, 236, 95, 139, 49, 180];
const CREATE_COMPUTE_UNITS = 300_000;

export interface PrepareLaunchInput {
  name: string;
  symbol: string;
  /** Publicly reachable metadata URI (max 200 characters). */
  uri: string;
  /** The launching wallet: pays, signs, and becomes the coin's creator. */
  creator: string;
  /** Public key of a mint keypair generated in the user's browser. HOLDERFLOW never sees its secret. */
  mint: string;
  /**
   * Pair the coin with this token instead of SOL. It has to be on one of Pump.fun's own on-chain
   * pair lists; that is checked here, not taken from the caller. Left out: a SOL-paired coin,
   * built exactly as before. (Pairing with another Pump.fun coin is a third case and not built.)
   */
  quoteMint?: string;
}

export interface PreparedLaunch {
  /** base64 unsigned v0 transaction. Required signers: creator wallet and the mint keypair. */
  transaction: string;
  lastValidBlockHeight: number;
  requiredSigners: string[];
  /** Lamports the creator's balance drops by in simulation (rent + fees); null when simulation was not possible. */
  estimatedCostLamports: string | null;
  simulationError: string | null;
  /** The creator wallet's balance when the transaction was prepared; null when it could not be read. */
  balanceLamports: string | null;
}

/**
 * Token-2022 never leaves an account at exactly 355 bytes (the size of a multisig account): it
 * pads such a mint by two bytes. Pump's create_v2 funds the mint for the unpadded size, so the
 * one combination of lengths that lands on 355 bytes fails on-chain with InsufficientFundsForRent.
 * A mint with Pump's extensions is 234 bytes; the metadata entry adds 84 plus the three strings.
 */
const UNLAUNCHABLE_TEXT_BYTES = 355 - 234 - 84;

/**
 * Builds the Pump.fun coin-creation transaction with the official SDK's
 * `createV2Instruction` (SOL-paired unless a listed pair token is given, no mayhem mode, no initial buy). The transaction is
 * returned unsigned: only the user's wallet and their locally generated mint keypair sign.
 */
export async function prepareLaunch(reader: ChainReader, input: PrepareLaunchInput): Promise<PreparedLaunch> {
  const creator = new PublicKey(input.creator);
  const mint = new PublicKey(input.mint);
  if (await reader.getAccount(mint)) throw new Error("The mint address is already in use; generate a new mint keypair.");
  const textBytes = Buffer.byteLength(input.name, "utf8") + Buffer.byteLength(input.symbol, "utf8") + Buffer.byteLength(input.uri, "utf8");
  if (textBytes === UNLAUNCHABLE_TEXT_BYTES) {
    throw new Error("This exact combination of name, symbol and metadata link length cannot be created on Pump (an account-size edge case). Make the name or symbol one character longer or shorter.");
  }

  let pair: { quoteMint: PublicKey; quoteTokenProgram: PublicKey } | null = null;
  if (input.quoteMint) {
    const quoteMint = new PublicKey(input.quoteMint);
    const listed = await readSupportedQuotes(reader);
    if (!listed.some((q) => q.mint === quoteMint.toBase58())) throw new Error("Pump.fun does not list this token as a pair for new coins.");
    const facts = describeQuoteMint(quoteMint.toBase58(), await reader.getAccount(quoteMint));
    if (!facts) throw new Error("The pair token's mint could not be read from chain.");
    pair = { quoteMint, quoteTokenProgram: new PublicKey(facts.tokenProgram) };
  }
  const instruction = await pumpSdk.PUMP_SDK.createV2Instruction({ mint, name: input.name, symbol: input.symbol, uri: input.uri, creator, user: creator, mayhemMode: false, ...(pair ?? {}) });
  const latest = await reader.getLatestBlockhash();
  const message = new TransactionMessage({
    payerKey: creator,
    recentBlockhash: latest.blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: CREATE_COMPUTE_UNITS }), instruction],
  }).compileToV0Message();
  const transaction = new VersionedTransaction(message);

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
      // Simulation without signature verification does not charge the two signature fees.
      estimatedCostLamports = ((before > after ? before - after : 0n) + 10_000n).toString();
    }
  } catch (error) {
    simulationError = (error as Error).message;
  }

  return {
    transaction: Buffer.from(transaction.serialize()).toString("base64"),
    lastValidBlockHeight: latest.lastValidBlockHeight,
    requiredSigners: [creator.toBase58(), mint.toBase58()],
    estimatedCostLamports,
    simulationError,
    balanceLamports,
  };
}

export interface CheckedLaunch {
  transaction: VersionedTransaction;
  /** The transaction's own signature (the creator's), base58. */
  signature: string;
}

/**
 * Accepts only a fully signed coin-creation transaction for `mint`, paid and signed by `creator`.
 * The API relays launches for signed-in users; this keeps that relay from sending anything else.
 */
export function checkSignedLaunch(raw: Uint8Array, creator: string, mint: string): CheckedLaunch {
  let transaction: VersionedTransaction;
  try {
    transaction = VersionedTransaction.deserialize(raw);
  } catch {
    throw new Error("That is not a valid transaction.");
  }
  const message = transaction.message;
  if (message.addressTableLookups.length > 0) throw new Error("A launch transaction does not use address lookup tables.");
  const keys = message.staticAccountKeys;
  if (message.header.numRequiredSignatures !== 2 || keys[0]?.toBase58() !== creator || keys[1]?.toBase58() !== mint) {
    throw new Error("The transaction must be signed by exactly the signed-in wallet and the new mint.");
  }
  if (transaction.signatures.length !== 2 || transaction.signatures.some((signature) => signature.every((byte) => byte === 0))) {
    throw new Error("The transaction is not fully signed.");
  }
  let creates = 0;
  for (const instruction of message.compiledInstructions) {
    const program = keys[instruction.programIdIndex];
    // Compute-budget settings and wallet-added assertions do nothing but bound or guard the transaction.
    if (program?.equals(ComputeBudgetProgram.programId) || program?.equals(LIGHTHOUSE_PROGRAM)) continue;
    const isCreate =
      program?.equals(PUMP_PROGRAM) === true &&
      CREATE_V2_DISCRIMINATOR.every((byte, index) => instruction.data[index] === byte) &&
      keys[instruction.accountKeyIndexes[0] ?? -1]?.toBase58() === mint;
    if (!isCreate) throw new Error("The transaction contains something other than the coin creation.");
    creates += 1;
  }
  if (creates !== 1) throw new Error("The transaction must contain exactly one coin creation.");
  return { transaction, signature: bs58.encode(transaction.signatures[0]!) };
}

export type LaunchVerification = { status: "PENDING" } | { status: "FAILED"; reason: string } | { status: "CONFIRMED"; mint: string; creator: string; slot: number };

/** Confirms, from the finalized transaction itself, that `signature` created `mint` on Pump and was signed by `creator`. */
export async function verifyLaunch(reader: ChainReader, signature: string, mint: string, creator: string): Promise<LaunchVerification> {
  const tx = await reader.getTransaction(signature);
  if (!tx) return { status: "PENDING" };
  if (tx.err) return { status: "FAILED", reason: "The creation transaction failed on-chain." };
  const create = tx.instructions.find((ix) => ix.programId === PROGRAM_IDS.PUMP && CREATE_V2_DISCRIMINATOR.every((byte, i) => ix.data[i] === byte));
  if (!create) return { status: "FAILED", reason: "The transaction does not contain a Pump coin creation." };
  if (create.accounts[0] !== mint) return { status: "FAILED", reason: "The transaction created a different mint." };
  if (!tx.signers.includes(creator)) return { status: "FAILED", reason: "The transaction was not signed by this wallet." };
  return { status: "CONFIRMED", mint, creator, slot: tx.slot };
}
