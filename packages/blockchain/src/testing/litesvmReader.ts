/**
 * TEST FIXTURE — a ChainReader backed by LiteSVM, an in-process Solana VM that executes
 * real transactions against the real SPL Token programs. It is not a mock of results:
 * balances and failures come from actual program execution. It does not model the
 * network (leaders, forks, propagation); fault-injection hooks stand in for those.
 */
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, VersionedTransaction, type AddressLookupTableAccount, type Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import { SIGNATURE_FEE_LAMPORTS } from "../constants";
import type { AccountData, ChainReader, SignatureInfo, SignatureStatus, SimulationResult, TokenBalanceFact, TokenHolding, TxFacts } from "../reader";

const BLOCKHASH_LIFETIME = 150;

export class LiteSvmChainReader implements ChainReader {
  readonly svm: LiteSVM;
  private readonly facts = new Map<string, TxFacts>();
  private readonly history: Array<{ signature: string; accounts: string[] }> = [];
  private slot = 100;
  private blockHeight = 1_000;

  /** Fault injection: the next `send` is accepted but never executes (lost broadcast). */
  dropNextSend = false;
  /** Fault injection: the next `send` executes, then throws (RPC timeout after broadcast). */
  timeoutAfterNextSend = false;
  /** Fault injection: the next `send` throws without executing (RPC unavailable). */
  failNextSend = false;
  /** Every raw transaction passed to `send`, for assertions. */
  readonly sent: Uint8Array[] = [];

  /** `clock` supplies block times, so tests can control time. */
  constructor(private readonly clock: () => number = Date.now) {
    this.svm = new LiteSVM().withSigverify(false).withNativeMints();
  }

  /** Advances the chain; blockhashes issued more than 150 blocks ago stop being valid. */
  advanceBlocks(count: number): void {
    this.blockHeight += count;
    this.slot += count;
    if (count >= BLOCKHASH_LIFETIME) this.svm.expireBlockhash();
  }

  private toData(address: PublicKey): AccountData | null {
    const account = this.svm.getAccount(address);
    if (!account || (account.lamports === 0 && account.data.length === 0)) return null;
    return { owner: account.owner, lamports: BigInt(account.lamports), data: Buffer.from(account.data), executable: account.executable };
  }

  async getAccount(address: PublicKey): Promise<AccountData | null> {
    return this.toData(address);
  }

  async getMultipleAccounts(addresses: PublicKey[]): Promise<Array<AccountData | null>> {
    return addresses.map((a) => this.toData(a));
  }

  async getBalance(address: PublicKey): Promise<bigint> {
    return this.svm.getBalance(address) ?? 0n;
  }

  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    return { blockhash: this.svm.latestBlockhash(), lastValidBlockHeight: this.blockHeight + BLOCKHASH_LIFETIME };
  }

  async getBlockHeight(): Promise<number> {
    return this.blockHeight;
  }

  async getMinimumBalanceForRentExemption(space: number): Promise<bigint> {
    return this.svm.minimumBalanceForRentExemption(BigInt(space));
  }

  async getSignatureStatus(signature: string): Promise<SignatureStatus> {
    const tx = this.facts.get(signature);
    return tx ? { state: "FINALIZED", err: tx.err, slot: tx.slot } : { state: "NOT_FOUND", err: null, slot: null };
  }

  async getTransaction(signature: string): Promise<TxFacts | null> {
    return this.facts.get(signature) ?? null;
  }

  async getSignaturesForAddress(address: PublicKey, options: { until?: string; before?: string; limit: number }): Promise<SignatureInfo[]> {
    const key = address.toBase58();
    const newestFirst = this.history.filter((h) => h.accounts.includes(key)).reverse();
    const out: SignatureInfo[] = [];
    for (const entry of newestFirst) {
      if (entry.signature === options.until) break;
      const tx = this.facts.get(entry.signature)!;
      out.push({ signature: entry.signature, slot: tx.slot, err: tx.err, blockTime: tx.blockTime });
      if (out.length >= options.limit) break;
    }
    return out;
  }

  /** Token accounts a test created outside a transaction sent through this reader. */
  readonly knownTokenAccounts = new Set<string>();

  /**
   * The VM cannot list a program's accounts, so this looks at every account that appeared in a
   * transaction sent through this reader (plus `knownTokenAccounts`) and reads each one live.
   */
  async getTokenHoldings(mint: PublicKey, tokenProgram: PublicKey): Promise<TokenHolding[]> {
    const seen = new Set<string>([...this.knownTokenAccounts, ...this.history.flatMap((entry) => entry.accounts)]);
    const out: TokenHolding[] = [];
    for (const address of seen) {
      const account = this.toData(new PublicKey(address));
      if (!account || !account.owner.equals(tokenProgram) || account.data.length < 165) continue;
      if (!new PublicKey(account.data.subarray(0, 32)).equals(mint)) continue;
      out.push({ account: address, owner: new PublicKey(account.data.subarray(32, 64)).toBase58(), amount: account.data.readBigUInt64LE(64) });
    }
    return out;
  }

  async getAddressLookupTables(addresses: PublicKey[]): Promise<AddressLookupTableAccount[]> {
    if (addresses.length > 0) throw new Error("LiteSvmChainReader does not support address lookup tables");
    return [];
  }

  async simulate(transaction: Transaction | VersionedTransaction, watch: PublicKey[]): Promise<SimulationResult> {
    const result = this.svm.simulateTransaction(transaction);
    if (result instanceof FailedTransactionMetadata) {
      return { err: result.err().toString(), logs: result.meta().logs(), unitsConsumed: Number(result.meta().computeUnitsConsumed()), accounts: watch.map(() => null) };
    }
    const post = new Map(result.postAccounts().map(([address, account]) => [address.toBase58(), account]));
    return {
      err: null,
      logs: result.meta().logs(),
      unitsConsumed: Number(result.meta().computeUnitsConsumed()),
      accounts: watch.map((address) => {
        const account = post.get(address.toBase58());
        if (!account) return this.toData(address);
        return { owner: new PublicKey(account.owner()), lamports: account.lamports(), data: Buffer.from(account.data()), executable: account.executable() };
      }),
    };
  }

  private tokenFacts(keys: PublicKey[]): TokenBalanceFact[] {
    const out: TokenBalanceFact[] = [];
    for (const key of keys) {
      const account = this.toData(key);
      if (!account || account.data.length < 165) continue;
      if (!account.owner.equals(TOKEN_PROGRAM_ID) && !account.owner.equals(TOKEN_2022_PROGRAM_ID)) continue;
      out.push({
        account: key.toBase58(),
        mint: new PublicKey(account.data.subarray(0, 32)).toBase58(),
        owner: new PublicKey(account.data.subarray(32, 64)).toBase58(),
        amount: account.data.readBigUInt64LE(64),
      });
    }
    return out;
  }

  async send(rawTransaction: Uint8Array): Promise<string> {
    this.sent.push(rawTransaction);
    const transaction = VersionedTransaction.deserialize(rawTransaction);
    const signature = bs58.encode(transaction.signatures[0]!);
    if (this.failNextSend) {
      this.failNextSend = false;
      throw new Error("RPC unavailable (injected)");
    }
    if (this.dropNextSend) {
      this.dropNextSend = false;
      return signature;
    }

    const message = transaction.message;
    const keys = message.staticAccountKeys;
    const preBalances = keys.map((k) => this.svm.getBalance(k) ?? 0n);
    const preTokenBalances = this.tokenFacts(keys);
    const result = this.svm.sendTransaction(transaction);
    const failed = result instanceof FailedTransactionMetadata;
    const postBalances = keys.map((k) => this.svm.getBalance(k) ?? 0n);

    let limit = 200_000n;
    let price = 0n;
    const instructions = message.compiledInstructions.map((ix) => {
      const programId = keys[ix.programIdIndex]!;
      if (programId.equals(ComputeBudgetProgram.programId)) {
        const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
        if (ix.data[0] === 2) limit = BigInt(view.getUint32(1, true));
        if (ix.data[0] === 3) price = view.getBigUint64(1, true);
      }
      return { programId: programId.toBase58(), accounts: ix.accountKeyIndexes.map((i) => keys[i]!.toBase58()), data: ix.data };
    });

    this.slot += 1;
    this.blockHeight += 1;
    const accountKeys = keys.map((k) => k.toBase58());
    this.facts.set(signature, {
      signature,
      slot: this.slot,
      blockTime: Math.floor(this.clock() / 1000),
      err: failed ? result.err().toString() : null,
      feeLamports: SIGNATURE_FEE_LAMPORTS * BigInt(message.header.numRequiredSignatures) + (limit * price + 999_999n) / 1_000_000n,
      accountKeys,
      signers: accountKeys.slice(0, message.header.numRequiredSignatures),
      preBalances,
      postBalances,
      instructions,
      preTokenBalances,
      postTokenBalances: this.tokenFacts(keys),
    });
    this.history.push({ signature, accounts: accountKeys });
    // LiteSVM rejects a second transaction with the same blockhash + identical message as a duplicate;
    // rolling the blockhash mirrors a live cluster where each round fetches a fresh one.
    this.svm.expireBlockhash();

    if (this.timeoutAfterNextSend) {
      this.timeoutAfterNextSend = false;
      throw new Error("RPC timeout after broadcast (injected)");
    }
    return signature;
  }
}
