import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";

/**
 * Instruction allowlists. Every transaction a campaign vault signs is decoded and
 * checked instruction by instruction — in the worker before requesting a signature and
 * again, independently, inside the signing service. A transaction built by a third
 * party (e.g. a swap API) is never signed on trust.
 */

export interface DistributionPolicy {
  vault: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  decimals: number;
  amountPerRecipient: bigint;
  /**
   * Planned amount per recipient wallet, for rounds that pay different amounts (holders,
   * in proportion to what they hold). When present it replaces `amountPerRecipient`, and
   * every allowed recipient must have a positive entry.
   */
  amounts?: ReadonlyMap<string, bigint>;
  /** Wallets (owners, not token accounts) that may be paid by this transaction. */
  allowedRecipients: ReadonlySet<string>;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

export interface SwapPolicy {
  vault: PublicKey;
  /** The only token the vault may acquire. */
  mint: PublicKey;
  tokenProgram: PublicKey;
  /** Programs that may appear as top-level instructions, in addition to the built-in set. */
  venuePrograms: ReadonlySet<string>;
  /** Upper bound on lamports wrapped into the vault's own wSOL account. */
  maxWrapLamports: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

export type Violation = { index: number; rule: string; detail: string };

const u64 = (data: Uint8Array, offset: number): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);
const u32 = (data: Uint8Array, offset: number): number => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(offset, true);
const key = (ix: TransactionInstruction, i: number): PublicKey | undefined => ix.keys[i]?.pubkey;
const isTokenProgram = (p: PublicKey) => p.equals(TOKEN_PROGRAM_ID) || p.equals(TOKEN_2022_PROGRAM_ID);

function checkComputeBudget(ix: TransactionInstruction, index: number, maxPrice: bigint, maxUnits: number): Violation[] {
  const tag = ix.data[0];
  if (tag === 2 && ix.data.length === 5) {
    return u32(ix.data, 1) <= maxUnits ? [] : [{ index, rule: "COMPUTE_UNIT_LIMIT", detail: `limit ${u32(ix.data, 1)} exceeds ${maxUnits}` }];
  }
  if (tag === 3 && ix.data.length === 9) {
    return u64(ix.data, 1) <= maxPrice ? [] : [{ index, rule: "PRIORITY_FEE_CAP", detail: `price ${u64(ix.data, 1)} exceeds ${maxPrice}` }];
  }
  return [{ index, rule: "COMPUTE_BUDGET_INSTRUCTION", detail: `unsupported compute budget instruction ${tag}` }];
}

/** Only the vault may sign, and nobody else's signature may be required. */
function checkSigners(instructions: readonly TransactionInstruction[], vault: PublicKey): Violation[] {
  const violations: Violation[] = [];
  instructions.forEach((ix, index) => {
    for (const meta of ix.keys) {
      if (meta.isSigner && !meta.pubkey.equals(vault)) {
        violations.push({ index, rule: "UNEXPECTED_SIGNER", detail: meta.pubkey.toBase58() });
      }
    }
  });
  return violations;
}

/**
 * A distribution transaction may contain only:
 *   - compute budget instructions within caps,
 *   - idempotent associated-token-account creation for an allowed recipient and the campaign mint,
 *   - TransferChecked of exactly the planned amount (`amounts` for that recipient, else
 *     `amountPerRecipient`) from the vault's token account to that recipient.
 * Each recipient may be paid at most once per transaction.
 */
export function validateDistributionInstructions(instructions: readonly TransactionInstruction[], policy: DistributionPolicy): Violation[] {
  const violations = checkSigners(instructions, policy.vault);
  const vaultAta = getAssociatedTokenAddressSync(policy.mint, policy.vault, true, policy.tokenProgram);
  const paid = new Set<string>();
  const ataFor = (owner: string) => getAssociatedTokenAddressSync(policy.mint, new PublicKey(owner), false, policy.tokenProgram);
  const recipientByAta = new Map([...policy.allowedRecipients].map((owner) => [ataFor(owner).toBase58(), owner]));

  if (!isTokenProgram(policy.tokenProgram)) violations.push({ index: -1, rule: "TOKEN_PROGRAM", detail: "policy token program is not an SPL token program" });
  if (policy.amounts) {
    for (const owner of policy.allowedRecipients) {
      if (!((policy.amounts.get(owner) ?? 0n) > 0n)) violations.push({ index: -1, rule: "PLANNED_AMOUNT", detail: `no positive planned amount for ${owner}` });
    }
  }

  instructions.forEach((ix, index) => {
    if (ix.programId.equals(ComputeBudgetProgram.programId)) {
      violations.push(...checkComputeBudget(ix, index, policy.maxPriorityFeeMicroLamports, policy.maxComputeUnits));
      return;
    }

    if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      const [payer, ata, owner, mint, , tokenProgram] = [0, 1, 2, 3, 4, 5].map((i) => key(ix, i));
      const okShape = ix.data.length === 1 && ix.data[0] === 1 && ix.keys.length === 6;
      if (!okShape) violations.push({ index, rule: "ATA_INSTRUCTION", detail: "only CreateIdempotent is allowed" });
      else if (!payer?.equals(policy.vault)) violations.push({ index, rule: "ATA_PAYER", detail: "payer must be the vault" });
      else if (!mint?.equals(policy.mint)) violations.push({ index, rule: "ATA_MINT", detail: "wrong mint" });
      else if (!tokenProgram?.equals(policy.tokenProgram)) violations.push({ index, rule: "ATA_TOKEN_PROGRAM", detail: "wrong token program" });
      else if (!owner || !policy.allowedRecipients.has(owner.toBase58())) violations.push({ index, rule: "ATA_OWNER", detail: "owner is not a selected recipient" });
      else if (!ata?.equals(ataFor(owner.toBase58()))) violations.push({ index, rule: "ATA_ADDRESS", detail: "address is not the canonical ATA" });
      return;
    }

    if (ix.programId.equals(policy.tokenProgram)) {
      const [source, mint, destination, authority] = [0, 1, 2, 3].map((i) => key(ix, i));
      if (ix.data[0] !== 12 || ix.data.length !== 10 || ix.keys.length !== 4) {
        violations.push({ index, rule: "TOKEN_INSTRUCTION", detail: "only TransferChecked is allowed" });
        return;
      }
      const amount = u64(ix.data, 1);
      const owner = destination ? recipientByAta.get(destination.toBase58()) : undefined;
      if (!source?.equals(vaultAta)) violations.push({ index, rule: "TRANSFER_SOURCE", detail: "source must be the vault token account" });
      if (!mint?.equals(policy.mint)) violations.push({ index, rule: "TRANSFER_MINT", detail: "wrong mint" });
      if (!authority?.equals(policy.vault)) violations.push({ index, rule: "TRANSFER_AUTHORITY", detail: "authority must be the vault" });
      if (ix.data[9] !== policy.decimals) violations.push({ index, rule: "TRANSFER_DECIMALS", detail: "wrong decimals" });
      const planned = policy.amounts ? (owner ? policy.amounts.get(owner) : undefined) : policy.amountPerRecipient;
      if (planned === undefined || amount !== planned) violations.push({ index, rule: "TRANSFER_AMOUNT", detail: `amount ${amount} differs from the planned amount` });
      if (!owner) violations.push({ index, rule: "TRANSFER_DESTINATION", detail: "destination is not a selected recipient's token account" });
      else if (paid.has(owner)) violations.push({ index, rule: "DUPLICATE_RECIPIENT", detail: owner });
      else paid.add(owner);
      return;
    }

    violations.push({ index, rule: "PROGRAM_NOT_ALLOWED", detail: ix.programId.toBase58() });
  });

  return violations;
}

/**
 * A swap transaction may contain only:
 *   - compute budget instructions within caps,
 *   - creation of the vault's OWN associated token accounts,
 *   - wrapping SOL into the vault's own wSOL account (System transfer + SyncNative),
 *   - closing the vault's own wSOL account back to the vault,
 *   - instructions of explicitly approved venue programs.
 * It may never transfer, approve or re-assign tokens or lamports to any other party at
 * the top level. What the venue program itself does is bounded by simulation: the
 * executor and the signer both require SOL out ≤ budget and tokens in ≥ minimum.
 */
export function validateSwapInstructions(instructions: readonly TransactionInstruction[], policy: SwapPolicy): Violation[] {
  const violations = checkSigners(instructions, policy.vault);
  const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, policy.vault, true, TOKEN_PROGRAM_ID);
  const allowedAtaMints = [NATIVE_MINT.toBase58(), policy.mint.toBase58()];
  let wrapped = 0n;
  let venueInstructions = 0;

  instructions.forEach((ix, index) => {
    const program = ix.programId;

    if (program.equals(ComputeBudgetProgram.programId)) {
      violations.push(...checkComputeBudget(ix, index, policy.maxPriorityFeeMicroLamports, policy.maxComputeUnits));
      return;
    }

    if (program.equals(SystemProgram.programId)) {
      const isTransfer = ix.data.length === 12 && u32(ix.data, 0) === 2;
      if (!isTransfer) violations.push({ index, rule: "SYSTEM_INSTRUCTION", detail: "only a transfer into the vault's own wSOL account is allowed" });
      else if (!key(ix, 0)?.equals(policy.vault) || !key(ix, 1)?.equals(wsolAta)) {
        violations.push({ index, rule: "SYSTEM_TRANSFER_DESTINATION", detail: "lamports may only be wrapped into the vault's own wSOL account" });
      } else wrapped += u64(ix.data, 4);
      return;
    }

    if (program.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      const [payer, , owner, mint] = [0, 1, 2, 3].map((i) => key(ix, i));
      const okShape = (ix.data.length === 0 || (ix.data.length === 1 && (ix.data[0] === 0 || ix.data[0] === 1))) && ix.keys.length === 6;
      if (!okShape) violations.push({ index, rule: "ATA_INSTRUCTION", detail: "only Create/CreateIdempotent is allowed" });
      else if (!payer?.equals(policy.vault) || !owner?.equals(policy.vault)) violations.push({ index, rule: "ATA_OWNER", detail: "token accounts may only be created for the vault itself" });
      else if (!mint || !allowedAtaMints.includes(mint.toBase58())) violations.push({ index, rule: "ATA_MINT", detail: "only wSOL and the campaign mint are allowed" });
      return;
    }

    if (isTokenProgram(program)) {
      const tag = ix.data[0];
      if (tag === 17 && key(ix, 0)?.equals(wsolAta)) return; // SyncNative on own wSOL account
      if (tag === 9 && key(ix, 0)?.equals(wsolAta) && key(ix, 1)?.equals(policy.vault) && key(ix, 2)?.equals(policy.vault)) return; // close own wSOL → vault
      violations.push({ index, rule: "TOKEN_INSTRUCTION", detail: `top-level token instruction ${tag} is not allowed in a swap` });
      return;
    }

    if (policy.venuePrograms.has(program.toBase58())) {
      venueInstructions++;
      return;
    }

    violations.push({ index, rule: "PROGRAM_NOT_ALLOWED", detail: program.toBase58() });
  });

  if (wrapped > policy.maxWrapLamports) violations.push({ index: -1, rule: "WRAP_LIMIT", detail: `wraps ${wrapped} lamports, limit ${policy.maxWrapLamports}` });
  if (venueInstructions === 0) violations.push({ index: -1, rule: "NO_VENUE_INSTRUCTION", detail: "transaction contains no swap instruction" });
  return violations;
}

/** Rules for the two things a vault may do with a pair token: buy its own coin with it, or exchange it for SOL. */
export interface PairSwapPolicy {
  vault: PublicKey;
  /** The campaign's own coin. */
  mint: PublicKey;
  /** The pair token being spent. Never the coin itself and never SOL. */
  quoteMint: PublicKey;
  /**
   * BUY: the pair token buys the coin. One token account of the pair token may be created for
   * someone else (Pump.fun's fee recipient), because Pump.fun's purchase requires it to exist.
   * CONVERT: the pair token is exchanged for SOL, which may be unwrapped into the vault.
   */
  direction: "BUY" | "CONVERT";
  venuePrograms: ReadonlySet<string>;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

/**
 * A pair-token transaction may contain: compute-budget settings within limits, the creation of
 * token accounts (the vault's own, for the mints this direction uses), the venue's own
 * instructions and, when converting, the unwrapping of the vault's own wSOL account into the
 * vault. Nothing else: no transfer of SOL, no top-level token transfer, approval or authority
 * change. Where the tokens end up is checked separately, by simulating the transaction.
 */
export function validatePairSwapInstructions(instructions: readonly TransactionInstruction[], policy: PairSwapPolicy): Violation[] {
  const violations = checkSigners(instructions, policy.vault);
  if (policy.quoteMint.equals(policy.mint)) violations.push({ index: -1, rule: "QUOTE_IS_COIN", detail: "the pair token cannot be the campaign's own coin" });
  if (policy.quoteMint.equals(NATIVE_MINT)) violations.push({ index: -1, rule: "QUOTE_IS_SOL", detail: "a coin paired with SOL uses the ordinary purchase" });
  const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, policy.vault, true, TOKEN_PROGRAM_ID);
  const ownMints = policy.direction === "BUY" ? [policy.mint.toBase58(), policy.quoteMint.toBase58()] : [policy.quoteMint.toBase58(), NATIVE_MINT.toBase58()];
  let venueInstructions = 0;
  let foreignAccounts = 0;

  instructions.forEach((ix, index) => {
    const program = ix.programId;

    if (program.equals(ComputeBudgetProgram.programId)) {
      violations.push(...checkComputeBudget(ix, index, policy.maxPriorityFeeMicroLamports, policy.maxComputeUnits));
      return;
    }

    if (program.equals(SystemProgram.programId)) {
      violations.push({ index, rule: "SYSTEM_INSTRUCTION", detail: "a pair-token transaction never moves SOL out of the vault" });
      return;
    }

    if (program.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      const [payer, , owner, mint] = [0, 1, 2, 3].map((i) => key(ix, i));
      const idempotent = ix.data.length === 1 && ix.data[0] === 1;
      const okShape = (ix.data.length === 0 || (ix.data.length === 1 && (ix.data[0] === 0 || ix.data[0] === 1))) && ix.keys.length === 6;
      if (!okShape) violations.push({ index, rule: "ATA_INSTRUCTION", detail: "only Create/CreateIdempotent is allowed" });
      else if (!payer?.equals(policy.vault)) violations.push({ index, rule: "ATA_OWNER", detail: "the vault must be the payer" });
      else if (owner?.equals(policy.vault)) {
        if (!mint || !ownMints.includes(mint.toBase58())) violations.push({ index, rule: "ATA_MINT", detail: "the vault may only open accounts for the mints this transaction uses" });
      } else if (policy.direction === "BUY" && idempotent && mint?.equals(policy.quoteMint)) {
        foreignAccounts++;
        if (foreignAccounts > 1) violations.push({ index, rule: "ATA_OWNER", detail: "at most one pair-token account may be opened for another owner" });
      } else violations.push({ index, rule: "ATA_OWNER", detail: "token accounts may only be created for the vault itself" });
      return;
    }

    if (isTokenProgram(program)) {
      const tag = ix.data[0];
      // Unwrapping the vault's own wSOL account into the vault: how converted SOL arrives.
      if (policy.direction === "CONVERT" && tag === 9 && key(ix, 0)?.equals(wsolAta) && key(ix, 1)?.equals(policy.vault) && key(ix, 2)?.equals(policy.vault)) return;
      violations.push({ index, rule: "TOKEN_INSTRUCTION", detail: `top-level token instruction ${tag} is not allowed in a pair-token transaction` });
      return;
    }

    if (policy.venuePrograms.has(program.toBase58())) {
      venueInstructions++;
      return;
    }

    violations.push({ index, rule: "PROGRAM_NOT_ALLOWED", detail: program.toBase58() });
  });

  if (venueInstructions === 0) violations.push({ index: -1, rule: "NO_VENUE_INSTRUCTION", detail: "transaction contains no swap instruction" });
  return violations;
}

export interface RefundPolicy {
  vault: PublicKey;
  /** The creator wallet bound to the vault when its key was created. The only party a refund may pay. */
  creator: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  decimals: number;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

/**
 * A refund returns what a closed campaign's vault still holds to its creator. The
 * transaction may contain only:
 *   - compute budget instructions within caps,
 *   - idempotent creation of the creator's own associated token account for the campaign mint,
 *   - one TransferChecked from the vault's token account to that account,
 *   - closing the vault's token account back to the vault,
 *   - one System transfer of lamports from the vault to the creator.
 * No other destination exists in this policy, so a refund cannot be pointed anywhere else.
 */
export function validateRefundInstructions(instructions: readonly TransactionInstruction[], policy: RefundPolicy): Violation[] {
  const violations = checkSigners(instructions, policy.vault);
  if (!isTokenProgram(policy.tokenProgram)) violations.push({ index: -1, rule: "TOKEN_PROGRAM", detail: "policy token program is not an SPL token program" });
  const vaultAta = getAssociatedTokenAddressSync(policy.mint, policy.vault, true, policy.tokenProgram);
  const creatorAta = getAssociatedTokenAddressSync(policy.mint, policy.creator, true, policy.tokenProgram);
  let solTransfers = 0;
  let tokenTransfers = 0;
  let closes = 0;

  instructions.forEach((ix, index) => {
    if (ix.programId.equals(ComputeBudgetProgram.programId)) {
      violations.push(...checkComputeBudget(ix, index, policy.maxPriorityFeeMicroLamports, policy.maxComputeUnits));
      return;
    }

    if (ix.programId.equals(SystemProgram.programId)) {
      const isTransfer = ix.data.length === 12 && u32(ix.data, 0) === 2 && ix.keys.length === 2;
      if (!isTransfer) violations.push({ index, rule: "SYSTEM_INSTRUCTION", detail: "only a transfer to the creator is allowed" });
      else if (!key(ix, 0)?.equals(policy.vault)) violations.push({ index, rule: "REFUND_SOURCE", detail: "lamports must come from the vault" });
      else if (!key(ix, 1)?.equals(policy.creator)) violations.push({ index, rule: "REFUND_DESTINATION", detail: "lamports may only be sent to the campaign creator" });
      else if (++solTransfers > 1) violations.push({ index, rule: "DUPLICATE_INSTRUCTION", detail: "more than one lamport transfer" });
      return;
    }

    if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      const [payer, ata, owner, mint, , tokenProgram] = [0, 1, 2, 3, 4, 5].map((i) => key(ix, i));
      const okShape = ix.data.length === 1 && ix.data[0] === 1 && ix.keys.length === 6;
      if (!okShape) violations.push({ index, rule: "ATA_INSTRUCTION", detail: "only CreateIdempotent is allowed" });
      else if (!payer?.equals(policy.vault)) violations.push({ index, rule: "ATA_PAYER", detail: "payer must be the vault" });
      else if (!owner?.equals(policy.creator)) violations.push({ index, rule: "ATA_OWNER", detail: "token accounts may only be created for the campaign creator" });
      else if (!mint?.equals(policy.mint)) violations.push({ index, rule: "ATA_MINT", detail: "wrong mint" });
      else if (!tokenProgram?.equals(policy.tokenProgram)) violations.push({ index, rule: "ATA_TOKEN_PROGRAM", detail: "wrong token program" });
      else if (!ata?.equals(creatorAta)) violations.push({ index, rule: "ATA_ADDRESS", detail: "address is not the creator's canonical ATA" });
      return;
    }

    if (ix.programId.equals(policy.tokenProgram)) {
      const tag = ix.data[0];
      if (tag === 12 && ix.data.length === 10 && ix.keys.length === 4) {
        const [source, mint, destination, authority] = [0, 1, 2, 3].map((i) => key(ix, i));
        if (!source?.equals(vaultAta)) violations.push({ index, rule: "TRANSFER_SOURCE", detail: "source must be the vault token account" });
        if (!mint?.equals(policy.mint)) violations.push({ index, rule: "TRANSFER_MINT", detail: "wrong mint" });
        if (!authority?.equals(policy.vault)) violations.push({ index, rule: "TRANSFER_AUTHORITY", detail: "authority must be the vault" });
        if (ix.data[9] !== policy.decimals) violations.push({ index, rule: "TRANSFER_DECIMALS", detail: "wrong decimals" });
        if (!destination?.equals(creatorAta)) violations.push({ index, rule: "REFUND_DESTINATION", detail: "tokens may only be sent to the campaign creator's token account" });
        if (++tokenTransfers > 1) violations.push({ index, rule: "DUPLICATE_INSTRUCTION", detail: "more than one token transfer" });
        return;
      }
      if (tag === 9 && ix.data.length === 1 && ix.keys.length === 3) {
        if (!key(ix, 0)?.equals(vaultAta) || !key(ix, 1)?.equals(policy.vault) || !key(ix, 2)?.equals(policy.vault)) {
          violations.push({ index, rule: "CLOSE_ACCOUNT", detail: "only the vault's own token account may be closed, back to the vault" });
        } else if (++closes > 1) violations.push({ index, rule: "DUPLICATE_INSTRUCTION", detail: "more than one close" });
        return;
      }
      violations.push({ index, rule: "TOKEN_INSTRUCTION", detail: `token instruction ${tag} is not allowed in a refund` });
      return;
    }

    violations.push({ index, rule: "PROGRAM_NOT_ALLOWED", detail: ix.programId.toBase58() });
  });

  if (solTransfers + tokenTransfers + closes === 0) violations.push({ index: -1, rule: "EMPTY_REFUND", detail: "transaction returns nothing to the creator" });
  return violations;
}

export class PolicyViolationError extends Error {
  constructor(public readonly violations: Violation[]) {
    super(`Transaction rejected by policy: ${violations.map((v) => `#${v.index} ${v.rule} (${v.detail})`).join("; ")}`);
    this.name = "PolicyViolationError";
  }
}

export function assertNoViolations(violations: Violation[]): void {
  if (violations.length > 0) throw new PolicyViolationError(violations);
}

export interface FeeCollectionPolicy {
  vault: PublicKey;
  mint: PublicKey;
  /** Pump's fee-sharing config account of `mint`: the "creator" its fees accrue to. */
  sharingConfig: PublicKey;
  /**
   * The coin's canonical PumpSwap pool (an address derived from `mint`). Once a coin has left
   * the bonding curve, Pump's pool-side fee sweep names the pool and neither the mint nor the
   * sharing config, so the pool is what ties that instruction to this coin.
   */
  pool: PublicKey;
  pumpProgram: PublicKey;
  pumpAmmProgram: PublicKey;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

/**
 * Anchor instruction discriminators (first 8 bytes of sha256("global:<name>")) of the
 * permissionless Pump instructions that move a coin's accrued creator fees towards its
 * shareholders. None of them takes an amount or a destination from the caller: where the
 * money goes is fixed by the coin's on-chain fee-sharing config.
 */
const FEE_COLLECTION_INSTRUCTIONS = {
  pump: [
    [32, 246, 191, 52, 8, 201, 73, 186], // sweep_creator_fee
    [165, 114, 103, 0, 121, 206, 247, 81], // distribute_creator_fees
    [255, 203, 19, 79, 244, 68, 8, 159], // distribute_creator_fees_v2
  ],
  pumpAmm: [
    [32, 246, 191, 52, 8, 201, 73, 186], // sweep_creator_fee (pool)
    [139, 52, 134, 85, 228, 229, 108, 241], // transfer_creator_fees_to_pump
    [1, 33, 78, 185, 33, 67, 44, 92], // transfer_creator_fees_to_pump_v2
  ],
} as const;

/**
 * A fee-collection transaction may contain only:
 *   - compute budget instructions within caps,
 *   - the Pump and Pump AMM instructions listed above, each referring to this campaign's
 *     mint or to its fee-sharing config; a Pump AMM instruction may instead refer to the
 *     coin's own pool.
 * The vault only pays the network fee (and, at most, a small rent top-up the sweep asks of its
 * payer). The signer additionally bounds what the transaction may cost the vault by simulation.
 */
export function validateFeeCollectionInstructions(instructions: readonly TransactionInstruction[], policy: FeeCollectionPolicy): Violation[] {
  const violations = checkSigners(instructions, policy.vault);
  let collects = 0;
  instructions.forEach((ix, index) => {
    if (ix.programId.equals(ComputeBudgetProgram.programId)) {
      violations.push(...checkComputeBudget(ix, index, policy.maxPriorityFeeMicroLamports, policy.maxComputeUnits));
      return;
    }
    const onAmm = ix.programId.equals(policy.pumpAmmProgram);
    const allowed = ix.programId.equals(policy.pumpProgram) ? FEE_COLLECTION_INSTRUCTIONS.pump : onAmm ? FEE_COLLECTION_INSTRUCTIONS.pumpAmm : null;
    if (!allowed) {
      violations.push({ index, rule: "PROGRAM_NOT_ALLOWED", detail: ix.programId.toBase58() });
      return;
    }
    if (!allowed.some((discriminator) => discriminator.every((byte, i) => ix.data[i] === byte))) {
      violations.push({ index, rule: "PUMP_INSTRUCTION", detail: "only creator-fee sweep, consolidation and distribution are allowed" });
      return;
    }
    if (!ix.keys.some((meta) => meta.pubkey.equals(policy.mint) || meta.pubkey.equals(policy.sharingConfig) || (onAmm && meta.pubkey.equals(policy.pool)))) {
      violations.push({ index, rule: "OTHER_COIN", detail: "instruction does not refer to this campaign's coin" });
      return;
    }
    collects += 1;
  });
  if (collects === 0) violations.push({ index: -1, rule: "NOTHING_TO_COLLECT", detail: "no fee-collection instruction" });
  return violations;
}

export interface BurnPolicy {
  vault: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  decimals: number;
  /** Exactly this many base units may be burned. */
  amount: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

/** SPL Token / Token-2022 `BurnChecked`: tag 15, u64 amount, u8 decimals; accounts [token account, mint, authority]. */
const BURN_CHECKED_TAG = 15;

/**
 * A burn transaction may contain only compute budget instructions within caps and exactly one
 * `BurnChecked` of the declared amount, from the vault's own token account of the campaign
 * mint, authorised by the vault. Burning destroys tokens; it cannot send them anywhere.
 */
export function validateBurnInstructions(instructions: readonly TransactionInstruction[], policy: BurnPolicy): Violation[] {
  const violations = checkSigners(instructions, policy.vault);
  if (!isTokenProgram(policy.tokenProgram)) violations.push({ index: -1, rule: "TOKEN_PROGRAM", detail: "policy token program is not an SPL token program" });
  if (policy.amount <= 0n) violations.push({ index: -1, rule: "BURN_AMOUNT", detail: "the declared amount must be positive" });
  const vaultAta = getAssociatedTokenAddressSync(policy.mint, policy.vault, true, policy.tokenProgram);
  let burns = 0;
  instructions.forEach((ix, index) => {
    if (ix.programId.equals(ComputeBudgetProgram.programId)) {
      violations.push(...checkComputeBudget(ix, index, policy.maxPriorityFeeMicroLamports, policy.maxComputeUnits));
      return;
    }
    if (!ix.programId.equals(policy.tokenProgram)) {
      violations.push({ index, rule: "PROGRAM_NOT_ALLOWED", detail: ix.programId.toBase58() });
      return;
    }
    if (ix.data[0] !== BURN_CHECKED_TAG || ix.data.length !== 10) {
      violations.push({ index, rule: "TOKEN_INSTRUCTION", detail: "only BurnChecked is allowed" });
      return;
    }
    const [account, mint, authority] = ix.keys.map((k) => k.pubkey);
    if (!account?.equals(vaultAta)) violations.push({ index, rule: "BURN_SOURCE", detail: "must burn from the vault's own token account" });
    if (!mint?.equals(policy.mint)) violations.push({ index, rule: "BURN_MINT", detail: "wrong mint" });
    if (!authority?.equals(policy.vault)) violations.push({ index, rule: "BURN_AUTHORITY", detail: "authority must be the vault" });
    if (ix.data[9] !== policy.decimals) violations.push({ index, rule: "BURN_DECIMALS", detail: "wrong decimals" });
    if (u64(ix.data, 1) !== policy.amount) violations.push({ index, rule: "BURN_AMOUNT", detail: `amount ${u64(ix.data, 1)} differs from the declared amount` });
    burns += 1;
  });
  if (burns !== 1) violations.push({ index: -1, rule: "BURN_COUNT", detail: "exactly one burn is allowed" });
  return violations;
}

export interface LpDepositPolicy {
  vault: PublicKey;
  /** The dam's own coin: the pool's base mint. */
  mint: PublicKey;
  /** What the pool trades the coin against. SOL pools: the wrapped-SOL mint. */
  quoteMint: PublicKey;
  /** The coin's own pool and that pool's LP mint. The signer derives both itself; it never takes them from the request. */
  pool: PublicKey;
  lpMint: PublicKey;
  ammProgram: PublicKey;
  /** SOL pools only: at most this many lamports may be wrapped for the deposit. Other pools: nothing is wrapped. */
  maxWrapLamports: bigint;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
}

/** Anchor discriminator of PumpSwap's `deposit` (pump_amm IDL): lp_token_amount_out, max_base_amount_in, max_quote_amount_in. */
export const AMM_DEPOSIT_DISCRIMINATOR = [242, 35, 198, 137, 82, 225, 242, 182] as const;
/** Positions in `deposit`'s account list. */
const DEPOSIT_ACCOUNTS = { pool: 0, user: 2, baseMint: 3, quoteMint: 4, lpMint: 5, userBase: 6, userQuote: 7, userLp: 8 } as const;

/** What a `deposit` instruction asks for, read from its data. Null when the data is not a deposit. */
export function readDepositArgs(ix: TransactionInstruction): { lpOut: bigint; maxBaseIn: bigint; maxQuoteIn: bigint } | null {
  if (ix.data.length !== 32 || !AMM_DEPOSIT_DISCRIMINATOR.every((byte, i) => ix.data[i] === byte)) return null;
  return { lpOut: u64(ix.data, 8), maxBaseIn: u64(ix.data, 16), maxQuoteIn: u64(ix.data, 24) };
}

/**
 * A liquidity deposit may contain only:
 *   - compute budget instructions within caps,
 *   - the creation of the vault's own token accounts for the coin, the quote token and the LP token,
 *   - for a SOL pool: wrapping lamports into the vault's own wSOL account (bounded), and closing
 *     that account back into the vault,
 *   - exactly one PumpSwap `deposit` into the coin's own pool, with the vault as the depositor
 *     and the vault's own token accounts as the source and as the place the LP tokens arrive.
 * No withdrawal, no trade, no transfer, no approval and no authority change. What the deposit
 * takes and what it returns is bounded separately, by simulating the transaction.
 */
export function validateLpDepositInstructions(instructions: readonly TransactionInstruction[], policy: LpDepositPolicy): Violation[] {
  const violations = checkSigners(instructions, policy.vault);
  if (policy.quoteMint.equals(policy.mint)) violations.push({ index: -1, rule: "QUOTE_IS_COIN", detail: "a pool cannot trade a coin against itself" });
  const solPool = policy.quoteMint.equals(NATIVE_MINT);
  const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, policy.vault, true, TOKEN_PROGRAM_ID);
  const ownMints = [policy.mint.toBase58(), policy.quoteMint.toBase58(), policy.lpMint.toBase58()];
  const ownAccount = (address: PublicKey | undefined, mint: PublicKey) =>
    !!address && [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some((program) => address.equals(getAssociatedTokenAddressSync(mint, policy.vault, true, program)));
  let wrapped = 0n;
  let deposits = 0;

  instructions.forEach((ix, index) => {
    const program = ix.programId;

    if (program.equals(ComputeBudgetProgram.programId)) {
      violations.push(...checkComputeBudget(ix, index, policy.maxPriorityFeeMicroLamports, policy.maxComputeUnits));
      return;
    }

    if (program.equals(SystemProgram.programId)) {
      const isTransfer = ix.data.length === 12 && u32(ix.data, 0) === 2;
      if (!solPool || !isTransfer) violations.push({ index, rule: "SYSTEM_INSTRUCTION", detail: "only a SOL pool's deposit may wrap lamports, and only by a transfer" });
      else if (!key(ix, 0)?.equals(policy.vault) || !key(ix, 1)?.equals(wsolAta)) violations.push({ index, rule: "SYSTEM_TRANSFER_DESTINATION", detail: "lamports may only be wrapped into the vault's own wSOL account" });
      else wrapped += u64(ix.data, 4);
      return;
    }

    if (program.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      const [payer, , owner, mint] = [0, 1, 2, 3].map((i) => key(ix, i));
      const okShape = (ix.data.length === 0 || (ix.data.length === 1 && (ix.data[0] === 0 || ix.data[0] === 1))) && ix.keys.length === 6;
      if (!okShape) violations.push({ index, rule: "ATA_INSTRUCTION", detail: "only Create/CreateIdempotent is allowed" });
      else if (!payer?.equals(policy.vault) || !owner?.equals(policy.vault)) violations.push({ index, rule: "ATA_OWNER", detail: "token accounts may only be created for the vault itself" });
      else if (!mint || !ownMints.includes(mint.toBase58())) violations.push({ index, rule: "ATA_MINT", detail: "only the coin, the quote token and the pool's LP token are allowed" });
      return;
    }

    if (isTokenProgram(program)) {
      const tag = ix.data[0];
      if (solPool && tag === 17 && key(ix, 0)?.equals(wsolAta)) return; // SyncNative on own wSOL account
      if (solPool && tag === 9 && key(ix, 0)?.equals(wsolAta) && key(ix, 1)?.equals(policy.vault) && key(ix, 2)?.equals(policy.vault)) return; // close own wSOL → vault
      violations.push({ index, rule: "TOKEN_INSTRUCTION", detail: `top-level token instruction ${tag} is not allowed in a deposit` });
      return;
    }

    if (program.equals(policy.ammProgram)) {
      if (!readDepositArgs(ix)) {
        violations.push({ index, rule: "AMM_INSTRUCTION", detail: "only a liquidity deposit is allowed" });
        return;
      }
      deposits += 1;
      const at = (i: number) => key(ix, i);
      if (!at(DEPOSIT_ACCOUNTS.pool)?.equals(policy.pool)) violations.push({ index, rule: "OTHER_POOL", detail: "the deposit is not into this coin's own pool" });
      if (!at(DEPOSIT_ACCOUNTS.user)?.equals(policy.vault)) violations.push({ index, rule: "DEPOSITOR", detail: "the vault must be the depositor" });
      if (!at(DEPOSIT_ACCOUNTS.baseMint)?.equals(policy.mint) || !at(DEPOSIT_ACCOUNTS.quoteMint)?.equals(policy.quoteMint)) violations.push({ index, rule: "POOL_MINTS", detail: "the deposit names other mints than this pool's" });
      if (!at(DEPOSIT_ACCOUNTS.lpMint)?.equals(policy.lpMint)) violations.push({ index, rule: "LP_MINT", detail: "the deposit names another LP mint than this pool's" });
      if (!ownAccount(at(DEPOSIT_ACCOUNTS.userBase), policy.mint) || !ownAccount(at(DEPOSIT_ACCOUNTS.userQuote), policy.quoteMint)) violations.push({ index, rule: "DEPOSIT_SOURCE", detail: "the deposit must draw on the vault's own token accounts" });
      if (!ownAccount(at(DEPOSIT_ACCOUNTS.userLp), policy.lpMint)) violations.push({ index, rule: "LP_DESTINATION", detail: "the LP tokens must arrive in the vault's own account" });
      return;
    }

    violations.push({ index, rule: "PROGRAM_NOT_ALLOWED", detail: program.toBase58() });
  });

  if (wrapped > policy.maxWrapLamports) violations.push({ index: -1, rule: "WRAP_LIMIT", detail: `wraps ${wrapped} lamports, limit ${policy.maxWrapLamports}` });
  if (deposits !== 1) violations.push({ index: -1, rule: "DEPOSIT_COUNT", detail: "exactly one deposit is allowed" });
  return violations;
}
