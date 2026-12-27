import { describe, expect, it } from "vitest";
import { ALGORITHM, ENFORCEMENT, NonceBook, ShieldError, attest, canonical, compareWithSetup, testKey, verify, type ConfigChangeTerms, type LaunchTerms } from "./index";

const DAY = 86_400_000;
const T0 = Date.UTC(2027, 0, 4);
const iso = (ms: number) => new Date(ms).toISOString();
const current = testKey("current", iso(T0 - 30 * DAY));
const retired = testKey("retired", iso(T0 - 400 * DAY), iso(T0 - 30 * DAY));
const stranger = testKey("someone-else", iso(T0 - 30 * DAY));
const keys = [current.key, retired.key];

const terms = (over: Partial<LaunchTerms> = {}): LaunchTerms => ({
  version: 1,
  purpose: "LAUNCH_TERMS",
  network: "simulation",
  programId: "SimProgram1",
  mint: "SimMint1",
  creator: "SimCreator1",
  recipients: [{ role: "OWN_DAM", address: "SimVault1", shareBps: 8_000 }, { role: "BIG_DAM", address: "SimBig1", shareBps: 2_000 }],
  ruleVersion: "dam-rules-test-1",
  nonce: "nonce-1",
  issuedAt: iso(T0),
  expiresAt: iso(T0 + 600_000),
  ...over,
});
const signed = attest(terms(), current.secretKey, current.key.keyId);
const check = (a = signed, options: Partial<Parameters<typeof verify>[2]> = {}) => verify(a, keys, { nowMs: T0 + 1_000, expect: { network: "simulation", programId: "SimProgram1", purpose: "LAUNCH_TERMS" }, ...options });

describe("signed launch terms", () => {
  it("verify, and are acceptable for a new launch while they are fresh and unused", () => {
    expect(signed.algorithm).toBe(ALGORITHM);
    expect(ENFORCEMENT).toBe("OFF_CHAIN_ATTESTATION");
    expect(check()).toMatchObject({ signatureValid: true, keyValidAtIssue: true, expired: false, replayed: false, validAsRecord: true, acceptableForNewAction: true, problems: [] });
    expect(check().key).toMatchObject({ label: "Test key", test: true });
  });

  it("sign the same bytes whatever order the receivers are given in", () => {
    const reversed = terms({ recipients: [...terms().recipients].reverse() });
    expect(canonical(reversed)).toBe(canonical(terms()));
    expect(check({ ...signed, terms: reversed }).signatureValid).toBe(true);
  });

  it("fail when a receiver is changed", () => {
    const changed = { ...signed, terms: terms({ recipients: [{ role: "OWN_DAM", address: "SimVault1", shareBps: 8_000 }, { role: "BIG_DAM", address: "SomeoneElse", shareBps: 2_000 }] }) };
    expect(check(changed)).toMatchObject({ signatureValid: false, validAsRecord: false, acceptableForNewAction: false });
    expect(check(changed).problems.join(" ")).toContain("does not match these terms");
  });

  it("fail when 80/20 is changed", () => {
    const changed = { ...signed, terms: terms({ recipients: [{ role: "OWN_DAM", address: "SimVault1", shareBps: 7_000 }, { role: "BIG_DAM", address: "SimBig1", shareBps: 3_000 }] }) };
    expect(check(changed)).toMatchObject({ signatureValid: false, acceptableForNewAction: false });
    // Shares that do not add up are refused before any signature is looked at.
    const broken = { ...signed, terms: terms({ recipients: [{ role: "OWN_DAM", address: "SimVault1", shareBps: 8_000 }, { role: "BIG_DAM", address: "SimBig1", shareBps: 3_000 }] }) };
    expect(check(broken)).toMatchObject({ signatureValid: false, validAsRecord: false });
    expect(() => attest(broken.terms, current.secretKey, current.key.keyId)).toThrow(ShieldError);
  });

  it("are refused on the wrong network, whether the terms were edited or simply presented elsewhere", () => {
    expect(check({ ...signed, terms: terms({ network: "mainnet-beta" }) }).signatureValid).toBe(false);
    const elsewhere = check(signed, { expect: { network: "mainnet-beta", programId: "SimProgram1" } });
    expect(elsewhere).toMatchObject({ signatureValid: true, validAsRecord: true, acceptableForNewAction: false });
    expect(elsewhere.problems.join(" ")).toContain("not mainnet-beta");
    expect(check(signed, { expect: { network: "simulation", programId: "AnotherProgram" } }).acceptableForNewAction).toBe(false);
  });

  it("fail under the wrong key", () => {
    // Signed by someone else and claiming DAM's key id.
    const forged = { ...attest(terms(), stranger.secretKey, stranger.key.keyId), keyId: current.key.keyId };
    expect(check(forged)).toMatchObject({ signatureValid: false, acceptableForNewAction: false });
    // Signed by someone else under their own key id, which is not one of DAM's.
    const unknown = check(attest(terms(), stranger.secretKey, stranger.key.keyId));
    expect(unknown).toMatchObject({ signatureValid: false, key: null, validAsRecord: false });
    expect(unknown.problems.join(" ")).toContain("not one of DAM's");
    // A retired key signing something new: the signature is real, the key was not valid then.
    const late = check(attest(terms(), retired.secretKey, retired.key.keyId));
    expect(late).toMatchObject({ signatureValid: true, keyValidAtIssue: false, validAsRecord: false, acceptableForNewAction: false });
  });

  it("cannot be used a second time", () => {
    const book = new NonceBook();
    expect(check(signed, { isUsed: book.isUsed }).acceptableForNewAction).toBe(true);
    expect(book.use(signed.terms.nonce)).toBe(true);
    expect(book.use(signed.terms.nonce)).toBe(false);
    const again = check(signed, { isUsed: book.isUsed });
    expect(again).toMatchObject({ replayed: true, validAsRecord: true, acceptableForNewAction: false });
  });

  it("can be checked as a record long after they expired, and never approve anything new once expired", () => {
    const yearsLater = check(signed, { nowMs: T0 + 900 * DAY });
    expect(yearsLater).toMatchObject({ signatureValid: true, keyValidAtIssue: true, expired: true, validAsRecord: true, acceptableForNewAction: false });
    // The same holds for something a since-retired key signed while it was valid.
    const old = attest(terms({ issuedAt: iso(T0 - 100 * DAY), expiresAt: iso(T0 - 100 * DAY + 600_000), nonce: "old" }), retired.secretKey, retired.key.keyId);
    expect(check(old)).toMatchObject({ signatureValid: true, keyValidAtIssue: true, expired: true, validAsRecord: true, acceptableForNewAction: false });
    expect(check(signed, { nowMs: T0 + 600_000 }).acceptableForNewAction).toBe(false);
    expect(check(attest(terms({ issuedAt: iso(T0 + DAY), expiresAt: iso(T0 + 2 * DAY) }), current.secretKey, current.key.keyId)).acceptableForNewAction).toBe(false);
  });

  it("keep a configuration change apart from launch terms", () => {
    const change: ConfigChangeTerms = { version: 1, purpose: "CONFIG_CHANGE", network: "simulation", programId: "SimProgram1", mint: "SimMint1", field: "level2.table", from: "test-2", to: "test-3", ruleVersion: "dam-rules-test-1", nonce: "c-1", issuedAt: iso(T0), expiresAt: iso(T0 + 600_000) };
    const a = attest(change, current.secretKey, current.key.keyId);
    expect(check(a, { expect: { purpose: "CONFIG_CHANGE" } }).acceptableForNewAction).toBe(true);
    expect(check(a).acceptableForNewAction).toBe(false);
    // The signature of one purpose never verifies terms of the other.
    expect(check({ ...signed, signature: a.signature }).signatureValid).toBe(false);
    expect(check({ ...a, terms: { ...change, to: "test-9" } }).signatureValid).toBe(false);
  });

  it("refuse malformed terms", () => {
    expect(() => canonical(terms({ mint: "" }))).toThrow(ShieldError);
    expect(() => canonical(terms({ issuedAt: "yesterday" }))).toThrow(ShieldError);
    expect(() => canonical(terms({ expiresAt: iso(T0 - 1) }))).toThrow(ShieldError);
    expect(() => canonical({ ...terms(), version: 2 as never })).toThrow(ShieldError);
    expect(() => canonical(terms({ recipients: [] }))).toThrow(ShieldError);
  });
});

describe("signed terms against the registered setup", () => {
  const setup = { network: "simulation", mint: "SimMint1", creator: "SimCreator1", recipients: [{ address: "SimVault1", shareBps: 8_000 }, { address: "SimBig1", shareBps: 2_000 }] };

  it("match when the registered receivers are the signed ones", () => {
    expect(compareWithSetup(terms(), setup)).toEqual({ matches: true, differences: [] });
  });

  it("name each difference", () => {
    const other = compareWithSetup(terms(), { ...setup, recipients: [{ address: "SimVault1", shareBps: 7_000 }, { address: "Third", shareBps: 3_000 }] });
    expect(other.matches).toBe(false);
    expect(other.differences).toHaveLength(3);
    expect(compareWithSetup(terms(), { ...setup, network: "devnet" }).matches).toBe(false);
  });

  it("do not call unreadable data a match", () => {
    expect(compareWithSetup(terms(), null).matches).toBeNull();
    expect(compareWithSetup(terms(), { ...setup, recipients: null }).matches).toBeNull();
  });
});
