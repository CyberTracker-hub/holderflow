import { assertNoViolations, validateFeeCollectionInstructions } from "@holderflow/security";
import { unpackAccount } from "@solana/spl-token";
import { ComputeBudgetProgram, TransactionMessage, VersionedTransaction, type AccountInfo, type Connection, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { PUMP_AMM_PROGRAM, PUMP_PROGRAM } from "./constants";
import { pumpSdk, pumpSwapSdk } from "./pumpSdk";
import type { ChainReader } from "./reader";
import { attachVaultSignature, type SigningIntent, type VaultSigner } from "./signer";
import { waitForConfirmation, type ConfirmationOutcome } from "./swap/adapter";

/** Creator fees Pump.fun holds for a coin's shareholders and has not paid out yet. */
export interface PendingCreatorFees {
  /** Lamports a distribution would pay out to all shareholders together right now. */
  distributableLamports: bigint;
  /** Whether Pump's program would accept a distribution right now. */
  canDistribute: boolean;
}

/** Creator fees of a paired coin waiting to be paid out, all in the pair token's base units. */
export interface PendingPairFees {
  quoteMint: PublicKey;
  quoteTokenProgram: PublicKey;
  /** Fees the bonding curve has counted but not yet moved to the creator vault. */
  unswept: bigint;
  /** Balance of the creator vault's pair-token account on the bonding-curve side. */
  curveSide: bigint;
  /** Balance of the creator vault's pair-token account on the PumpSwap side (after the coin has migrated). */
  poolSide: bigint;
  /**
   * Fees the coin's PumpSwap pool has counted for the creator and still holds in its own vault
   * (`Pool.creatorFees`). After the curve this is where most of them wait: the pool keeps them
   * until a sweep, and `poolSide` only fills when one runs. Zero while the coin is on the curve.
   */
  poolUnswept: bigint;
  accounts: { curveSide: PublicKey; poolSide: PublicKey };
}

/** Everything that is waiting for a paired coin's creator, wherever it sits, in the pair token. */
export const totalPendingPair = (waiting: PendingPairFees): bigint => waiting.unswept + waiting.curveSide + waiting.poolSide + waiting.poolUnswept;

/**
 * Where accrued creator fees come from. Production reads Pump.fun; tests use a fixture,
 * because the Pump programs cannot run in the local VM.
 */
export interface CreatorFeeSource {
  /** Waiting fees of a coin paired with something other than SOL, in the pair token. Null for a SOL-paired coin. */
  pendingPair?(mint: PublicKey): Promise<PendingPairFees | null>;
  pending(mint: PublicKey, vault: PublicKey): Promise<PendingCreatorFees>;
  /** The permissionless instructions that pay the accrued fees to the coin's shareholders. `payer` signs. */
  instructions(mint: PublicKey, payer: PublicKey): Promise<TransactionInstruction[]>;
  /**
   * Set only by the test fixture, whose instructions are not Pump's: the builder then skips
   * its own policy check. The production signer applies the policy regardless.
   */
  readonly fixture?: true;
}

/**
 * Pump.fun's own fee sharing, through the official SDK: `getMinimumDistributableFee` (a
 * simulated view of the program) and `buildDistributeCreatorFeesInstructions` (sweeps of
 * fees still on the curve or in the pool, consolidation for graduated coins, and
 * `distribute_creator_fees`). Nothing here chooses a destination or an amount: the coin's
 * on-chain sharing config decides who is paid.
 */
export class PumpCreatorFeeSource implements CreatorFeeSource {
  private readonly sdk: InstanceType<typeof pumpSdk.OnlinePumpSdk>;

  /**
   * @param options.pairing When true, a coin paired with something other than SOL is collected
   *   in its pair token. Off by default: nothing is read or built differently than before.
   */
  constructor(
    private readonly connection: Connection,
    private readonly options: { pairing?: boolean } = {},
  ) {
    this.sdk = new pumpSdk.OnlinePumpSdk(connection);
  }

  /**
   * The mint a coin is paired with when that is not SOL, read from its bonding curve. Pump's SDK
   * has to be told: without it, it builds the SOL instructions for any coin, and those would
   * collect nothing for a paired one.
   */
  private async pairMint(mint: PublicKey): Promise<PublicKey | null> {
    if (!this.options.pairing) return null;
    const curve = await this.connection.getAccountInfo(pumpSdk.bondingCurvePda(mint));
    if (!curve || !curve.owner.equals(PUMP_PROGRAM)) return null;
    const quoteMint = pumpSdk.PUMP_SDK.decodeBondingCurve(curve).quoteMint;
    return quoteMint && !pumpSdk.isLegacyQuoteMint(quoteMint) ? quoteMint : null;
  }

  /**
   * Creator fees of a paired coin that have not been paid out yet, in the pair token's base units.
   * Null for a SOL-paired coin (use `pending`) and when pairing is off.
   *
   * Pump's "minimum distributable fee" view only knows SOL, so this reads the three places the
   * fees sit: the curve's own counter of fees not yet swept, the creator vault's pair-token
   * account on the curve side, and the one on the PumpSwap side. The vault belongs to the
   * curve's creator of record, which for a coin with fee sharing is the sharing config.
   */
  async pendingPair(mint: PublicKey): Promise<PendingPairFees | null> {
    if (!this.options.pairing) return null;
    const curveAccount = await this.connection.getAccountInfo(pumpSdk.bondingCurvePda(mint));
    if (!curveAccount || !curveAccount.owner.equals(PUMP_PROGRAM)) return null;
    const curve = pumpSdk.PUMP_SDK.decodeBondingCurve(curveAccount);
    const quoteMint = curve.quoteMint;
    if (!quoteMint || pumpSdk.isLegacyQuoteMint(quoteMint)) return null;

    const mintAccount = await this.connection.getAccountInfo(quoteMint);
    if (!mintAccount) throw new Error("The pair token's mint was not found");
    const quoteTokenProgram = mintAccount.owner;
    const curveSideAccount = pumpSdk.quoteAta(pumpSdk.creatorVaultPda(curve.creator), quoteMint, quoteTokenProgram);
    const poolSideAccount = pumpSwapSdk.coinCreatorVaultAtaPda(pumpSwapSdk.coinCreatorVaultAuthorityPda(curve.creator), quoteMint, quoteTokenProgram);
    // The pool exists only once the coin has left the curve; before that it is not read.
    const poolKey = curve.complete ? pumpSdk.canonicalPumpPoolPdaWithQuote(mint, quoteMint) : null;
    const [curveSide, poolSide, poolAccount] = await this.connection.getMultipleAccountsInfo([curveSideAccount, poolSideAccount, ...(poolKey ? [poolKey] : [])]);
    const pool = poolAccount && poolAccount.owner.equals(PUMP_AMM_PROGRAM) ? pumpSwapSdk.PUMP_AMM_SDK.decodePool(poolAccount) : null;
    const amount = (account: AccountInfo<Buffer> | null, address: PublicKey): bigint => {
      if (!account) return 0n;
      const token = unpackAccount(address, account, quoteTokenProgram);
      if (!token.mint.equals(quoteMint)) throw new Error("A creator-vault account holds a different token than the coin's pair");
      return token.amount;
    };
    return {
      quoteMint,
      quoteTokenProgram,
      unswept: BigInt(curve.creatorFee?.toString() ?? "0"),
      curveSide: amount(curveSide ?? null, curveSideAccount),
      poolSide: amount(poolSide ?? null, poolSideAccount),
      poolUnswept: BigInt(pool?.creatorFees?.toString() ?? "0"),
      accounts: { curveSide: curveSideAccount, poolSide: poolSideAccount },
    };
  }

  async pending(mint: PublicKey, vault: PublicKey): Promise<PendingCreatorFees> {
    if (await this.pairMint(mint)) {
      // Pump's view of what can be paid out only knows SOL. A paired coin's waiting fees are read with `pendingPair`.
      throw new Error("Pending fees of a coin paired with something other than SOL are read with pendingPair, in the pair token");
    }
    // The view is simulated with the vault as fee payer: it exists and holds SOL.
    const result = await this.sdk.getMinimumDistributableFee(mint, vault);
    return { distributableLamports: BigInt(result.distributableFees.toString()), canDistribute: result.canDistribute };
  }

  async instructions(mint: PublicKey, payer: PublicKey): Promise<TransactionInstruction[]> {
    const quoteMint = await this.pairMint(mint);
    return (await this.sdk.buildDistributeCreatorFeesInstructions(mint, quoteMint ? { payer, quoteMint } : { payer })).instructions;
  }
}

export interface FeeCollectionParams {
  vault: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  /** Set for a coin paired with something other than SOL: its fees are paid out in this token. */
  quote?: { mint: PublicKey; tokenProgram: PublicKey };
  computeUnitPriceMicroLamports: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

/** Builds the collection transaction and checks it against the same policy the signer enforces. */
export function buildFeeCollectionTransaction(params: FeeCollectionParams, collect: readonly TransactionInstruction[], blockhash: string, computeUnitLimit: number, fixture = false): VersionedTransaction {
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(computeUnitLimit, params.maxComputeUnits) }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: params.computeUnitPriceMicroLamports }),
    ...collect,
  ];
  if (!fixture) {
    assertNoViolations(
    validateFeeCollectionInstructions(instructions, {
      vault: params.vault,
      mint: params.mint,
      sharingConfig: pumpSdk.feeSharingConfigPda(params.mint),
      pool: pumpSwapSdk.canonicalPumpPoolPda(params.mint),
      pumpProgram: PUMP_PROGRAM,
      pumpAmmProgram: PUMP_AMM_PROGRAM,
      maxPriorityFeeMicroLamports: params.maxPriorityFeeMicroLamports,
      maxComputeUnits: params.maxComputeUnits,
    }),
    );
  }
  return new VersionedTransaction(new TransactionMessage({ payerKey: params.vault, recentBlockhash: blockhash, instructions }).compileToV0Message());
}

export interface SendFeeCollectionInput {
  runtime: { reader: ChainReader; signer: VaultSigner; sleep?: (ms: number) => Promise<void> };
  source: CreatorFeeSource;
  params: FeeCollectionParams;
  keyId: string;
  campaignId: string;
  /** Persist the signature BEFORE broadcast, so an interrupted run is reconciled, never resent. */
  onSigned: (submission: { signature: string; lastValidBlockHeight: number }) => Promise<void>;
}

export type FeeCollectionOutcome =
  | { status: "SIMULATION_FAILED"; error: string }
  | { status: "SIGNING_REJECTED"; error: string }
  | { status: ConfirmationOutcome; signature: string };

/** Builds, simulates, signs, persists, broadcasts and waits for one fee collection. */
export async function sendFeeCollection(input: SendFeeCollectionInput): Promise<FeeCollectionOutcome> {
  const { runtime, params } = input;
  const collect = await input.source.instructions(params.mint, params.vault);
  const latest = await runtime.reader.getLatestBlockhash();

  const fixture = input.source.fixture === true;
  const probe = buildFeeCollectionTransaction(params, collect, latest.blockhash, params.maxComputeUnits, fixture);
  const simulation = await runtime.reader.simulate(probe, []);
  if (simulation.err) return { status: "SIMULATION_FAILED", error: JSON.stringify(simulation.err) };
  const limit = Math.min(params.maxComputeUnits, Math.ceil((simulation.unitsConsumed ?? params.maxComputeUnits) * 1.2) + 2_000);
  const transaction = buildFeeCollectionTransaction(params, collect, latest.blockhash, limit, fixture);

  const intent: SigningIntent = {
    kind: "COLLECT_FEES",
    campaignId: input.campaignId,
    mint: params.mint.toBase58(),
    tokenProgram: params.tokenProgram.toBase58(),
    ...(params.quote ? { quoteMint: params.quote.mint.toBase58(), quoteTokenProgram: params.quote.tokenProgram.toBase58() } : {}),
  };
  let signature: string;
  try {
    signature = await runtime.signer.sign({ keyId: input.keyId, transaction: Buffer.from(transaction.serialize()).toString("base64"), intent });
    attachVaultSignature(transaction, params.vault, signature);
  } catch (error) {
    return { status: "SIGNING_REJECTED", error: (error as Error).message };
  }

  await input.onSigned({ signature, lastValidBlockHeight: latest.lastValidBlockHeight });
  try {
    await runtime.reader.send(transaction.serialize());
  } catch {
    // The broadcast may or may not have reached a leader. Confirmation resolves it as
    // CONFIRMED, EXPIRED or UNKNOWN — never a blind resend.
  }
  return { status: await waitForConfirmation(runtime, signature, latest.lastValidBlockHeight), signature };
}
