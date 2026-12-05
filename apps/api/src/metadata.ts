import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { MetadataStorage } from "./deps";

/** Identifies an image by its magic bytes. SVG and anything else executable or unknown is rejected. */
export function sniffImage(bytes: Buffer): "image/png" | "image/jpeg" | "image/gif" | "image/webp" | null {
  if (bytes.length < 12) return null;
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const head = bytes.subarray(0, 6).toString("latin1");
  if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/**
 * Development-only metadata storage: files on local disk, served by this API.
 * A real launch needs durable public storage (IPFS pinning, Arweave); plug that in by
 * implementing MetadataStorage. Refused on mainnet.
 */
export class LocalDevMetadataStorage implements MetadataStorage {
  readonly id = "local-dev";

  constructor(
    private readonly directory: string,
    private readonly publicBaseUrl: string,
  ) {
    mkdirSync(directory, { recursive: true });
  }

  async put(input: { image: Buffer; contentType: string; document: Record<string, unknown> }): Promise<{ uri: string; imageUri: string }> {
    const id = randomBytes(16).toString("hex");
    const imageUri = `${this.publicBaseUrl}/v1/metadata/${id}.img`;
    writeFileSync(join(this.directory, `${id}.img`), input.image);
    writeFileSync(join(this.directory, `${id}.type`), input.contentType);
    writeFileSync(join(this.directory, `${id}.json`), JSON.stringify({ ...input.document, image: imageUri }));
    return { uri: `${this.publicBaseUrl}/v1/metadata/${id}.json`, imageUri };
  }

  async get(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    if (!/^[a-f0-9]{32}\.(json|img)$/.test(key)) return null;
    const file = join(this.directory, key);
    if (!existsSync(file)) return null;
    const id = key.slice(0, 32);
    const contentType = key.endsWith(".json") ? "application/json; charset=utf-8" : readFileSync(join(this.directory, `${id}.type`), "utf8");
    return { body: readFileSync(file), contentType };
  }
}

export interface PinataConfig {
  /** A Pinata API JWT with permission to upload files. */
  jwt: string;
  /** Public IPFS gateway used in the stored links, without a trailing slash. */
  gatewayUrl: string;
  fetchImpl?: typeof fetch;
}

const EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/**
 * Production metadata storage: pins the token image and its metadata document to public
 * IPFS through Pinata's upload API (POST https://uploads.pinata.cloud/v3/files, multipart
 * `file` + `network=public`, bearer JWT; the content identifier is returned at `data.cid`).
 * IPFS content is addressed by its hash, so a stored document cannot be changed afterwards.
 *
 * Implemented from Pinata's API reference; exercised here against a stand-in for their
 * endpoint, not against the live service.
 */
export class PinataMetadataStorage implements MetadataStorage {
  readonly id = "ipfs-pinata";
  private static readonly ENDPOINT = "https://uploads.pinata.cloud/v3/files";

  constructor(private readonly config: PinataConfig) {}

  private async pin(body: Buffer, contentType: string, name: string): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(body)], { type: contentType }), name);
    form.append("network", "public");
    form.append("name", name);
    const response = await (this.config.fetchImpl ?? fetch)(PinataMetadataStorage.ENDPOINT, {
      method: "POST",
      headers: { authorization: `Bearer ${this.config.jwt}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Metadata storage refused the upload (HTTP ${response.status}).`);
    const payload = (await response.json().catch(() => null)) as { data?: { cid?: unknown } } | null;
    const cid = payload?.data?.cid;
    // A CID is base32/base58 text. Anything else would end up inside a public URL, so it is refused.
    if (typeof cid !== "string" || !/^[A-Za-z0-9]{32,120}$/.test(cid)) throw new Error("Metadata storage returned no content identifier.");
    return cid;
  }

  async put(input: { image: Buffer; contentType: string; document: Record<string, unknown> }): Promise<{ uri: string; imageUri: string }> {
    const gateway = this.config.gatewayUrl.replace(/\/+$/, "");
    const imageCid = await this.pin(input.image, input.contentType, `image.${EXTENSION[input.contentType] ?? "bin"}`);
    const imageUri = `${gateway}/${imageCid}`;
    const document = Buffer.from(JSON.stringify({ ...input.document, image: imageUri }));
    const documentCid = await this.pin(document, "application/json", "metadata.json");
    return { uri: `${gateway}/${documentCid}`, imageUri };
  }

  /** Files live on IPFS; this API does not serve them. */
  async get(): Promise<null> {
    return null;
  }
}
