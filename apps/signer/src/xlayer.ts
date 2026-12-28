import { buildVaultTx, type TxEnvelope, type VaultIntent } from "@holderflow/xlayer/vault";
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { getAddress, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { KeyEncryptor } from "./keystore";

/**
 * The Big DAM's vault on X Layer. One key, made here, encrypted on disk with the same master
 * key as the Solana vaults, and never handed out: there is no endpoint that exports it or signs
 * a message with it.
 *
 * It signs two kinds of transaction and builds both itself (see `buildVaultTx`): a buy of the
 * main token through Flap's Portal, and a transfer of the main token to the dead address. The
 * caller supplies amounts, a nonce and gas figures, never a transaction. So whoever controls the
 * application server can, at worst, make the vault buy and burn the main token sooner or at a
 * worse price than it should, inside the limits below. They cannot send its OKB anywhere else.
 */
export interface XLayerLimits {
  /** The only token the vault buys and burns. Null: it signs nothing, and only gathers. */
  mainToken: string | null;
  /** Off: the vault exists and can be paid into, but signs nothing. */
  signingEnabled: boolean;
  maxBuyWei: bigint;
  /** Rolling 24 hours. Null: no ceiling. */
  maxDailyWei: bigint | null;
  maxGas: bigint;
  maxGasPriceWei: bigint;
}

export class XLayerRejected extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

interface StoredVault {
  address: string;
  encryptor: string;
  createdAt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

const DAY_MS = 86_400_000;

export class XLayerVault {
  private readonly file: string;
  private readonly spendFile: string;
  private spends: Array<{ wei: bigint; atMs: number }> = [];

  constructor(
    private readonly directory: string,
    private readonly encryptor: KeyEncryptor,
    private readonly limits: XLayerLimits,
    private readonly audit: (entry: Record<string, unknown>) => void,
    private readonly now: () => number = () => Date.now(),
  ) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = join(directory, "big-dam.json");
    this.spendFile = join(directory, "spend.jsonl");
    if (existsSync(this.spendFile)) {
      for (const line of readFileSync(this.spendFile, "utf8").split("\n").filter(Boolean)) {
        const entry = JSON.parse(line) as { wei: string; atMs: number };
        this.spends.push({ wei: BigInt(entry.wei), atMs: entry.atMs });
      }
    }
  }

  private static aad(address: string): string {
    return `xlayer-big-dam:${address}`;
  }

  private stored(): StoredVault | null {
    return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as StoredVault) : null;
  }

  address(): string | null {
    return this.stored()?.address ?? null;
  }

  /** Makes the vault's key, once. Asked again, it answers with the address it already has. */
  async create(): Promise<{ address: string; created: boolean }> {
    const existing = this.stored();
    if (existing) return { address: existing.address, created: false };
    const privateKey = generatePrivateKey();
    const address = privateKeyToAccount(privateKey).address;
    const blob = await this.encryptor.encrypt(Buffer.from(privateKey.slice(2), "hex"), XLayerVault.aad(address));
    const record: StoredVault = { address, encryptor: this.encryptor.id, createdAt: new Date(this.now()).toISOString(), ...blob };
    // OKB may be sent to the address the moment it is handed out, so the key is on stable storage first.
    const fd = openSync(this.file, "wx", 0o600);
    try {
      writeSync(fd, JSON.stringify(record));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const dir = openSync(this.directory, "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
    this.audit({ at: record.createdAt, kind: "XLAYER_VAULT_CREATED", address });
    return { address, created: true };
  }

  /** Proves the key on disk decrypts to its recorded address. Run at start-up. */
  async verify(): Promise<boolean> {
    const record = this.stored();
    if (!record) return true;
    try {
      const key = await this.encryptor.decrypt(record, XLayerVault.aad(record.address));
      return privateKeyToAccount(`0x${Buffer.from(key).toString("hex")}`).address === record.address;
    } catch {
      return false;
    }
  }

  private spentSince(sinceMs: number): bigint {
    this.spends = this.spends.filter((s) => s.atMs >= sinceMs);
    return this.spends.reduce((sum, s) => sum + s.wei, 0n);
  }

  private check(intent: VaultIntent, envelope: TxEnvelope): string {
    const { limits } = this;
    if (!limits.signingEnabled) throw new XLayerRejected("X Layer signing is switched off on this signer.");
    if (!limits.mainToken) throw new XLayerRejected("No main token is set on this signer, so there is nothing it may buy or burn.");
    if (!Number.isSafeInteger(envelope.nonce) || envelope.nonce < 0) throw new XLayerRejected("The nonce is not a whole number.");
    if (envelope.gas <= 0n || envelope.gas > limits.maxGas) throw new XLayerRejected("The gas limit is outside what this signer allows.");
    if (envelope.gasPrice <= 0n || envelope.gasPrice > limits.maxGasPriceWei) throw new XLayerRejected("The gas price is above what this signer allows.");
    if (intent.kind === "BUY") {
      if (intent.amountWei <= 0n || intent.minTokensOut <= 0n) throw new XLayerRejected("A buy needs an amount and a least amount out.");
      if (intent.amountWei > limits.maxBuyWei) throw new XLayerRejected("The buy is larger than this signer allows in one transaction.");
      if (limits.maxDailyWei !== null && this.spentSince(this.now() - DAY_MS) + intent.amountWei > limits.maxDailyWei) throw new XLayerRejected("The buy would pass this signer's 24-hour limit.");
    } else if (intent.amount <= 0n) throw new XLayerRejected("A burn needs an amount.");
    return getAddress(limits.mainToken);
  }

  async sign(intent: VaultIntent, envelope: TxEnvelope): Promise<Hex> {
    const record = this.stored();
    const base = { at: new Date(this.now()).toISOString(), kind: `XLAYER_${intent.kind}`, nonce: envelope.nonce, gas: envelope.gas.toString(), gasPrice: envelope.gasPrice.toString(), ...(intent.kind === "BUY" ? { amountWei: intent.amountWei.toString(), minTokensOut: intent.minTokensOut.toString() } : { amount: intent.amount.toString() }) };
    try {
      if (!record) throw new XLayerRejected("No vault has been made on this signer.");
      const token = this.check(intent, envelope);
      const tx = buildVaultTx(intent, token);
      const key = await this.encryptor.decrypt(record, XLayerVault.aad(record.address));
      let raw: Hex;
      try {
        const account = privateKeyToAccount(`0x${Buffer.from(key).toString("hex")}`);
        if (account.address !== record.address) throw new Error("stored key does not match its recorded address");
        // A legacy transaction with the chain id in its signature: valid on X Layer and nowhere else.
        raw = await account.signTransaction({ type: "legacy", chainId: tx.chainId, to: tx.to, data: tx.data, value: tx.value, nonce: envelope.nonce, gas: envelope.gas, gasPrice: envelope.gasPrice });
      } finally {
        key.fill(0);
      }
      if (intent.kind === "BUY") {
        const entry = { wei: intent.amountWei, atMs: this.now() };
        appendFileSync(this.spendFile, `${JSON.stringify({ wei: entry.wei.toString(), atMs: entry.atMs })}\n`, { mode: 0o600 });
        this.spends.push(entry);
      }
      this.audit({ ...base, outcome: "SIGNED", token, to: tx.to });
      return raw;
    } catch (error) {
      this.audit({ ...base, outcome: "REJECTED", reason: error instanceof XLayerRejected ? error.reason : "internal error" });
      throw error;
    }
  }
}
