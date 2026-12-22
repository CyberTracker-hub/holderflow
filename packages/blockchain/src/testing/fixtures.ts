/**
 * TEST FIXTURES for the blockchain layer. Nothing in this file is used in production.
 */
import {
  ACCOUNT_SIZE,
  MINT_SIZE,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnCheckedInstruction,
  createCloseAccountInstruction,
  createInitializeAccount3Instruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  createSyncNativeInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";
import type { CreatorFeeSource, PendingCreatorFees } from "../feeCollection";
import type { PumpState } from "../pump";
import type { KeyStore, SpendLog, VaultKey, VaultSigner } from "../signer";
import { BaseSwapAdapter, type AdapterRuntime, type SwapQuote, type SwapRequest } from "../swap/adapter";
import type { ConvertQuote, PairConvertRequest, PairConverter } from "../swap/pairConvert";
import type { PairQuote, PairSwapRequest, PairVenue } from "../swap/pairSwap";
import type { LiteSvmChainReader } from "./litesvmReader";

export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

/** In-memory key store. Production keys live only inside the signing service's encrypted store. */
export class MemoryKeyStore implements KeyStore {
  private readonly keys = new Map<string, { keypair: Keypair; refundAddress: string }>();
  async create(label: string, refundAddress: string): Promise<{ keyId: string; address: string }> {
    const keypair = Keypair.generate();
    const keyId = `test-${label}-${this.keys.size + 1}`;
    this.keys.set(keyId, { keypair, refundAddress });
    return { keyId, address: keypair.publicKey.toBase58() };
  }
  async load(keyId: string): Promise<VaultKey | null> {
    const entry = this.keys.get(keyId);
    return entry ? { secretKey: entry.keypair.secretKey, refundAddress: entry.refundAddress } : null;
  }
}

export class MemorySpendLog implements SpendLog {
  readonly entries: Array<{ keyId: string; lamports: bigint; atMs: number; signature: string }> = [];
  async total(keyId: string, sinceMs: number): Promise<bigint> {
    return this.entries.filter((e) => e.keyId === keyId && e.atMs >= sinceMs).reduce((sum, e) => sum + e.lamports, 0n);
  }
  async record(keyId: string, lamports: bigint, atMs: number, signature: string): Promise<void> {
    this.entries.push({ keyId, lamports, atMs, signature });
  }
}

/** Sends a transaction signed by local test keypairs and throws if it fails. */
export async function sendTestTransaction(reader: LiteSvmChainReader, payer: Keypair, instructions: TransactionInstruction[], extraSigners: Keypair[] = []): Promise<string> {
  const { blockhash } = await reader.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions }).compileToV0Message());
  tx.sign([payer, ...extraSigners]);
  const signature = await reader.send(tx.serialize());
  const facts = await reader.getTransaction(signature);
  if (facts?.err) throw new Error(`Test transaction failed: ${String(facts.err)}`);
  return signature;
}

export interface TestMint {
  mint: PublicKey;
  authority: Keypair;
  decimals: number;
}

/** Creates a legacy SPL mint and mints `supply` base units to `holder`. */
export async function createTestMint(
  reader: LiteSvmChainReader,
  options: { decimals?: number; supplyTo?: PublicKey; supply?: bigint; freezeAuthority?: boolean; keepMintAuthority?: boolean } = {},
): Promise<TestMint> {
  const authority = Keypair.generate();
  const mint = Keypair.generate();
  const decimals = options.decimals ?? 6;
  reader.svm.airdrop(authority.publicKey, 10_000_000_000n);
  const rent = await reader.getMinimumBalanceForRentExemption(MINT_SIZE);
  const instructions: TransactionInstruction[] = [
    SystemProgram.createAccount({ fromPubkey: authority.publicKey, newAccountPubkey: mint.publicKey, lamports: Number(rent), space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
    createInitializeMint2Instruction(mint.publicKey, decimals, authority.publicKey, options.freezeAuthority ? authority.publicKey : null),
  ];
  if (options.supplyTo && options.supply) {
    const ata = getAssociatedTokenAddressSync(mint.publicKey, options.supplyTo, true);
    instructions.push(
      createAssociatedTokenAccountIdempotentInstruction(authority.publicKey, ata, options.supplyTo, mint.publicKey),
      createMintToInstruction(mint.publicKey, ata, authority.publicKey, options.supply),
    );
  }
  await sendTestTransaction(reader, authority, instructions, [mint]);
  return { mint: mint.publicKey, authority, decimals };
}

export const PUMP_STATE_NOT_PUMP: PumpState = {
  venue: "NOT_PUMP",
  bondingCurve: null,
  migrated: false,
  quoteIsSol: false, quoteMint: null,
  creator: null,
  pool: null,
  feeSharing: null,
  virtualTokenReserves: null,
  virtualQuoteReserves: null,
};

/**
 * TEST-ONLY liquidity venue. No AMM program is available inside the local VM, so this
 * adapter "buys" wrapped SOL at 1:1 by wrapping lamports into the vault's own wSOL
 * account — a real on-chain token acquisition that passes the production swap policy
 * unchanged (wrap + SyncNative + a Memo instruction standing in for the venue call).
 * It exists to exercise quoting, validation, simulation, signing, confirmation and
 * settlement end to end. It is never registered outside tests.
 */
export class WrapFixtureAdapter extends BaseSwapAdapter {
  readonly name = "TEST-FIXTURE-wrap-sol";
  /** Reported price impact, adjustable to exercise policy rejections. */
  priceImpactBps = 10n;
  /** When set, the quote claims more output than the transaction can deliver. */
  overstateOutputBy = 0n;
  quoteAgeMs = 0;

  constructor(runtime: AdapterRuntime, private readonly now: () => number = Date.now) {
    super(runtime);
  }

  supports(): boolean {
    return true;
  }

  async quote(request: SwapRequest): Promise<SwapQuote> {
    if (!request.mint.equals(NATIVE_MINT)) throw new Error("WrapFixtureAdapter only supports the wSOL mint");
    const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, request.vault, true);
    const out = request.inputLamports + this.overstateOutputBy;
    return {
      quote: {
        adapter: this.name,
        inputLamports: request.inputLamports,
        expectedOut: out,
        minOut: out,
        priceImpactBps: this.priceImpactBps,
        slippageBps: request.slippageBps,
        fetchedAtMs: this.now() - this.quoteAgeMs,
      },
      instructions: [
        createAssociatedTokenAccountIdempotentInstruction(request.vault, wsol, request.vault, NATIVE_MINT),
        SystemProgram.transfer({ fromPubkey: request.vault, toPubkey: wsol, lamports: request.inputLamports }),
        createSyncNativeInstruction(wsol),
        new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [], data: Buffer.from("holderflow test venue") }),
      ],
      lookupTables: [],
      venuePrograms: [MEMO_PROGRAM_ID.toBase58()],
      routeSummary: { hops: 1, venues: "TEST FIXTURE (wrap SOL)" },
    };
  }
}

/**
 * TEST FIXTURE — creator fees waiting for a vault. The Pump programs cannot run in the local
 * VM, so the waiting fees are modelled as a wrapped-SOL account owned by the vault: closing it
 * pays its lamports to the vault in a transaction only the vault signs, which has the same
 * shape as a real collection (the vault pays the fee, SOL arrives).
 */
export class FixtureFeeSource implements CreatorFeeSource {
  readonly fixture = true as const;
  private account: PublicKey | null = null;
  private lamports = 0n;
  /** When set, the collection is built so that it fails (it closes the same account twice). */
  broken = false;

  constructor(private readonly reader: LiteSvmChainReader) {}

  /** Puts `lamports` of uncollected fees in front of `vault`. */
  async accrue(vault: PublicKey, lamports: bigint): Promise<void> {
    const payer = Keypair.generate();
    const account = Keypair.generate();
    this.reader.svm.airdrop(payer.publicKey, lamports + 1_000_000_000n);
    await sendTestTransaction(
      this.reader,
      payer,
      [
        SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: account.publicKey, lamports: Number(lamports), space: ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
        createInitializeAccount3Instruction(account.publicKey, NATIVE_MINT, vault),
      ],
      [account],
    );
    this.account = account.publicKey;
    this.lamports = lamports;
  }

  async pending(): Promise<PendingCreatorFees> {
    const live = this.account ? await this.reader.getAccount(this.account) : null;
    return { distributableLamports: live ? this.lamports : 0n, canDistribute: Boolean(live) };
  }

  async instructions(_mint: PublicKey, payer: PublicKey): Promise<TransactionInstruction[]> {
    if (!this.account) throw new Error("nothing accrued");
    const close = createCloseAccountInstruction(this.account, payer, payer);
    return this.broken ? [close, close] : [close];
  }
}

/**
 * TEST FIXTURE — a signer that signs fee collections without the production policy, because
 * the fixture above is not a Pump instruction. Everything else goes to the real signing core.
 * The production policy for collections is tested on its own (packages/security).
 */
export function withFixtureFeeCollection(core: VaultSigner, keys: KeyStore): VaultSigner {
  return {
    createVault: (label, refundAddress) => core.createVault(label, refundAddress),
    supports: async () => true,
    sign: async (request) => {
      if (request.intent.kind !== "COLLECT_FEES") return core.sign(request);
      const key = await keys.load(request.keyId);
      if (!key) throw new Error("unknown key");
      const message = VersionedTransaction.deserialize(Buffer.from(request.transaction, "base64")).message;
      return bs58.encode(nacl.sign.detached(message.serialize(), key.secretKey));
    },
  };
}

/**
 * TEST FIXTURE — a venue for a coin paired with a token other than SOL. Pump.fun's program
 * cannot run in the local VM, so a stock of the coin held by someone else, which the vault may
 * draw on, stands in for the bonding curve: a purchase moves coins from the stock into the
 * vault's own token account and destroys the pair tokens spent, in a transaction only the vault
 * signs. Pair tokens really leave the vault and coins really arrive, so quoting, simulation,
 * the limits, signing order, confirmation, settlement and the books run as in production.
 * The instruction rules of a real purchase are tested on their own (packages/security).
 */
export class FixturePairVenue implements PairVenue {
  priceImpactBps: bigint | null = 10n;
  /** Coins handed over per 1,000 base units of the pair token: the fixture's price. */
  coinsPer1000 = 500n;
  /** When set, the quote promises more than the transaction delivers. */
  overstateOutputBy = 0n;
  quoteAgeMs = 0;
  private stock: PublicKey | null = null;

  constructor(
    private readonly reader: LiteSvmChainReader,
    readonly quoteMint: PublicKey,
    private readonly decimals = 6,
    private readonly now: () => number = Date.now,
    readonly name = "TEST-FIXTURE-pair-stock",
  ) {}

  /** Replaceable, so a test can give one fixture the curve and another the pool. */
  supports: (pump: PumpState) => boolean = (pump) => !pump.quoteIsSol;

  /** Lets `vault` draw coins from `holder`'s account of `mint`. */
  async open(holder: Keypair, mint: PublicKey, vault: PublicKey): Promise<void> {
    this.stock = getAssociatedTokenAddressSync(mint, holder.publicKey, true);
    await sendTestTransaction(this.reader, holder, [createApproveInstruction(this.stock, vault, holder.publicKey, 2n ** 63n)]);
  }

  async quote(request: PairSwapRequest): Promise<PairQuote> {
    if (!this.stock) throw new Error("the fixture venue has no stock");
    const out = (request.spend * this.coinsPer1000) / 1_000n;
    const vaultAta = getAssociatedTokenAddressSync(request.mint, request.vault, true, request.tokenProgram);
    const quoteAta = getAssociatedTokenAddressSync(this.quoteMint, request.vault, true);
    return {
      venue: this.name,
      quoteMint: this.quoteMint,
      quoteTokenProgram: TOKEN_PROGRAM_ID,
      spend: request.spend,
      expectedOut: out + this.overstateOutputBy,
      minOut: out + this.overstateOutputBy,
      priceImpactBps: this.priceImpactBps,
      fetchedAtMs: this.now() - this.quoteAgeMs,
      instructions: [
        createAssociatedTokenAccountIdempotentInstruction(request.vault, vaultAta, request.vault, request.mint),
        createTransferCheckedInstruction(this.stock, request.mint, vaultAta, request.vault, out, this.decimals),
        createBurnCheckedInstruction(quoteAta, this.quoteMint, request.vault, request.spend, this.decimals),
        new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [], data: Buffer.from("holderflow test pair venue") }),
      ],
      venuePrograms: [MEMO_PROGRAM_ID.toBase58()],
    };
  }

  /** The fixture's own instructions are not a real venue's; the production rules are tested separately. */
  validate(): [] {
    return [];
  }
}

/**
 * TEST FIXTURE — an exchange of a pair token for SOL. No exchange program runs in the local VM,
 * so each quote puts the SOL it promises into a wrapped-SOL account the vault owns, and the
 * exchange moves it to the vault's own wrapped-SOL account, destroys the pair tokens spent and
 * unwraps, in a transaction only the vault signs. That is the shape of a real exchange for the
 * vault: it opens a wrapped-SOL account, receives into it, and closes it. Pair tokens really
 * leave and SOL really arrives, so quoting, simulation, the limits, signing order, confirmation,
 * settlement and the books run as in production.
 */
export class FixturePairConverter implements PairConverter {
  readonly name = "TEST-FIXTURE-pair-to-sol";
  priceImpactBps: bigint | null = 10n;
  /** Lamports paid per 1,000 base units of the pair token: the fixture's price. */
  lamportsPer1000 = 5_000n;
  /** When set, the quote promises more than the transaction pays out. */
  overstateBy = 0n;
  quoteAgeMs = 0;
  quotes = 0;
  private readonly bank = Keypair.generate();

  constructor(
    private readonly reader: LiteSvmChainReader,
    private readonly decimals = 6,
    private readonly now: () => number = Date.now,
  ) {
    reader.svm.airdrop(this.bank.publicKey, 1_000_000_000_000n);
  }

  async quote(request: PairConvertRequest): Promise<ConvertQuote> {
    this.quotes++;
    const out = (request.spend * this.lamportsPer1000) / 1_000n;
    if (out <= 0n) throw new Error("the fixture exchange pays out nothing for this amount");
    // The SOL this quote promises, wrapped, in an account the vault owns.
    const source = Keypair.generate();
    const rent = await this.reader.getMinimumBalanceForRentExemption(ACCOUNT_SIZE);
    await sendTestTransaction(
      this.reader,
      this.bank,
      [
        SystemProgram.createAccount({ fromPubkey: this.bank.publicKey, newAccountPubkey: source.publicKey, lamports: Number(rent + out), space: ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
        createInitializeAccount3Instruction(source.publicKey, NATIVE_MINT, request.vault),
      ],
      [source],
    );
    const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, request.vault, true);
    const quoteAta = getAssociatedTokenAddressSync(request.quoteMint, request.vault, true, request.quoteTokenProgram);
    return {
      converter: this.name,
      quoteMint: request.quoteMint,
      spend: request.spend,
      expectedLamports: out + this.overstateBy,
      minLamports: out + this.overstateBy,
      priceImpactBps: this.priceImpactBps,
      fetchedAtMs: this.now() - this.quoteAgeMs,
      instructions: [
        createAssociatedTokenAccountIdempotentInstruction(request.vault, wsol, request.vault, NATIVE_MINT),
        createTransferCheckedInstruction(source.publicKey, NATIVE_MINT, wsol, request.vault, out, 9),
        createBurnCheckedInstruction(quoteAta, request.quoteMint, request.vault, request.spend, this.decimals),
        createCloseAccountInstruction(wsol, request.vault, request.vault),
        new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [], data: Buffer.from("holderflow test exchange") }),
      ],
      lookupTables: [],
      venuePrograms: [MEMO_PROGRAM_ID.toBase58()],
      route: "TEST FIXTURE",
    };
  }

  /** The fixture's own instructions are not a real exchange's; the production rules are tested separately. */
  validate(): [] {
    return [];
  }
}

/**
 * TEST FIXTURE — a signer that signs pair purchases and exchanges without the production policy, because the
 * fixtures above are not venue programs. Everything else goes to the signer it wraps. The
 * production policy and effect limits for pair purchases are tested on their own.
 */
export function withFixturePairSwap(core: VaultSigner, keys: KeyStore): VaultSigner {
  return {
    createVault: (label, refundAddress) => core.createVault(label, refundAddress),
    supports: async () => true,
    sign: async (request) => {
      if (request.intent.kind !== "QUOTE_SWAP" && request.intent.kind !== "QUOTE_CONVERT") return core.sign(request);
      const key = await keys.load(request.keyId);
      if (!key) throw new Error("unknown key");
      const message = VersionedTransaction.deserialize(Buffer.from(request.transaction, "base64")).message;
      return bs58.encode(nacl.sign.detached(message.serialize(), key.secretKey));
    },
  };
}
