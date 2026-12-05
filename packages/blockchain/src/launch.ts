import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { PROGRAM_IDS } from "./constants";
import { pumpSdk } from "./pumpSdk";
import type { ChainReader } from "./reader";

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
}

export interface PreparedLaunch {
  /** base64 unsigned v0 transaction. Required signers: creator wallet and the mint keypair. */
  transaction: string;
  lastValidBlockHeight: number;
  requiredSigners: string[];
  /** Lamports the creator's balance drops by in simulation (rent + fees); null when simulation was not possible. */
  estimatedCostLamports: string | null;
  simulationError: string | null;
}

/**
 * Builds the Pump.fun coin-creation transaction with the official SDK's
 * `createV2Instruction` (SOL-paired, no mayhem mode, no initial buy). The transaction is
 * returned unsigned: only the user's wallet and their locally generated mint keypair sign.
 */
export async function prepareLaunch(reader: ChainReader, input: PrepareLaunchInput): Promise<PreparedLaunch> {
  const creator = new PublicKey(input.creator);
  const mint = new PublicKey(input.mint);
  if (await reader.getAccount(mint)) throw new Error("The mint address is already in use; generate a new mint keypair.");

  const instruction = await pumpSdk.PUMP_SDK.createV2Instruction({ mint, name: input.name, symbol: input.symbol, uri: input.uri, creator, user: creator, mayhemMode: false });
  const latest = await reader.getLatestBlockhash();
  const message = new TransactionMessage({
    payerKey: creator,
    recentBlockhash: latest.blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: CREATE_COMPUTE_UNITS }), instruction],
  }).compileToV0Message();
  const transaction = new VersionedTransaction(message);

  let estimatedCostLamports: string | null = null;
  let simulationError: string | null = null;
  try {
    const before = await reader.getBalance(creator);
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
  };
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
