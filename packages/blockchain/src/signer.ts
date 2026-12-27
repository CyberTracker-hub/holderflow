import {
  assertNoViolations,
  validateBurnInstructions,
  validateDistributionInstructions,
  validateFeeCollectionInstructions,
  validateLpDepositInstructions,
  validateRefundInstructions,
  validatePairSwapInstructions,
  validateSwapInstructions,
} from "@holderflow/security";
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { PUMP_AMM_PROGRAM, PUMP_PROGRAM, SIGNATURE_FEE_LAMPORTS } from "./constants";
import { pumpSdk, pumpSwapSdk } from "./pumpSdk";
import type { ChainReader } from "./reader";

export type SigningIntent =
  | {
      kind: "SWAP";
      campaignId: string;
      roundId: string;
      mint: string;
      tokenProgram: string;
      /** Hard ceiling on lamports leaving the vault in this transaction, fees and rent included. */
      maxLamportsOut: string;
      minTokensIn: string;
      venuePrograms: string[];
    }
  | {
      /**
       * Buys the campaign's own coin with its pair token (a coin paired with something other
       * than SOL). The pair token can only leave the vault's own account into the venue, and
       * the coin must arrive in the vault.
       */
      kind: "QUOTE_SWAP";
      campaignId: string;
      roundId: string;
      mint: string;
      tokenProgram: string;
      quoteMint: string;
      quoteTokenProgram: string;
      /** Hard ceiling on pair-token base units leaving the vault in this transaction. */
      maxQuoteOut: string;
      minTokensIn: string;
      venuePrograms: string[];
    }
  | {
      /**
       * Exchanges a pair token the vault holds for SOL, which stays in the vault. It cannot be
       * used on the campaign's own coin: the pair token must be a different mint, and the
       * vault's coin balance must come out unchanged.
       */
      kind: "QUOTE_CONVERT";
      campaignId: string;
      mint: string;
      tokenProgram: string;
      quoteMint: string;
      quoteTokenProgram: string;
      maxQuoteOut: string;
      /** Lamports the vault must gain, after the network fee. */
      minLamportsIn: string;
      venuePrograms: string[];
    }
  | {
      kind: "DISTRIBUTION";
      campaignId: string;
      roundId: string;
      mint: string;
      tokenProgram: string;
      decimals: number;
      amountPerRecipient: string;
      recipients: string[];
      /** Planned amount for each entry of `recipients`, when recipients are paid different amounts. */
      amounts?: string[];
    }
  | {
      /** Destroys tokens the vault bought back. Nothing is sent anywhere. */
      kind: "BURN";
      campaignId: string;
      roundId: string;
      mint: string;
      tokenProgram: string;
      decimals: number;
      amount: string;
    }
  | {
      /**
       * Pulls the coin's accrued Pump.fun creator fees towards its shareholders (of which the
       * vault is one). The vault only pays the network fee; nothing names an amount or a
       * destination.
       */
      kind: "COLLECT_FEES";
      campaignId: string;
      mint: string;
      tokenProgram: string;
      /**
       * Set for a coin paired with something other than SOL: its fees arrive in this token.
       * The vault may then also pay the rent of the token accounts the payout needs, and its
       * balance of the pair token must not fall.
       */
      quoteMint?: string;
      quoteTokenProgram?: string;
    }
  | {
      /**
       * Adds liquidity to the coin's own PumpSwap pool from what the vault holds. The request
       * names no pool and no LP mint: the signer derives both from the two mints. The coin and
       * the quote token can only go into that pool, bounded by the two ceilings, and the pool's
       * LP tokens must arrive in the vault's own account.
       */
      kind: "LP_DEPOSIT";
      campaignId: string;
      roundId: string;
      mint: string;
      tokenProgram: string;
      /** What the pool trades the coin against; the wrapped-SOL mint for a SOL pool. */
      poolQuoteMint: string;
      poolQuoteTokenProgram: string;
      maxBaseIn: string;
      /** Ceiling on the quote token leaving the vault: lamports for a SOL pool. */
      maxQuoteIn: string;
      minLpOut: string;
    }
  | {
      /**
       * Destroys LP tokens of the coin's own pool that the vault holds: the permanent lock.
       * Nothing is sent anywhere and nothing is withdrawn from the pool.
       */
      kind: "LP_BURN";
      campaignId: string;
      roundId: string;
      mint: string;
      tokenProgram: string;
      poolQuoteMint: string;
      amount: string;
    }
  | {
      /**
       * Returns a closed campaign's remaining SOL and tokens to its creator. The request
       * does not name a destination: the signer uses the address bound to the key at creation.
       */
      kind: "REFUND";
      campaignId: string;
      mint: string;
      tokenProgram: string;
      decimals: number;
    };

export interface SignRequest {
  keyId: string;
  /** base64 of the serialized, unsigned v0 transaction. */
  transaction: string;
  intent: SigningIntent;
}

/**
 * Optional abilities a signer can have. `planned-amounts`: a payout may name an amount per
 * recipient. `collect-fees`: it signs Pump.fun creator-fee collection for a vault. `burn`: it
 * signs the destruction of tokens a vault holds.
 */
export const SIGNER_FEATURES = ["planned-amounts", "collect-fees", "burn", "pair-tokens", "liquidity"] as const;
/** Reported by a signer that refuses refunds, so the application can say so truthfully. */
export const SIGNER_NO_REFUNDS = "no-refunds";
/** Reported by a signer that refuses every transfer of a vault's tokens: what a vault buys can only be burned. */
export const SIGNER_NO_TRANSFERS = "no-transfers";
export type SignerFeature = (typeof SIGNER_FEATURES)[number];

/** What the worker sees of the signing service: it can ask, it can never hold a key. */
export interface VaultSigner {
  /**
   * Creates a vault key. `refundAddress` is stored with the key and can never be changed:
   * it is the only address the vault's remaining funds can later be returned to.
   */
  createVault(label: string, refundAddress: string): Promise<{ keyId: string; address: string }>;
  /** Returns the base58 ed25519 signature of the vault over the transaction message. */
  sign(request: SignRequest): Promise<string>;
  /** Whether this signer understands `feature`. A signer without this method predates all of them. */
  supports?(feature: SignerFeature): Promise<boolean>;
  /** Whether this signer refuses every refund, so nothing can be paid from a vault to its creator. */
  refusesRefunds?(): Promise<boolean>;
  /** Whether this signer refuses every transfer of a vault's tokens to another wallet (burn only). */
  refusesTransfers?(): Promise<boolean>;
}

export interface VaultKey {
  /** The 64-byte secret key. */
  secretKey: Uint8Array;
  /** Creator wallet bound to this vault at creation. */
  refundAddress: string;
}

export interface KeyStore {
  create(label: string, refundAddress: string): Promise<{ keyId: string; address: string }>;
  /** Only ever called inside the signing service process. */
  load(keyId: string): Promise<VaultKey | null>;
}

export interface SpendLog {
  /** Lamports signed away for this key since `sinceMs`. */
  total(keyId: string, sinceMs: number): Promise<bigint>;
  record(keyId: string, lamports: bigint, atMs: number, signature: string): Promise<void>;
}

export interface SigningLimits {
  maxLamportsPerTransaction: bigint;
  /** Rolling 24-hour ceiling per vault; null = no daily ceiling. */
  maxLamportsPerDay: bigint | null;
  maxPriorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
  /** Venue programs the signer itself is configured to accept, regardless of what a request claims. */
  allowedVenuePrograms: ReadonlySet<string>;
  /**
   * The same, for pair-token requests (a purchase paid with a pair token, an exchange of a pair
   * token for SOL). A paired coin that has left the curve is bought in Pump.fun's pool program,
   * which no SOL purchase names. Absent: the list above is used.
   */
  allowedPairVenuePrograms?: ReadonlySet<string>;
}

export interface SigningAuditEntry {
  at: string;
  keyId: string;
  kind: SigningIntent["kind"];
  campaignId: string;
  roundId: string | null;
  outcome: "SIGNED" | "REJECTED";
  reason?: string;
  signature?: string;
  lamportsOut?: string;
}

export class SigningRejectedError extends Error {
  constructor(public readonly reason: string) {
    super(`Signing rejected: ${reason}`);
    this.name = "SigningRejectedError";
  }
}

export interface SigningCoreDeps {
  reader: ChainReader;
  keys: KeyStore;
  spendLog: SpendLog;
  limits: SigningLimits;
  /** Emergency stop. When it returns true nothing is signed. */
  killSwitch: () => boolean | Promise<boolean>;
  audit: (entry: SigningAuditEntry) => void | Promise<void>;
  now?: () => number;
  /**
   * When true the core refuses every REFUND: nothing can leave a vault towards its creator,
   * whatever the application asks. Unset means refunds are signed (to the bound creator only).
   */
  refundsDisabled?: boolean;
  /** When true, no DISTRIBUTION is ever signed: tokens a vault holds can leave it only by being burned. */
  transfersDisabled?: boolean;
}

/** Maps recipients to their planned amounts; undefined when the intent pays everyone the same. */
function plannedAmounts(recipients: readonly string[], amounts: readonly string[] | undefined): Map<string, bigint> | undefined {
  if (!amounts) return undefined;
  if (amounts.length !== recipients.length) throw new SigningRejectedError("the intent lists a different number of amounts than recipients");
  return new Map(recipients.map((wallet, index) => [wallet, BigInt(amounts[index]!)]));
}

/**
 * The most a fee collection may take out of a vault: signature and priority fees, plus the
 * rent floor Pump's sweep can ask its payer to put under an empty creator vault.
 */
export const MAX_FEE_COLLECTION_COST_LAMPORTS = 1_000_000n;
/**
 * The most SOL a pair-token transaction may cost the vault: the network fee plus the rent of the
 * token accounts it has to open (the vault's own, and at most one more that the venue requires).
 * A token account's rent is about 0.002 SOL; accounts of tokens with extensions cost a little more.
 */
export const MAX_PAIR_TX_COST_LAMPORTS = 6_000_000n;

const tokenAmount = (data: Buffer | undefined): bigint => (data && data.length >= 72 ? data.readBigUInt64LE(64) : 0n);

/**
 * The decision logic of the isolated signing service. It trusts nothing in the request:
 * the transaction is decompiled with lookup tables fetched from the signer's own RPC,
 * checked against instruction allowlists, simulated, and measured against the signer's
 * own per-transaction and rolling 24-hour limits before a signature is produced.
 */
export class SigningCore implements VaultSigner {
  constructor(private readonly deps: SigningCoreDeps) {}

  createVault(label: string, refundAddress: string): Promise<{ keyId: string; address: string }> {
    // Throws on anything that is not a valid public key.
    return this.deps.keys.create(label, new PublicKey(refundAddress).toBase58());
  }

  async supports(feature: SignerFeature): Promise<boolean> {
    return SIGNER_FEATURES.includes(feature);
  }

  async refusesRefunds(): Promise<boolean> {
    return this.deps.refundsDisabled === true;
  }

  async refusesTransfers(): Promise<boolean> {
    return this.deps.transfersDisabled === true;
  }

  async sign(request: SignRequest): Promise<string> {
    const { intent, keyId } = request;
    const base = { at: new Date(this.now()).toISOString(), keyId, kind: intent.kind, campaignId: intent.campaignId, roundId: intent.kind === "REFUND" || intent.kind === "COLLECT_FEES" || intent.kind === "QUOTE_CONVERT" ? null : intent.roundId };
    try {
      const result = await this.authorize(request);
      await this.deps.audit({ ...base, outcome: "SIGNED", signature: result.signature, lamportsOut: result.lamportsOut.toString() });
      return result.signature;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.deps.audit({ ...base, outcome: "REJECTED", reason });
      throw error instanceof SigningRejectedError ? error : new SigningRejectedError(reason);
    }
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private async authorize(request: SignRequest): Promise<{ signature: string; lamportsOut: bigint }> {
    const { reader, limits } = this.deps;
    const { intent } = request;
    if (await this.deps.killSwitch()) throw new SigningRejectedError("signing is halted by the emergency switch");

    const stored = await this.deps.keys.load(request.keyId);
    if (!stored) throw new SigningRejectedError("unknown key");
    const keypair = Keypair.fromSecretKey(stored.secretKey);
    const vault = keypair.publicKey;

    const transaction = VersionedTransaction.deserialize(Buffer.from(request.transaction, "base64"));
    const message = transaction.message;
    if (message.header.numRequiredSignatures !== 1 || !message.staticAccountKeys[0]?.equals(vault)) {
      throw new SigningRejectedError("the vault must be the fee payer and the only signer");
    }

    const tables = await reader.getAddressLookupTables(message.addressTableLookups.map((l) => l.accountKey));
    const instructions = TransactionMessage.decompile(message, { addressLookupTableAccounts: tables }).instructions;

    const mint = new PublicKey(intent.mint);
    const tokenProgram = new PublicKey(intent.tokenProgram);
    if (!tokenProgram.equals(TOKEN_PROGRAM_ID) && !tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) {
      throw new SigningRejectedError("unsupported token program");
    }
    const vaultAta = getAssociatedTokenAddressSync(mint, vault, true, tokenProgram);

    if (intent.kind === "LP_DEPOSIT" || intent.kind === "LP_BURN") {
      const lamportsOut = await this.authorizeLiquidity(intent, instructions, transaction, vault, mint, vaultAta);
      return this.seal(request, keypair, message, lamportsOut);
    }

    // The pair token of this request, when it has one, and the vault's own account of it.
    const pair = "quoteMint" in intent && intent.quoteMint ? { mint: new PublicKey(intent.quoteMint), program: new PublicKey(intent.quoteTokenProgram ?? "") } : null;
    if (pair) {
      if (!pair.program.equals(TOKEN_PROGRAM_ID) && !pair.program.equals(TOKEN_2022_PROGRAM_ID)) throw new SigningRejectedError("unsupported token program for the pair token");
      if (pair.mint.equals(mint)) throw new SigningRejectedError("the pair token cannot be the campaign's own coin");
      if (pair.mint.equals(NATIVE_MINT)) throw new SigningRejectedError("a coin paired with SOL uses the ordinary purchase");
    }
    const quoteAta = pair ? getAssociatedTokenAddressSync(pair.mint, vault, true, pair.program) : null;

    if (intent.kind === "DISTRIBUTION" && this.deps.transfersDisabled) {
      throw new SigningRejectedError("transfers are disabled on this signer: what a vault buys can only be burned");
    }
    if (intent.kind === "SWAP") {
      const unknown = intent.venuePrograms.filter((p) => !limits.allowedVenuePrograms.has(p));
      if (unknown.length) throw new SigningRejectedError(`venue program not approved by the signer: ${unknown.join(", ")}`);
      assertNoViolations(
        validateSwapInstructions(instructions, {
          vault,
          mint,
          tokenProgram,
          venuePrograms: new Set(intent.venuePrograms),
          maxWrapLamports: BigInt(intent.maxLamportsOut),
          maxPriorityFeeMicroLamports: limits.maxPriorityFeeMicroLamports,
          maxComputeUnits: limits.maxComputeUnits,
        }),
      );
    } else if (intent.kind === "QUOTE_SWAP" || intent.kind === "QUOTE_CONVERT") {
      if (!pair) throw new SigningRejectedError("a pair-token request must name the pair token");
      const approved = limits.allowedPairVenuePrograms ?? limits.allowedVenuePrograms;
      const unknown = intent.venuePrograms.filter((p) => !approved.has(p));
      if (unknown.length) throw new SigningRejectedError(`venue program not approved by the signer: ${unknown.join(", ")}`);
      assertNoViolations(
        validatePairSwapInstructions(instructions, {
          vault,
          mint,
          quoteMint: pair.mint,
          direction: intent.kind === "QUOTE_SWAP" ? "BUY" : "CONVERT",
          venuePrograms: new Set(intent.venuePrograms),
          maxPriorityFeeMicroLamports: limits.maxPriorityFeeMicroLamports,
          maxComputeUnits: limits.maxComputeUnits,
        }),
      );
    } else if (intent.kind === "BURN") {
      assertNoViolations(
        validateBurnInstructions(instructions, {
          vault,
          mint,
          tokenProgram,
          decimals: intent.decimals,
          amount: BigInt(intent.amount),
          maxPriorityFeeMicroLamports: limits.maxPriorityFeeMicroLamports,
          maxComputeUnits: limits.maxComputeUnits,
        }),
      );
    } else if (intent.kind === "COLLECT_FEES") {
      assertNoViolations(
        validateFeeCollectionInstructions(instructions, {
          vault,
          mint,
          sharingConfig: pumpSdk.feeSharingConfigPda(mint),
          pool: pumpSwapSdk.canonicalPumpPoolPda(mint),
          pumpProgram: PUMP_PROGRAM,
          pumpAmmProgram: PUMP_AMM_PROGRAM,
          maxPriorityFeeMicroLamports: limits.maxPriorityFeeMicroLamports,
          maxComputeUnits: limits.maxComputeUnits,
        }),
      );
    } else if (intent.kind === "REFUND") {
      if (this.deps.refundsDisabled) throw new SigningRejectedError("refunds are disabled on this signer: vault funds stay in the coin");
      assertNoViolations(
        validateRefundInstructions(instructions, {
          vault,
          creator: new PublicKey(stored.refundAddress),
          mint,
          tokenProgram,
          decimals: intent.decimals,
          maxPriorityFeeMicroLamports: limits.maxPriorityFeeMicroLamports,
          maxComputeUnits: limits.maxComputeUnits,
        }),
      );
    } else {
      assertNoViolations(
        validateDistributionInstructions(instructions, {
          vault,
          mint,
          tokenProgram,
          decimals: intent.decimals,
          amountPerRecipient: BigInt(intent.amountPerRecipient),
          amounts: plannedAmounts(intent.recipients, intent.amounts),
          allowedRecipients: new Set(intent.recipients),
          maxPriorityFeeMicroLamports: limits.maxPriorityFeeMicroLamports,
          maxComputeUnits: limits.maxComputeUnits,
        }),
      );
    }

    // Independent effect check: what does this transaction do to the vault?
    const [lamportsBefore, ataBefore, quoteAccountBefore] = await Promise.all([reader.getBalance(vault), reader.getAccount(vaultAta), quoteAta ? reader.getAccount(quoteAta) : Promise.resolve(null)]);
    const simulation = await reader.simulate(transaction, quoteAta ? [vault, vaultAta, quoteAta] : [vault, vaultAta]);
    if (simulation.err) throw new SigningRejectedError(`simulation failed: ${JSON.stringify(simulation.err)}`);
    const lamportsAfter = simulation.accounts[0]?.lamports ?? 0n;
    const tokensBefore = tokenAmount(ataBefore?.data);
    const tokensAfter = tokenAmount(simulation.accounts[1]?.data);
    const quoteBefore = tokenAmount(quoteAccountBefore?.data);
    const quoteAfter = quoteAta ? tokenAmount(simulation.accounts[2]?.data) : 0n;
    // Simulation with sigVerify disabled may not charge the signature fee; add it explicitly.
    const lamportsOut = (lamportsBefore > lamportsAfter ? lamportsBefore - lamportsAfter : 0n) + SIGNATURE_FEE_LAMPORTS;

    if (intent.kind === "REFUND") {
      // A refund can only pay the creator bound to this key, so the spending limits — which
      // exist to bound what a round can spend — do not apply. Otherwise a large vault could
      // never be returned.
      const signatureBytes = nacl.sign.detached(message.serialize(), keypair.secretKey);
      return { signature: bs58.encode(signatureBytes), lamportsOut };
    }

    if (lamportsOut > limits.maxLamportsPerTransaction) throw new SigningRejectedError("exceeds the signer's per-transaction limit");
    if (intent.kind === "BURN") {
      // A burn costs the vault the network fee and removes exactly the declared tokens.
      if (lamportsOut > MAX_FEE_COLLECTION_COST_LAMPORTS) throw new SigningRejectedError("a burn would cost the vault more than a network fee");
      if (tokensBefore - tokensAfter !== BigInt(intent.amount)) throw new SigningRejectedError("token outflow does not equal the declared burn");
    } else if (intent.kind === "COLLECT_FEES") {
      // Collecting fees may cost the vault the network fee and a small rent top-up, never more,
      // and it never touches the vault's tokens.
      // A payout in a pair token may also have to open the token accounts it pays into.
      if (lamportsOut > (pair ? MAX_PAIR_TX_COST_LAMPORTS : MAX_FEE_COLLECTION_COST_LAMPORTS)) throw new SigningRejectedError("fee collection would cost the vault more than a network fee");
      if (tokensAfter !== tokensBefore) throw new SigningRejectedError("fee collection must not move the vault's tokens");
      if (pair && quoteAfter < quoteBefore) throw new SigningRejectedError("fee collection must not take the pair token out of the vault");
    } else if (intent.kind === "QUOTE_SWAP") {
      const spent = quoteBefore > quoteAfter ? quoteBefore - quoteAfter : 0n;
      if (spent > BigInt(intent.maxQuoteOut)) throw new SigningRejectedError("spends more of the pair token than the round budget");
      if (tokensAfter - tokensBefore < BigInt(intent.minTokensIn)) throw new SigningRejectedError("receives fewer tokens than the enforced minimum");
      if (lamportsOut > MAX_PAIR_TX_COST_LAMPORTS) throw new SigningRejectedError("a pair-token purchase would cost the vault more SOL than fees and account rent");
    } else if (intent.kind === "QUOTE_CONVERT") {
      const spent = quoteBefore > quoteAfter ? quoteBefore - quoteAfter : 0n;
      if (spent > BigInt(intent.maxQuoteOut)) throw new SigningRejectedError("converts more of the pair token than was asked for");
      // The exchange must never touch the campaign's own coin: this is not a way to sell it.
      if (tokensAfter !== tokensBefore) throw new SigningRejectedError("a conversion must not move the vault's own coin");
      const gained = lamportsAfter - lamportsBefore - SIGNATURE_FEE_LAMPORTS;
      if (gained < BigInt(intent.minLamportsIn)) throw new SigningRejectedError("receives less SOL than the enforced minimum");
    } else if (intent.kind === "SWAP") {
      if (lamportsOut > BigInt(intent.maxLamportsOut) + SIGNATURE_FEE_LAMPORTS) throw new SigningRejectedError("spends more SOL than the round budget");
      if (tokensAfter - tokensBefore < BigInt(intent.minTokensIn)) throw new SigningRejectedError("receives fewer tokens than the enforced minimum");
    } else {
      // Every transfer was already checked against its planned amount, so their sum is the plan.
      const planned = instructions.filter((ix) => ix.programId.equals(tokenProgram)).reduce((sum, ix) => sum + Buffer.from(ix.data).readBigUInt64LE(1), 0n);
      if (tokensBefore - tokensAfter !== planned) {
        throw new SigningRejectedError("token outflow does not equal the planned distribution");
      }
    }

    if (limits.maxLamportsPerDay !== null) {
      const spent = await this.deps.spendLog.total(request.keyId, this.now() - 86_400_000);
      if (spent + lamportsOut > limits.maxLamportsPerDay) throw new SigningRejectedError("exceeds the signer's rolling 24-hour limit");
    }

    const signatureBytes = nacl.sign.detached(message.serialize(), keypair.secretKey);
    const signature = bs58.encode(signatureBytes);
    await this.deps.spendLog.record(request.keyId, lamportsOut, this.now(), signature);
    return { signature, lamportsOut };
  }

  /** The per-transaction and rolling limits, then the signature. Shared by the liquidity requests. */
  private async seal(request: SignRequest, keypair: Keypair, message: VersionedTransaction["message"], lamportsOut: bigint): Promise<{ signature: string; lamportsOut: bigint }> {
    const { limits } = this.deps;
    if (lamportsOut > limits.maxLamportsPerTransaction) throw new SigningRejectedError("exceeds the signer's per-transaction limit");
    if (limits.maxLamportsPerDay !== null) {
      const spent = await this.deps.spendLog.total(request.keyId, this.now() - 86_400_000);
      if (spent + lamportsOut > limits.maxLamportsPerDay) throw new SigningRejectedError("exceeds the signer's rolling 24-hour limit");
    }
    const signature = bs58.encode(nacl.sign.detached(message.serialize(), keypair.secretKey));
    await this.deps.spendLog.record(request.keyId, lamportsOut, this.now(), signature);
    return { signature, lamportsOut };
  }

  /**
   * A liquidity deposit into, or a burn of LP tokens of, the coin's own PumpSwap pool. The pool
   * and its LP mint are derived here from the two mints and checked against the chain; nothing
   * about them is taken from the request. Returns what the transaction costs the vault in lamports.
   */
  private async authorizeLiquidity(
    intent: Extract<SigningIntent, { kind: "LP_DEPOSIT" | "LP_BURN" }>,
    instructions: Parameters<typeof validateLpDepositInstructions>[0],
    transaction: VersionedTransaction,
    vault: PublicKey,
    mint: PublicKey,
    vaultAta: PublicKey,
  ): Promise<bigint> {
    const { reader, limits } = this.deps;
    const quoteMint = new PublicKey(intent.poolQuoteMint);
    if (quoteMint.equals(mint)) throw new SigningRejectedError("a pool cannot trade a coin against itself");
    const solPool = quoteMint.equals(NATIVE_MINT);
    const pool = pumpSdk.canonicalPumpPoolPdaWithQuote(mint, quoteMint);
    const lpMint = pumpSwapSdk.lpMintPda(pool);
    const [poolAccount, lpMintAccount] = await reader.getMultipleAccounts([pool, lpMint]);
    if (!poolAccount || !poolAccount.owner.equals(PUMP_AMM_PROGRAM)) throw new SigningRejectedError("the coin has no pool of its own on this pair");
    if (!lpMintAccount || (!lpMintAccount.owner.equals(TOKEN_PROGRAM_ID) && !lpMintAccount.owner.equals(TOKEN_2022_PROGRAM_ID))) throw new SigningRejectedError("the pool's LP mint was not found");
    const lpProgram = lpMintAccount.owner;
    const lpAta = getAssociatedTokenAddressSync(lpMint, vault, true, lpProgram);
    const common = { maxPriorityFeeMicroLamports: limits.maxPriorityFeeMicroLamports, maxComputeUnits: limits.maxComputeUnits };

    let quoteAta: PublicKey | null = null;
    if (intent.kind === "LP_DEPOSIT") {
      const quoteProgram = new PublicKey(intent.poolQuoteTokenProgram);
      if (!quoteProgram.equals(TOKEN_PROGRAM_ID) && !quoteProgram.equals(TOKEN_2022_PROGRAM_ID)) throw new SigningRejectedError("unsupported token program for the quote token");
      if (BigInt(intent.minLpOut) <= 0n) throw new SigningRejectedError("a deposit must name the LP tokens it is to receive");
      quoteAta = solPool ? null : getAssociatedTokenAddressSync(quoteMint, vault, true, quoteProgram);
      assertNoViolations(validateLpDepositInstructions(instructions, { vault, mint, quoteMint, pool, lpMint, ammProgram: PUMP_AMM_PROGRAM, maxWrapLamports: solPool ? BigInt(intent.maxQuoteIn) : 0n, ...common }));
    } else {
      // The LP mint's decimals are read from the mint itself (byte 44 of an SPL mint).
      const decimals = lpMintAccount.data.length > 44 ? lpMintAccount.data[44]! : 0;
      assertNoViolations(validateBurnInstructions(instructions, { vault, mint: lpMint, tokenProgram: lpProgram, decimals, amount: BigInt(intent.amount), ...common }));
    }

    // Independent effect check: what does this transaction do to the vault?
    const watch = quoteAta ? [vault, vaultAta, lpAta, quoteAta] : [vault, vaultAta, lpAta];
    const [lamportsBefore, before] = await Promise.all([reader.getBalance(vault), reader.getMultipleAccounts(watch.slice(1))]);
    const simulation = await reader.simulate(transaction, watch);
    if (simulation.err) throw new SigningRejectedError(`simulation failed: ${JSON.stringify(simulation.err)}`);
    const lamportsAfter = simulation.accounts[0]?.lamports ?? 0n;
    const lamportsOut = (lamportsBefore > lamportsAfter ? lamportsBefore - lamportsAfter : 0n) + SIGNATURE_FEE_LAMPORTS;
    const delta = (i: number) => tokenAmount(simulation.accounts[i + 1]?.data) - tokenAmount(before[i]?.data);
    const [coin, lp, quote] = [delta(0), delta(1), quoteAta ? delta(2) : 0n];

    if (intent.kind === "LP_BURN") {
      if (lamportsOut > MAX_FEE_COLLECTION_COST_LAMPORTS) throw new SigningRejectedError("an LP burn would cost the vault more than a network fee");
      if (-lp !== BigInt(intent.amount)) throw new SigningRejectedError("LP outflow does not equal the declared burn");
      if (coin !== 0n) throw new SigningRejectedError("an LP burn must not move the vault's coin");
      return lamportsOut;
    }
    if (coin > 0n || -coin > BigInt(intent.maxBaseIn)) throw new SigningRejectedError("deposits more of the coin than the declared ceiling");
    if (lp < BigInt(intent.minLpOut)) throw new SigningRejectedError("receives fewer LP tokens than the declared minimum");
    if (solPool) {
      // The quote side is SOL: everything that leaves is the deposit, the fee and account rent.
      if (lamportsOut > BigInt(intent.maxQuoteIn) + MAX_PAIR_TX_COST_LAMPORTS) throw new SigningRejectedError("deposits more SOL than the declared ceiling");
    } else {
      if (quote > 0n || -quote > BigInt(intent.maxQuoteIn)) throw new SigningRejectedError("deposits more of the quote token than the declared ceiling");
      if (lamportsOut > MAX_PAIR_TX_COST_LAMPORTS) throw new SigningRejectedError("a deposit in a pair pool would cost the vault more SOL than fees and account rent");
    }
    return lamportsOut;
  }
}

/** HTTP client for the isolated signing service. */
export class RemoteSigner implements VaultSigner {
  constructor(
    private readonly baseUrl: string,
    private readonly authToken: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async post<T>(path: string, body: unknown): Promise<T> {
    const response = await this.fetchImpl(new URL(path, this.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.authToken}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const payload = (await response.json().catch(() => ({}))) as { error?: string } & T;
    if (!response.ok) throw new SigningRejectedError(payload.error ?? `signer responded ${response.status}`);
    return payload;
  }

  createVault(label: string, refundAddress: string): Promise<{ keyId: string; address: string }> {
    return this.post("/v1/vaults", { label, refundAddress });
  }

  async sign(request: SignRequest): Promise<string> {
    return (await this.post<{ signature: string }>("/v1/sign", request)).signature;
  }

  private features: readonly string[] | null = null;

  async refusesTransfers(): Promise<boolean> {
    try {
      const response = await this.fetchImpl(new URL("/health", this.baseUrl), { signal: AbortSignal.timeout(10_000) });
      const payload = (await response.json().catch(() => ({}))) as { features?: unknown };
      return Array.isArray(payload.features) && payload.features.includes(SIGNER_NO_TRANSFERS);
    } catch {
      return false;
    }
  }

  /** Asked fresh every time: the answer backs a public statement about where vault funds can go. */
  async refusesRefunds(): Promise<boolean> {
    try {
      const response = await this.fetchImpl(new URL("/health", this.baseUrl), { signal: AbortSignal.timeout(10_000) });
      const payload = (await response.json().catch(() => ({}))) as { features?: unknown };
      return Array.isArray(payload.features) && payload.features.includes(SIGNER_NO_REFUNDS);
    } catch {
      return false;
    }
  }

  /** Asks the signing service what it understands. A positive answer is remembered; anything else is asked again. */
  async supports(feature: SignerFeature): Promise<boolean> {
    if (this.features?.includes(feature)) return true;
    try {
      const response = await this.fetchImpl(new URL("/health", this.baseUrl), { signal: AbortSignal.timeout(10_000) });
      const payload = (await response.json().catch(() => ({}))) as { features?: unknown };
      this.features = Array.isArray(payload.features) ? payload.features.filter((f): f is string => typeof f === "string") : [];
    } catch {
      return false;
    }
    return this.features.includes(feature);
  }
}

/** Attaches a signature returned by the signer and checks that it is actually valid for the message. */
export function attachVaultSignature(transaction: VersionedTransaction, vault: PublicKey, signatureBase58: string): void {
  const signature = bs58.decode(signatureBase58);
  if (!nacl.sign.detached.verify(transaction.message.serialize(), signature, vault.toBytes())) {
    throw new Error("Signer returned an invalid signature");
  }
  transaction.addSignature(vault, signature);
}
