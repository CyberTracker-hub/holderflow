import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  Connection,
  PublicKey,
  type AddressLookupTableAccount,
  type Commitment,
  type Transaction,
  type VersionedTransaction,
} from "@solana/web3.js";

export interface AccountData {
  owner: PublicKey;
  lamports: bigint;
  data: Buffer;
  executable: boolean;
}

export type SignatureState = "NOT_FOUND" | "PROCESSED" | "CONFIRMED" | "FINALIZED";

export interface SignatureStatus {
  state: SignatureState;
  err: unknown | null;
  slot: number | null;
}

export interface TokenBalanceFact {
  account: string;
  mint: string;
  owner: string | null;
  amount: bigint;
}

/** Everything HOLDERFLOW needs to know about a landed transaction, in integers. */
export interface TxFacts {
  signature: string;
  slot: number;
  blockTime: number | null;
  err: unknown | null;
  feeLamports: bigint;
  accountKeys: string[];
  signers: string[];
  preBalances: bigint[];
  postBalances: bigint[];
  instructions: Array<{ programId: string; accounts: string[]; data: Uint8Array }>;
  preTokenBalances: TokenBalanceFact[];
  postTokenBalances: TokenBalanceFact[];
}

export interface SimulationResult {
  err: unknown | null;
  logs: string[];
  unitsConsumed: number | null;
  /** Post-simulation state of the watched accounts, in the order requested. */
  accounts: Array<AccountData | null>;
}

export interface SignatureInfo {
  signature: string;
  slot: number;
  err: unknown | null;
  blockTime: number | null;
}

/**
 * The read/write surface HOLDERFLOW needs from Solana. The production implementation
 * wraps @solana/web3.js with a fallback RPC; tests use a LiteSVM-backed implementation.
 */
/** One token account of a mint: who owns it and how much it holds. */
export interface TokenHolding {
  /** Address of the token account itself. */
  account: string;
  /** Wallet (or program address) that owns the token account. */
  owner: string;
  amount: bigint;
}

export interface ChainReader {
  getAccount(address: PublicKey): Promise<AccountData | null>;
  getMultipleAccounts(addresses: PublicKey[]): Promise<Array<AccountData | null>>;
  getBalance(address: PublicKey): Promise<bigint>;
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  getBlockHeight(): Promise<number>;
  getMinimumBalanceForRentExemption(space: number): Promise<bigint>;
  getSignatureStatus(signature: string): Promise<SignatureStatus>;
  getTransaction(signature: string): Promise<TxFacts | null>;
  getSignaturesForAddress(address: PublicKey, options: { until?: string; before?: string; limit: number }): Promise<SignatureInfo[]>;
  getAddressLookupTables(addresses: PublicKey[]): Promise<AddressLookupTableAccount[]>;
  /** Every token account of `mint` under `tokenProgram`, including empty ones. */
  getTokenHoldings(mint: PublicKey, tokenProgram: PublicKey): Promise<TokenHolding[]>;
  simulate(transaction: Transaction | VersionedTransaction, watch: PublicKey[]): Promise<SimulationResult>;
  /** Broadcasts a fully signed transaction and returns its signature. Never retries. */
  send(rawTransaction: Uint8Array): Promise<string>;
}

const toAccountData = (info: { owner: PublicKey; lamports: number; data: Buffer | Uint8Array; executable: boolean } | null): AccountData | null =>
  info ? { owner: info.owner, lamports: BigInt(info.lamports), data: Buffer.from(info.data), executable: info.executable } : null;

/** Highest transaction version this reader asks nodes for. What the platform itself builds stays version 0. */
export const MAX_TRANSACTION_VERSION = 1;

/** Production reader with a fallback RPC for reads. Sends always use the primary. */
export class Web3ChainReader implements ChainReader {
  private readonly primary: Connection;
  private readonly fallback: Connection | null;

  constructor(
    rpcUrl: string,
    fallbackUrl?: string,
    private readonly commitment: Commitment = "finalized",
  ) {
    this.primary = new Connection(rpcUrl, { commitment, disableRetryOnRateLimit: false });
    this.fallback = fallbackUrl ? new Connection(fallbackUrl, { commitment }) : null;
  }

  get connection(): Connection {
    return this.primary;
  }

  private async read<T>(fn: (c: Connection) => Promise<T>): Promise<T> {
    try {
      return await fn(this.primary);
    } catch (error) {
      if (!this.fallback) throw error;
      return fn(this.fallback);
    }
  }

  async getAccount(address: PublicKey): Promise<AccountData | null> {
    return toAccountData(await this.read((c) => c.getAccountInfo(address, this.commitment)));
  }

  async getMultipleAccounts(addresses: PublicKey[]): Promise<Array<AccountData | null>> {
    const out: Array<AccountData | null> = [];
    for (let i = 0; i < addresses.length; i += 100) {
      const chunk = addresses.slice(i, i + 100);
      const infos = await this.read((c) => c.getMultipleAccountsInfo(chunk, this.commitment));
      out.push(...infos.map(toAccountData));
    }
    return out;
  }

  async getBalance(address: PublicKey): Promise<bigint> {
    return BigInt(await this.read((c) => c.getBalance(address, this.commitment)));
  }

  getLatestBlockhash() {
    return this.read((c) => c.getLatestBlockhash("confirmed"));
  }

  getBlockHeight(): Promise<number> {
    return this.read((c) => c.getBlockHeight("confirmed"));
  }

  async getMinimumBalanceForRentExemption(space: number): Promise<bigint> {
    return BigInt(await this.read((c) => c.getMinimumBalanceForRentExemption(space)));
  }

  async getSignatureStatus(signature: string): Promise<SignatureStatus> {
    const { value } = await this.read((c) => c.getSignatureStatus(signature, { searchTransactionHistory: true }));
    if (!value) return { state: "NOT_FOUND", err: null, slot: null };
    const state: SignatureState =
      value.confirmationStatus === "finalized" ? "FINALIZED" : value.confirmationStatus === "confirmed" ? "CONFIRMED" : "PROCESSED";
    return { state, err: value.err ?? null, slot: value.slot };
  }

  async getTransaction(signature: string): Promise<TxFacts | null> {
    // Version 1 is the highest transaction format on mainnet (live since 2026-09). The number is a
    // ceiling: with 0 here, the node refuses every version 1 transaction with error -32015, and a
    // single such transaction touching a vault would stop that vault's deposits from being read.
    const tx = await this.read((c) =>
      c.getTransaction(signature, { maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION, commitment: this.commitment === "finalized" ? "finalized" : "confirmed" }),
    );
    if (!tx || !tx.meta) return null;
    const message = tx.transaction.message;
    const keys = message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
    const accountKeys: string[] = [];
    for (let i = 0; i < keys.length; i++) accountKeys.push(keys.get(i)!.toBase58());
    const tokenFacts = (list: typeof tx.meta.preTokenBalances): TokenBalanceFact[] =>
      (list ?? []).map((b) => ({
        account: accountKeys[b.accountIndex] ?? "",
        mint: b.mint,
        owner: b.owner ?? null,
        amount: BigInt(b.uiTokenAmount.amount),
      }));
    return {
      signature,
      slot: tx.slot,
      blockTime: tx.blockTime ?? null,
      err: tx.meta.err ?? null,
      feeLamports: BigInt(tx.meta.fee),
      accountKeys,
      signers: accountKeys.slice(0, message.header.numRequiredSignatures),
      preBalances: tx.meta.preBalances.map((b) => BigInt(b)),
      postBalances: tx.meta.postBalances.map((b) => BigInt(b)),
      instructions: message.compiledInstructions.map((ix) => ({
        programId: accountKeys[ix.programIdIndex] ?? "",
        accounts: ix.accountKeyIndexes.map((i) => accountKeys[i] ?? ""),
        data: ix.data,
      })),
      preTokenBalances: tokenFacts(tx.meta.preTokenBalances),
      postTokenBalances: tokenFacts(tx.meta.postTokenBalances),
    };
  }

  async getSignaturesForAddress(address: PublicKey, options: { until?: string; before?: string; limit: number }): Promise<SignatureInfo[]> {
    const list = await this.read((c) => c.getSignaturesForAddress(address, options, "finalized"));
    return list.map((s) => ({ signature: s.signature, slot: s.slot, err: s.err ?? null, blockTime: s.blockTime ?? null }));
  }

  async getAddressLookupTables(addresses: PublicKey[]): Promise<AddressLookupTableAccount[]> {
    const tables: AddressLookupTableAccount[] = [];
    for (const address of addresses) {
      const { value } = await this.read((c) => c.getAddressLookupTable(address));
      if (!value) throw new Error(`Address lookup table ${address.toBase58()} not found`);
      tables.push(value);
    }
    return tables;
  }

  async getTokenHoldings(mint: PublicKey, tokenProgram: PublicKey): Promise<TokenHolding[]> {
    // A token account starts with its mint (32 bytes), then its owner (32) and amount (u64).
    // Only owner and amount are fetched. Classic token accounts are always 165 bytes; Token-2022
    // accounts vary with their extensions, so no size filter is possible there.
    const filters: Array<{ memcmp: { offset: number; bytes: string } } | { dataSize: number }> = [{ memcmp: { offset: 0, bytes: mint.toBase58() } }];
    if (tokenProgram.equals(TOKEN_PROGRAM_ID)) filters.push({ dataSize: 165 });
    const accounts = await this.read((c) => c.getProgramAccounts(tokenProgram, { commitment: this.commitment, filters, dataSlice: { offset: 32, length: 40 } }));
    return accounts
      .filter((entry) => entry.account.data.length === 40)
      .map((entry) => {
        const data = Buffer.from(entry.account.data);
        return { account: entry.pubkey.toBase58(), owner: new PublicKey(data.subarray(0, 32)).toBase58(), amount: data.readBigUInt64LE(32) };
      });
  }

  async simulate(transaction: Transaction | VersionedTransaction, watch: PublicKey[]): Promise<SimulationResult> {
    const config = {
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed" as const,
      accounts: { encoding: "base64" as const, addresses: watch.map((w) => w.toBase58()) },
    };
    const versioned = "version" in transaction ? transaction : null;
    if (!versioned) throw new Error("Web3ChainReader.simulate requires a VersionedTransaction");
    const { value } = await this.primary.simulateTransaction(versioned, config);
    return {
      err: value.err ?? null,
      logs: value.logs ?? [],
      unitsConsumed: value.unitsConsumed ?? null,
      accounts: (value.accounts ?? []).map((a) =>
        a ? { owner: new PublicKey(a.owner), lamports: BigInt(a.lamports), data: Buffer.from(a.data[0] ?? "", "base64"), executable: a.executable } : null,
      ),
    };
  }

  send(rawTransaction: Uint8Array): Promise<string> {
    // Preflight is skipped because the executor has already simulated; maxRetries: 0
    // because resubmission is decided by our own reconciliation logic, never by the RPC.
    return this.primary.sendRawTransaction(rawTransaction, { skipPreflight: true, maxRetries: 0 });
  }
}
