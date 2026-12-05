import type { KeyStore, SpendLog, VaultKey } from "@holderflow/blockchain";
import { Keypair } from "@solana/web3.js";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, writeSync } from "node:fs";
import { join } from "node:path";

/**
 * Wraps and unwraps vault secret keys. The bundled implementation uses a local
 * AES-256-GCM master key; a production deployment should supply an encryptor backed by
 * a KMS or HSM (envelope encryption), so that the master key never exists on the host.
 */
export interface KeyEncryptor {
  readonly id: string;
  encrypt(plaintext: Uint8Array, aad: string): Promise<{ iv: string; tag: string; ciphertext: string }>;
  decrypt(blob: { iv: string; tag: string; ciphertext: string }, aad: string): Promise<Uint8Array>;
}

export class LocalAesEncryptor implements KeyEncryptor {
  readonly id = "local-aes-256-gcm";
  private readonly key: Buffer;

  constructor(masterKeyBase64: string) {
    this.key = Buffer.from(masterKeyBase64, "base64");
    if (this.key.length !== 32) throw new Error("SIGNER_MASTER_KEY must be 32 bytes, base64-encoded");
  }

  async encrypt(plaintext: Uint8Array, aad: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") };
  }

  async decrypt(blob: { iv: string; tag: string; ciphertext: string }, aad: string): Promise<Uint8Array> {
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(blob.iv, "base64"));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(blob.ciphertext, "base64")), decipher.final()]);
  }
}

interface StoredKey {
  keyId: string;
  address: string;
  /** Creator wallet this vault's funds can be returned to. Authenticated with the ciphertext. */
  refundAddress: string;
  label: string;
  encryptor: string;
  createdAt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

/**
 * One encrypted file per vault key. Plaintext secret keys exist only in this process's
 * memory, for the duration of a signing call. The key ID, vault address and refund address
 * are bound into the ciphertext as authenticated data: a file cannot be swapped for another
 * key's, and editing the refund address on disk makes the key undecryptable.
 */
export class EncryptedFileKeyStore implements KeyStore {
  constructor(
    private readonly directory: string,
    private readonly encryptor: KeyEncryptor,
  ) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  private path(keyId: string): string {
    if (!/^[A-Za-z0-9-]+$/.test(keyId)) throw new Error("invalid key id");
    return join(this.directory, `${keyId}.json`);
  }

  private static aad(record: Pick<StoredKey, "keyId" | "address" | "refundAddress">): string {
    return `${record.keyId}:${record.address}:${record.refundAddress}`;
  }

  async create(label: string, refundAddress: string): Promise<{ keyId: string; address: string }> {
    const keypair = Keypair.generate();
    const keyId = randomUUID();
    const address = keypair.publicKey.toBase58();
    const blob = await this.encryptor.encrypt(keypair.secretKey, EncryptedFileKeyStore.aad({ keyId, address, refundAddress }));
    const record: StoredKey = { keyId, address, refundAddress, label: label.slice(0, 80), encryptor: this.encryptor.id, createdAt: new Date().toISOString(), ...blob };
    this.writeDurably(this.path(keyId), JSON.stringify(record));
    keypair.secretKey.fill(0);
    return { keyId, address };
  }

  async load(keyId: string): Promise<VaultKey | null> {
    const file = this.path(keyId);
    if (!existsSync(file)) return null;
    const record = JSON.parse(readFileSync(file, "utf8")) as StoredKey;
    const secretKey = await this.encryptor.decrypt(record, EncryptedFileKeyStore.aad(record));
    if (Keypair.fromSecretKey(secretKey).publicKey.toBase58() !== record.address) throw new Error("stored key does not match its recorded address");
    return { secretKey, refundAddress: record.refundAddress };
  }

  /**
   * A vault address is handed out the moment this returns, and SOL may be sent to it
   * immediately — so the key must already be on stable storage, not in a page cache.
   */
  private writeDurably(file: string, contents: string): void {
    const fd = openSync(file, "wx", 0o600);
    try {
      writeSync(fd, contents);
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
  }

  /** Reads every key file and proves it decrypts to its recorded address. Used at start-up and by backups. */
  async verifyAll(): Promise<{ total: number; failed: string[] }> {
    const ids = readdirSync(this.directory).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
    const failed: string[] = [];
    for (const id of ids) {
      try {
        const key = await this.load(id);
        key?.secretKey.fill(0);
        if (!key) failed.push(id);
      } catch {
        failed.push(id);
      }
    }
    return { total: ids.length, failed };
  }

  count(): number {
    return readdirSync(this.directory).filter((f) => f.endsWith(".json")).length;
  }
}

/** Append-only JSONL spend log, replayed into memory on start, backing the signer's own 24-hour limit. */
export class FileSpendLog implements SpendLog {
  private entries: Array<{ keyId: string; lamports: bigint; atMs: number }> = [];

  constructor(private readonly file: string) {
    if (existsSync(file)) {
      for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
        const e = JSON.parse(line) as { keyId: string; lamports: string; atMs: number };
        this.entries.push({ keyId: e.keyId, lamports: BigInt(e.lamports), atMs: e.atMs });
      }
    }
  }

  async total(keyId: string, sinceMs: number): Promise<bigint> {
    this.entries = this.entries.filter((e) => e.atMs >= sinceMs - 86_400_000);
    return this.entries.filter((e) => e.keyId === keyId && e.atMs >= sinceMs).reduce((sum, e) => sum + e.lamports, 0n);
  }

  async record(keyId: string, lamports: bigint, atMs: number, signature: string): Promise<void> {
    appendFileSync(this.file, `${JSON.stringify({ keyId, lamports: lamports.toString(), atMs, signature })}\n`, { mode: 0o600 });
    this.entries.push({ keyId, lamports, atMs });
  }
}
