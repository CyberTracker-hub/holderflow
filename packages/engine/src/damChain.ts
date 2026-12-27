import {
  MAX_TRANSACTION_BYTES,
  PROGRAM_IDS,
  attachVaultSignature,
  buildBurnTransaction,
  buildLpDeposit,
  coinPoolAddress,
  pumpSwapLpMint,
  readCoinPool,
  type ChainReader,
  type PumpState,
  type SigningIntent,
  type SwapAdapter,
  type SwapRequest,
  type TxFacts,
  type VaultSigner,
} from "@holderflow/blockchain";
import type { BuyQuote, ChainIntent, DamChain, DamNetwork, Effects, LockEvidence, Outcome, PoolIdentity, PoolReserves } from "@holderflow/dam";
import type { Db } from "@holderflow/database";
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type Connection } from "@solana/web3.js";
import { createHash } from "node:crypto";

/**
 * The DAM cycle runner's connection to a real chain.
 *
 * Purchases go through the same venues the Igloo round runner already buys through (the
 * bonding curve, then the pool). Liquidity is added to the coin's own PumpSwap pool with
 * Pump's SDK, and the permanent lock is a burn of that pool's LP tokens. Every transaction is
 * signed by the signing service under an intent that names what it may do; this process holds
 * no key.
 *
 * `prepare` signs and stores, `broadcast` sends, `outcome` reads back: the three are separate
 * so that the runner can store the signature before anything is sent, and settle from what the
 * chain says. A transaction is only reported as gone when the chain has moved past the last
 * block it could have landed in.
 *
 * Only coins paired with SOL are handled here. A coin paired with another token gets no quote
 * and no pool from this adapter, so its dam waits.
 */

/** A signed transaction waiting to be sent or looked up. It holds no secret: once sent it is public. */
export interface PreparedTx {
  key: string;
  signature: string;
  /** base64 of the signed transaction. */
  raw: string;
  lastValidBlockHeight: number;
  expiresAtMs: number;
  kind: ChainIntent["kind"];
  mint: string;
  vault: string;
  /** The pool's LP mint, for the steps that move LP tokens. */
  lpMint: string | null;
  pool: string | null;
}

export interface PreparedStore {
  get(key: string): Promise<PreparedTx | null>;
  bySignature(signature: string): Promise<PreparedTx | null>;
  /** Stores the transaction under its key, replacing an earlier one that can no longer land. */
  put(tx: PreparedTx): Promise<void>;
}

export class MemoryPreparedStore implements PreparedStore {
  private readonly byKey = new Map<string, PreparedTx>();
  async get(key: string): Promise<PreparedTx | null> {
    return this.byKey.get(key) ?? null;
  }
  async bySignature(signature: string): Promise<PreparedTx | null> {
    return [...this.byKey.values()].find((tx) => tx.signature === signature) ?? null;
  }
  async put(tx: PreparedTx): Promise<void> {
    this.byKey.set(tx.key, tx);
  }
}

export class PgPreparedStore implements PreparedStore {
  constructor(private readonly db: Db) {}
  async get(key: string): Promise<PreparedTx | null> {
    const row = await this.db.damPrepared.findUnique({ where: { key } });
    return row ? (row.data as unknown as PreparedTx) : null;
  }
  async bySignature(signature: string): Promise<PreparedTx | null> {
    const row = await this.db.damPrepared.findUnique({ where: { signature } });
    return row ? (row.data as unknown as PreparedTx) : null;
  }
  async put(tx: PreparedTx): Promise<void> {
    const fields = { signature: tx.signature, mint: tx.mint, kind: tx.kind, data: tx as unknown as object };
    await this.db.damPrepared.upsert({ where: { key: tx.key }, create: { key: tx.key, ...fields }, update: fields });
  }
}

/** The vault that is a coin's dam: where its key is and what it trades. */
export interface DamVault {
  campaignId: string;
  keyId: string;
  address: string;
  mint: string;
  tokenProgram: string;
  decimals: number;
  /** What the coin is paired with. Only SOL is handled. */
  quoteMint: string;
}

export interface LiveDamChainDeps {
  network: DamNetwork;
  reader: ChainReader;
  /** For Pump's SDK, which reads pool state itself. */
  connection: Connection;
  signer: VaultSigner;
  /** The purchase venues, in order of preference: the ones the round runner uses for SOL purchases. */
  adapters: SwapAdapter[];
  readPumpState(mint: string): Promise<PumpState>;
  vaultOf(mint: string): Promise<DamVault | null>;
  prepared: PreparedStore;
  fees: { slippageBps: number; priorityFeeMicroLamports: bigint; maxPriorityFeeMicroLamports: bigint; maxComputeUnits: number };
  /** Must be true for anything to be signed on mainnet, in addition to everything else. */
  mainnetExecution: boolean;
  now?: () => number;
}

/** On top of the order itself: what a purchase may cost the vault in network fee and the rent of its own token accounts. */
export const DAM_PURCHASE_ALLOWANCE_LAMPORTS = 5_000_000n;
/** How long a signed transaction is treated as possibly still landing before the chain is asked for certain. */
const PREPARED_TTL_MS = 90_000;
const BURN_CHECKED_TAG = 15;

const WSOL = NATIVE_MINT.toBase58();
/** A short, stable identity of a runner step, for the signer's audit log. */
const auditId = (key: string) => `dam-${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;

export class LiveDamChain implements DamChain {
  readonly simulated = false;
  readonly network: DamNetwork;

  constructor(private readonly deps: LiveDamChainDeps) {
    this.network = deps.network;
  }

  nowMs(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private async vault(mint: string): Promise<DamVault> {
    const vault = await this.deps.vaultOf(mint);
    if (!vault) throw new Error(`No vault is registered for ${mint}`);
    if (vault.quoteMint !== WSOL) throw new Error("Only coins paired with SOL are handled by the DAM engine");
    return vault;
  }

  async pool(mint: string): Promise<{ identity: PoolIdentity; reserves: PoolReserves } | null> {
    const vault = await this.deps.vaultOf(mint);
    if (!vault || vault.quoteMint !== WSOL) return null;
    const pool = await readCoinPool(this.deps.connection, new PublicKey(mint), NATIVE_MINT);
    if (!pool) return null;
    return {
      identity: {
        address: pool.address.toBase58(),
        program: pool.program.toBase58(),
        baseMint: pool.baseMint.toBase58(),
        quoteMint: pool.quoteMint.toBase58(),
        baseDecimals: pool.baseDecimals,
        quoteDecimals: pool.quoteDecimals,
        baseTokenProgram: pool.baseTokenProgram.toBase58(),
        quoteTokenProgram: pool.quoteTokenProgram.toBase58(),
        baseVaultOwner: pool.baseVaultOwner.toBase58(),
        quoteVaultOwner: pool.quoteVaultOwner.toBase58(),
        lpMint: pool.lpMint.toBase58(),
      },
      // Prices come from the pricing reserve. A deposit is sized again on the pool's own figures when it is built.
      reserves: { base: pool.base, quote: pool.quotePricing, feeBps: pool.feeBps, lpSupply: pool.lpSupply },
    };
  }

  private request(vault: DamVault, lamports: bigint): SwapRequest {
    const { fees } = this.deps;
    return {
      vault: new PublicKey(vault.address),
      mint: new PublicKey(vault.mint),
      tokenProgram: new PublicKey(vault.tokenProgram),
      decimals: vault.decimals,
      inputLamports: lamports,
      slippageBps: BigInt(fees.slippageBps),
      maxPriorityFeeMicroLamports: fees.maxPriorityFeeMicroLamports,
      maxComputeUnits: fees.maxComputeUnits,
    };
  }

  private async venue(mint: string): Promise<{ adapter: SwapAdapter; pump: PumpState } | null> {
    const pump = await this.deps.readPumpState(mint);
    const adapter = this.deps.adapters.find((a) => a.supports(pump));
    return adapter ? { adapter, pump } : null;
  }

  async quoteBuy(mint: string, order: bigint): Promise<BuyQuote | null> {
    if (order <= 0n) return null;
    const vault = await this.deps.vaultOf(mint);
    if (!vault || vault.quoteMint !== WSOL) return null;
    const venue = await this.venue(mint);
    if (!venue) return null;
    let quoted;
    try {
      quoted = await venue.adapter.quote(this.request(vault, order));
    } catch {
      return null;
    }
    const { expectedOut, priceImpactBps, fetchedAtMs } = quoted.quote;
    if (expectedOut <= 0n) return null;
    const impactPpm = priceImpactBps === null ? null : Number(priceImpactBps) * 100;
    return {
      pool: venue.pump.pool ?? `${venue.adapter.name}:${mint}`,
      input: order,
      expectedOut,
      impactPpm,
      // The venues report the fee inside the price; it is not known separately here.
      tradeFee: 0n,
      // The price before the order: what the order pays, with its own price impact taken out.
      mid: { quote: order * 1_000_000n, base: expectedOut * BigInt(1_000_000 + Math.max(impactPpm ?? 0, 0)) },
      fetchedAtMs,
      simulationOk: true,
    };
  }

  async prepare(intent: ChainIntent, key: string): Promise<{ signature: string; expiresAtMs: number }> {
    const { deps } = this;
    if (deps.network === "mainnet-beta" && !deps.mainnetExecution) throw new Error("DAM execution on mainnet is switched off");
    const existing = await deps.prepared.get(key);
    if (existing && (await deps.reader.getBlockHeight()) <= existing.lastValidBlockHeight) return { signature: existing.signature, expiresAtMs: existing.expiresAtMs };

    const vault = await this.vault(intent.mint);
    const owner = new PublicKey(vault.address);
    const mint = new PublicKey(vault.mint);
    const poolAddress = coinPoolAddress(mint, NATIVE_MINT);
    if ("pool" in intent && intent.pool !== poolAddress.toBase58()) throw new Error("The step names a pool that is not this coin's own pool");
    const base = { campaignId: vault.campaignId, roundId: auditId(key), mint: vault.mint, tokenProgram: vault.tokenProgram };
    const lpMint = pumpSwapLpMint(poolAddress);

    let transaction: VersionedTransaction;
    let lastValidBlockHeight: number;
    let signing: SigningIntent;

    if (intent.kind === "BUY" || intent.kind === "LP_SWAP") {
      const lamports = intent.kind === "BUY" ? intent.order : intent.quoteIn;
      const venue = await this.venue(intent.mint);
      if (!venue) throw new Error("No venue can buy this coin right now");
      // The transaction itself must enforce the minimum the step was planned with. The venue takes a
      // slippage allowance, so the allowance is set to what lies between its price now and that minimum.
      const first = await venue.adapter.quote(this.request(vault, lamports));
      if (first.quote.expectedOut < intent.minOut) throw new Error(`The price has moved past the planned minimum (${first.quote.expectedOut} expected, ${intent.minOut} planned)`);
      const room = ((first.quote.expectedOut - intent.minOut) * 10_000n) / first.quote.expectedOut;
      const allowance = BigInt(deps.fees.slippageBps);
      const request = { ...this.request(vault, lamports), slippageBps: room < allowance ? room : allowance };
      const quoted = request.slippageBps === allowance ? first : await venue.adapter.quote(request);
      if (quoted.quote.minOut < intent.minOut) throw new Error(`The venue's minimum (${quoted.quote.minOut}) is below the planned minimum (${intent.minOut})`);
      const route = venue.adapter.validateRoute(quoted, request, { maxPriceImpactBps: 10_000n, maxSlippageBps: BigInt(deps.fees.slippageBps), maxQuoteAgeMs: 30_000, requirePriceImpact: false }, this.nowMs());
      if (!route.ok) throw new Error(`The purchase was refused: ${[...route.quoteRejections, ...route.violations.map((v) => v.rule)].join(", ")}`);
      const probe = await venue.adapter.buildTransaction(quoted, request, deps.fees.maxComputeUnits);
      const effect = await venue.adapter.simulate(probe, quoted, request);
      const built = await venue.adapter.buildTransaction(quoted, request, Math.min(deps.fees.maxComputeUnits, Math.ceil(effect.unitsConsumed * 1.2) + 2_000));
      transaction = built.transaction;
      lastValidBlockHeight = built.lastValidBlockHeight;
      signing = { kind: "SWAP", ...base, maxLamportsOut: (lamports + DAM_PURCHASE_ALLOWANCE_LAMPORTS).toString(), minTokensIn: quoted.quote.minOut.toString(), venuePrograms: quoted.venuePrograms };
    } else if (intent.kind === "BURN" || intent.kind === "LP_LOCK") {
      const latest = await deps.reader.getLatestBlockhash();
      lastValidBlockHeight = latest.lastValidBlockHeight;
      const burnsLp = intent.kind === "LP_LOCK";
      const amount = burnsLp ? intent.lpAmount : intent.amount;
      let decimals = vault.decimals;
      if (burnsLp) {
        const account = await deps.reader.getAccount(lpMint);
        if (!account || !account.owner.equals(TOKEN_2022_PROGRAM_ID)) throw new Error("The pool's LP mint was not found");
        decimals = account.data[44] ?? 0;
      }
      transaction = buildBurnTransaction(
        { vault: owner, mint: burnsLp ? lpMint : mint, tokenProgram: burnsLp ? TOKEN_2022_PROGRAM_ID : new PublicKey(vault.tokenProgram), decimals, amount, computeUnitPriceMicroLamports: deps.fees.priorityFeeMicroLamports, maxPriorityFeeMicroLamports: deps.fees.maxPriorityFeeMicroLamports, maxComputeUnits: deps.fees.maxComputeUnits },
        latest.blockhash,
        60_000,
      );
      signing = burnsLp ? { kind: "LP_BURN", ...base, poolQuoteMint: WSOL, amount: amount.toString() } : { kind: "BURN", ...base, decimals, amount: amount.toString() };
    } else {
      const deposit = await buildLpDeposit(deps.connection, { mint, quoteMint: NATIVE_MINT, vault: owner, maxBaseIn: intent.maxBaseIn, maxQuoteIn: intent.maxQuoteIn, slippageBps: deps.fees.slippageBps, maxPriorityFeeMicroLamports: deps.fees.maxPriorityFeeMicroLamports, maxComputeUnits: deps.fees.maxComputeUnits });
      const latest = await deps.reader.getLatestBlockhash();
      lastValidBlockHeight = latest.lastValidBlockHeight;
      const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(400_000, deps.fees.maxComputeUnits) }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: deps.fees.priorityFeeMicroLamports }), ...deposit.instructions];
      transaction = new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: latest.blockhash, instructions }).compileToV0Message());
      signing = { kind: "LP_DEPOSIT", ...base, poolQuoteMint: WSOL, poolQuoteTokenProgram: TOKEN_PROGRAM_ID.toBase58(), maxBaseIn: deposit.maxBaseIn.toString(), maxQuoteIn: deposit.maxQuoteIn.toString(), minLpOut: deposit.lpOut.toString() };
    }

    if (transaction.serialize().length > MAX_TRANSACTION_BYTES) throw new Error("The transaction exceeds the Solana size limit");
    const signature = await deps.signer.sign({ keyId: vault.keyId, transaction: Buffer.from(transaction.serialize()).toString("base64"), intent: signing });
    attachVaultSignature(transaction, owner, signature);
    const expiresAtMs = this.nowMs() + PREPARED_TTL_MS;
    await deps.prepared.put({ key, signature, raw: Buffer.from(transaction.serialize()).toString("base64"), lastValidBlockHeight, expiresAtMs, kind: intent.kind, mint: vault.mint, vault: vault.address, lpMint: lpMint.toBase58(), pool: poolAddress.toBase58() });
    return { signature, expiresAtMs };
  }

  async broadcast(signature: string): Promise<void> {
    const prepared = await this.deps.prepared.bySignature(signature);
    if (!prepared) throw new Error("No prepared transaction with this signature");
    await this.deps.reader.send(Buffer.from(prepared.raw, "base64"));
  }

  async outcome(signature: string): Promise<Outcome> {
    const { reader } = this.deps;
    const prepared = await this.deps.prepared.bySignature(signature);
    const status = await reader.getSignatureStatus(signature);
    if (status.state === "NOT_FOUND") {
      // Gone only when the chain has passed the last block the transaction could land in and still does not know it.
      if (!prepared) return { status: "NOT_FOUND" };
      if ((await reader.getBlockHeight()) <= prepared.lastValidBlockHeight) return { status: "PENDING" };
      return (await reader.getSignatureStatus(signature)).state === "NOT_FOUND" ? { status: "NOT_FOUND" } : { status: "PENDING" };
    }
    if (status.state !== "FINALIZED") return { status: "PENDING" };
    const tx = await reader.getTransaction(signature);
    if (!tx || !prepared) return { status: "PENDING" };
    const atMs = tx.blockTime !== null ? tx.blockTime * 1_000 : this.nowMs();
    if (tx.err) return { status: "FAILED", atMs, networkFee: tx.feeLamports, error: JSON.stringify(tx.err) };
    return { status: "FINALIZED", atMs, effects: await this.effects(tx, prepared) };
  }

  /** What a landed transaction did to the vault, from the transaction itself. */
  private async effects(tx: TxFacts, prepared: PreparedTx): Promise<Effects> {
    const index = tx.accountKeys.indexOf(prepared.vault);
    const lamports = index === -1 ? 0n : (tx.postBalances[index] ?? 0n) - (tx.preBalances[index] ?? 0n);
    const held = (balances: TxFacts["preTokenBalances"], mint: string) => balances.filter((b) => b.owner === prepared.vault && b.mint === mint).reduce((sum, b) => sum + b.amount, 0n);
    const delta = (mint: string | null) => (mint ? held(tx.postTokenBalances, mint) - held(tx.preTokenBalances, mint) : 0n);
    // Rent: what the vault's own token accounts opened in this transaction hold. A wrapped-SOL account is closed again and holds nothing.
    let rent = 0n;
    for (const balance of tx.postTokenBalances) {
      if (balance.owner !== prepared.vault || balance.mint === WSOL) continue;
      const at = tx.accountKeys.indexOf(balance.account);
      if (at !== -1 && (tx.preBalances[at] ?? 0n) === 0n) rent += tx.postBalances[at] ?? 0n;
    }
    const lp = delta(prepared.lpMint);
    const effects: Effects = {
      // The quote token is SOL: what left the vault, less the network fee and the rent it paid.
      quote: lamports + tx.feeLamports + rent,
      base: delta(prepared.mint),
      lp,
      networkFee: tx.feeLamports,
      rent,
      program: tx.instructions.map((ix) => ix.programId).find((program) => program === PROGRAM_IDS.PUMP_AMM || program === PROGRAM_IDS.PUMP || program === PROGRAM_IDS.JUPITER_V6) ?? null,
    };
    if (prepared.kind === "LP_LOCK") effects.lock = await this.lockEvidence(tx, prepared, lp);
    return effects;
  }

  /** What the chain shows about a lock: LP tokens destroyed by a burn, of a mint only the pool can issue. */
  private async lockEvidence(tx: TxFacts, prepared: PreparedTx, lpDelta: bigint): Promise<LockEvidence> {
    const burned = tx.instructions.some((ix) => (ix.programId === TOKEN_2022_PROGRAM_ID.toBase58() || ix.programId === TOKEN_PROGRAM_ID.toBase58()) && ix.data[0] === BURN_CHECKED_TAG && ix.accounts[1] === prepared.lpMint);
    let onlyPoolIssues = false;
    if (prepared.lpMint && prepared.pool) {
      const mint = await this.deps.reader.getAccount(new PublicKey(prepared.lpMint));
      // An SPL mint starts with its mint authority: a 4-byte tag, then the key.
      if (mint && mint.data.length >= 36) onlyPoolIssues = mint.data.readUInt32LE(0) === 0 || new PublicKey(mint.data.subarray(4, 36)).toBase58() === prepared.pool;
    }
    return { method: burned && lpDelta < 0n ? "LP_BURN" : "UNKNOWN", lpAmount: lpDelta < 0n ? -lpDelta : 0n, finalized: true, withdrawAuthority: null, recoveryAuthority: null, unlocksAtMs: null, lpMintAuthorityIsPool: onlyPoolIssues };
  }
}
