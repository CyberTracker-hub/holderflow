import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

/**
 * DAM Shield: a signed statement of the terms DAM approved for a launch, which anyone can check.
 *
 * The signature is ML-DSA-65 as specified in NIST FIPS 204, from the maintained
 * `@noble/post-quantum` library. Nothing cryptographic is written here: this file only decides
 * what is signed (one unambiguous, versioned message) and what a valid signature does and does
 * not mean.
 *
 * What it is: the platform's own approval of a set of terms, separate from the creator's wallet
 * signature. What it is not: it does not make a wallet, a token, a vault or Solana resistant to
 * anything, and unless a program on the chain checks it, it is an attestation kept off the
 * chain, which is what `ENFORCEMENT` says.
 */

export const ALGORITHM = "ML-DSA-65";
export const STANDARD = "NIST FIPS 204";
/** Nothing on a chain checks these signatures in this build. The site says so wherever a result is shown. */
export const ENFORCEMENT = "OFF_CHAIN_ATTESTATION" as const;
export const TERMS_VERSION = 1;

export interface Recipient {
  /** OWN_DAM and BIG_DAM receive; BURN and LIQUIDITY name the shares that are destroyed or bound as liquidity, with the address they go to. */
  role: "OWN_DAM" | "BIG_DAM" | "BURN" | "LIQUIDITY";
  address: string;
  shareBps: number;
}

interface CommonTerms {
  version: typeof TERMS_VERSION;
  network: string;
  /** The program the terms are for. */
  programId: string;
  mint: string;
  /** The version of DAM's rules the approval was given under. */
  ruleVersion: string;
  /** Used once. A second approval with the same value is a replay. */
  nonce: string;
  /** ISO 8601, UTC. */
  issuedAt: string;
  expiresAt: string;
}

export interface LaunchTerms extends CommonTerms {
  purpose: "LAUNCH_TERMS";
  creator: string;
  recipients: Recipient[];
}

/** A change to something critical after launch gets a message of its own, which can never be read as launch terms. */
export interface ConfigChangeTerms extends CommonTerms {
  purpose: "CONFIG_CHANGE";
  field: string;
  from: string;
  to: string;
}

export type Terms = LaunchTerms | ConfigChangeTerms;

export class ShieldError extends Error {}

const CONTEXT: Record<Terms["purpose"], Uint8Array> = { LAUNCH_TERMS: utf8ToBytes("DAM.FUN/launch-terms/v1"), CONFIG_CHANGE: utf8ToBytes("DAM.FUN/config-change/v1") };

const isIso = (value: string) => typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;

/**
 * The exact bytes that are signed: JSON with the fields in one fixed order, recipients sorted,
 * and nothing else. Two sets of terms that mean the same thing give the same text, and any
 * field that is missing, extra or malformed is refused before anything is signed or checked.
 */
export function canonical(terms: Terms): string {
  if (terms.version !== TERMS_VERSION) throw new ShieldError("Unknown terms version");
  for (const key of ["network", "programId", "mint", "ruleVersion", "nonce"] as const) if (typeof terms[key] !== "string" || terms[key].length === 0 || terms[key].length > 128) throw new ShieldError(`Terms need ${key}`);
  if (!isIso(terms.issuedAt) || !isIso(terms.expiresAt)) throw new ShieldError("Times must be ISO 8601 in UTC");
  if (Date.parse(terms.expiresAt) <= Date.parse(terms.issuedAt)) throw new ShieldError("Terms must expire after they are issued");
  const common = { version: terms.version, purpose: terms.purpose, network: terms.network, programId: terms.programId, mint: terms.mint, ruleVersion: terms.ruleVersion, nonce: terms.nonce, issuedAt: terms.issuedAt, expiresAt: terms.expiresAt };
  if (terms.purpose === "LAUNCH_TERMS") {
    if (typeof terms.creator !== "string" || !terms.creator) throw new ShieldError("Terms need creator");
    if (!Array.isArray(terms.recipients) || terms.recipients.length === 0) throw new ShieldError("Terms need recipients");
    const recipients = terms.recipients.map((r) => {
      if (!["OWN_DAM", "BIG_DAM", "BURN", "LIQUIDITY"].includes(r.role) || typeof r.address !== "string" || !r.address || !Number.isInteger(r.shareBps) || r.shareBps < 0 || r.shareBps > 10_000) throw new ShieldError("Malformed recipient");
      return { role: r.role, address: r.address, shareBps: r.shareBps };
    });
    if (recipients.reduce((sum, r) => sum + r.shareBps, 0) !== 10_000) throw new ShieldError("Recipient shares must add up to 10,000 basis points");
    recipients.sort((a, b) => (a.role === b.role ? a.address.localeCompare(b.address) : a.role.localeCompare(b.role)));
    return JSON.stringify({ ...common, creator: terms.creator, recipients });
  }
  if (terms.purpose === "CONFIG_CHANGE") {
    for (const key of ["field", "from", "to"] as const) if (typeof terms[key] !== "string") throw new ShieldError(`Terms need ${key}`);
    return JSON.stringify({ ...common, field: terms.field, from: terms.from, to: terms.to });
  }
  throw new ShieldError("Unknown purpose");
}

export interface ShieldKey {
  /** First 16 hex characters of the SHA-256 of the public key. */
  keyId: string;
  /** "Test key" for every key made by `testKey`. */
  label: string;
  test: boolean;
  publicKey: string;
  /** The key signs approvals issued from this time. */
  validFrom: string;
  /** And until this time. Null: still in use. A retired key still verifies what it signed while it was valid. */
  validTo: string | null;
}

export const keyIdOf = (publicKey: Uint8Array): string => bytesToHex(sha256(publicKey)).slice(0, 16);

/**
 * A key pair derived from a piece of text. For the demo and for tests only: anyone who knows the
 * text has the key, so it is always labelled "Test key" and proves nothing about a real launch.
 */
export function testKey(seedText: string, validFrom: string, validTo: string | null = null): { key: ShieldKey; secretKey: Uint8Array } {
  const pair = ml_dsa65.keygen(sha256(utf8ToBytes(`dam-shield-test-key:${seedText}`)));
  return { key: { keyId: keyIdOf(pair.publicKey), label: "Test key", test: true, publicKey: bytesToHex(pair.publicKey), validFrom, validTo }, secretKey: pair.secretKey };
}

export interface Attestation {
  terms: Terms;
  algorithm: typeof ALGORITHM;
  keyId: string;
  /** Hex. */
  signature: string;
}

/** Signs terms with the platform's key. The key never leaves the process that holds it. */
export function attest(terms: Terms, secretKey: Uint8Array, keyId: string): Attestation {
  const signature = ml_dsa65.sign(utf8ToBytes(canonical(terms)), secretKey, { context: CONTEXT[terms.purpose] });
  return { terms, algorithm: ALGORITHM, keyId, signature: bytesToHex(signature) };
}

export interface Verification {
  /** The signature is by the named key over exactly these terms. */
  signatureValid: boolean;
  /** The named key is one of the platform's, and was the valid one when the terms were issued. */
  keyValidAtIssue: boolean;
  key: ShieldKey | null;
  expired: boolean;
  /** This approval was already used once. */
  replayed: boolean;
  /** A past launch can be checked forever: true when the signature and the historical key hold, whatever the date. */
  validAsRecord: boolean;
  /** True only for an unexpired, unused approval for the expected network and program. An expired one is never accepted for something new. */
  acceptableForNewAction: boolean;
  problems: string[];
}

/**
 * Checks an attestation. `validAsRecord` answers "did DAM approve these terms then?" and stays
 * true after expiry. `acceptableForNewAction` answers "may this be used now?" and needs more.
 */
export function verify(attestation: Attestation, keys: ShieldKey[], options: { nowMs: number; expect?: { network?: string; programId?: string; purpose?: Terms["purpose"] }; isUsed?: (nonce: string) => boolean }): Verification {
  const problems: string[] = [];
  const key = keys.find((k) => k.keyId === attestation.keyId) ?? null;
  let message: Uint8Array | null = null;
  try {
    message = utf8ToBytes(canonical(attestation.terms));
  } catch (error) {
    problems.push(error instanceof ShieldError ? error.message : "The terms are malformed.");
  }
  let signatureValid = false;
  if (!key) problems.push("The signature names a key that is not one of DAM's.");
  if (attestation.algorithm !== ALGORITHM) problems.push("The attestation names another signature algorithm.");
  if (key && message && attestation.algorithm === ALGORITHM) {
    try {
      signatureValid = ml_dsa65.verify(hexToBytes(attestation.signature), message, hexToBytes(key.publicKey), { context: CONTEXT[attestation.terms.purpose] });
    } catch {
      signatureValid = false;
    }
    if (!signatureValid) problems.push("The signature does not match these terms: they were changed after signing, or signed by another key.");
  }
  const issued = Date.parse(attestation.terms.issuedAt);
  const keyValidAtIssue = !!key && !Number.isNaN(issued) && issued >= Date.parse(key.validFrom) && (key.validTo === null || issued <= Date.parse(key.validTo));
  if (key && signatureValid && !keyValidAtIssue) problems.push("The key was not DAM's valid key when these terms were issued.");
  const expired = Number.isNaN(Date.parse(attestation.terms.expiresAt)) || options.nowMs >= Date.parse(attestation.terms.expiresAt);
  const replayed = options.isUsed ? options.isUsed(attestation.terms.nonce) : false;
  const validAsRecord = signatureValid && keyValidAtIssue;
  const expectProblems: string[] = [];
  if (options.expect?.network && options.expect.network !== attestation.terms.network) expectProblems.push(`The terms are for ${attestation.terms.network}, not ${options.expect.network}.`);
  if (options.expect?.programId && options.expect.programId !== attestation.terms.programId) expectProblems.push("The terms are for another program.");
  if (options.expect?.purpose && options.expect.purpose !== attestation.terms.purpose) expectProblems.push("The terms are for another purpose.");
  if (expired) expectProblems.push("The approval has expired, so it cannot be used for anything new.");
  if (replayed) expectProblems.push("The approval has already been used once.");
  if (!Number.isNaN(issued) && issued > options.nowMs) expectProblems.push("The approval is dated in the future.");
  return { signatureValid, keyValidAtIssue, key, expired, replayed, validAsRecord, acceptableForNewAction: validAsRecord && expectProblems.length === 0, problems: [...problems, ...(validAsRecord ? expectProblems : [])] };
}

export interface RegisteredSetup {
  network: string;
  mint: string;
  creator: string | null;
  /** The fee receivers as registered. Null: they could not be read, which is not agreement. */
  recipients: Array<{ address: string; shareBps: number }> | null;
}

/** Sets signed launch terms against what is actually registered for the token. Null: the registered setup could not be read. */
export function compareWithSetup(terms: LaunchTerms, setup: RegisteredSetup | null): { matches: boolean | null; differences: string[] } {
  if (!setup || setup.recipients === null) return { matches: null, differences: ["The token's registered setup could not be read, so it could not be compared."] };
  const differences: string[] = [];
  if (setup.network !== terms.network) differences.push(`Network: signed ${terms.network}, registered ${setup.network}.`);
  if (setup.mint !== terms.mint) differences.push("The mint is not the one that was signed.");
  if (setup.creator !== null && setup.creator !== terms.creator) differences.push("The creator is not the one that was signed.");
  const signed = new Map<string, number>();
  for (const r of terms.recipients) signed.set(r.address, (signed.get(r.address) ?? 0) + r.shareBps);
  const registered = new Map<string, number>();
  for (const r of setup.recipients) registered.set(r.address, (registered.get(r.address) ?? 0) + r.shareBps);
  for (const [address, share] of signed) if (registered.get(address) !== share) differences.push(`Receiver ${address}: signed ${share / 100}%, registered ${registered.has(address) ? `${registered.get(address)! / 100}%` : "nothing"}.`);
  for (const [address, share] of registered) if (!signed.has(address)) differences.push(`Receiver ${address} is registered with ${share / 100}% and was not in the signed terms.`);
  return { matches: differences.length === 0, differences };
}

/** Remembers which approvals have been used. `use` returns false the second time. */
export class NonceBook {
  private readonly used = new Set<string>();
  isUsed = (nonce: string): boolean => this.used.has(nonce);
  use(nonce: string): boolean {
    if (this.used.has(nonce)) return false;
    this.used.add(nonce);
    return true;
  }
}
