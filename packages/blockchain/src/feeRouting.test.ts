import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createAssociatedTokenAccountInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { PAIR_VAULT_STARTER_LAMPORTS, VAULT_STARTER_LAMPORTS, buildFeeRoutingInstructions, checkSignedFeeRouting, vaultStarter, type FeeRoutingError } from "./feeRouting";
import type { PumpState } from "./pump";
import { pumpSdk } from "./pumpSdk";

/**
 * The Pump programs cannot run in the local VM, so these tests cover what is decided here:
 * which instructions are built for which on-chain state, and what the relay accepts. That the
 * built transaction works on-chain was checked by read-only simulation against mainnet.
 */
const creator = Keypair.generate();
const mint = Keypair.generate().publicKey;
const vault = Keypair.generate().publicKey;
const input = { mint: mint.toBase58(), creator: creator.publicKey.toBase58(), vault: vault.toBase58() };
const onCurve: PumpState = { venue: "PUMP_BONDING_CURVE", bondingCurve: "curve", migrated: false, quoteIsSol: true, quoteMint: null, creator: creator.publicKey.toBase58(), pool: null, feeSharing: null, virtualTokenReserves: 1n, virtualQuoteReserves: 1n };
const sharing = (overrides: Partial<NonNullable<PumpState["feeSharing"]>>): PumpState => ({
  ...onCurve,
  creator: pumpSdk.feeSharingConfigPda(mint).toBase58(),
  feeSharing: { address: pumpSdk.feeSharingConfigPda(mint).toBase58(), version: 2, admin: creator.publicKey.toBase58(), adminRevoked: false, shareholders: [{ address: creator.publicKey.toBase58(), shareBps: 10_000 }], ...overrides },
});

const signed = (instructions: TransactionInstruction[], payer = creator) => {
  const transaction = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: "11111111111111111111111111111111", instructions }).compileToV0Message());
  transaction.sign([payer]);
  return transaction.serialize();
};
const check = (raw: Uint8Array) => checkSignedFeeRouting(raw, input.creator, input.mint, input.vault);
const updateTo = (shareholders: Array<{ address: PublicKey; shareBps: number }>, forMint = mint) =>
  pumpSdk.PUMP_SDK.updateFeeSharesV2({ authority: creator.publicKey, mint: forMint, currentShareholders: [creator.publicKey], newShareholders: shareholders, quoteMint: NATIVE_MINT, quoteTokenProgram: TOKEN_PROGRAM_ID, bondingCurveComplete: false });

describe("routing a coin's creator fees to its vault", () => {
  it("builds sweep, config creation and a 100% split for a coin whose creator still receives the fees", async () => {
    const instructions = await buildFeeRoutingInstructions(onCurve, input);
    expect(instructions.map((ix) => ix.programId.toBase58())).toEqual([ComputeBudgetProgram.programId.toBase58(), pumpSdk.PUMP_PROGRAM_ID.toBase58(), pumpSdk.PUMP_FEE_PROGRAM_ID.toBase58(), pumpSdk.PUMP_FEE_PROGRAM_ID.toBase58()]);
    // The split: one shareholder, the vault, 10,000 basis points.
    const data = Buffer.from(instructions[3]!.data);
    expect(data.readUInt32LE(8)).toBe(1);
    expect(new PublicKey(data.subarray(12, 44)).equals(vault)).toBe(true);
    expect(data.readUInt16LE(44)).toBe(10_000);
    expect(data).toHaveLength(46);
    // The whole thing fits one transaction and is accepted by the relay once the creator signs it.
    const raw = signed(instructions);
    expect(raw.length).toBeLessThanOrEqual(1232);
    expect(check(raw).signature.length).toBeGreaterThan(80);
  });

  it("only sets the split when a config exists that the creator can still edit", async () => {
    const instructions = await buildFeeRoutingInstructions(sharing({}), input);
    expect(instructions).toHaveLength(3);
    expect(check(signed(instructions)).signature).toBeTruthy();
  });

  it("refuses when there is nothing to do, nothing that can be done, or the wrong wallet asks", async () => {
    const reject = (pump: PumpState, who = input) => buildFeeRoutingInstructions(pump, who).then(() => null, (error: FeeRoutingError) => error.code);
    expect(await reject(sharing({ adminRevoked: true, shareholders: [{ address: vault.toBase58(), shareBps: 10_000 }] }))).toBe("ALREADY_ROUTED");
    expect(await reject(sharing({ adminRevoked: true }))).toBe("LOCKED_ELSEWHERE");
    expect(await reject(sharing({ admin: Keypair.generate().publicKey.toBase58() }))).toBe("NOT_THE_CREATOR");
    expect(await reject(onCurve, { ...input, creator: Keypair.generate().publicKey.toBase58() })).toBe("NOT_THE_CREATOR");
    expect(await reject({ ...onCurve, venue: "PUMP_SWAP", migrated: true, pool: "pool" })).toBe("NOT_SUPPORTED");
    expect(await reject({ ...onCurve, quoteIsSol: false })).toBe("NOT_SUPPORTED");
  });

  it("the relay accepts nothing but 100% to this campaign's vault", async () => {
    const good = await buildFeeRoutingInstructions(onCurve, input);
    const mallory = Keypair.generate().publicKey;
    // A different recipient, a split, another coin, an extra transfer, a second update, no update at all.
    const toMallory = await updateTo([{ address: mallory, shareBps: 10_000 }]);
    const splitUp = await updateTo([{ address: vault, shareBps: 9_000 }, { address: mallory, shareBps: 1_000 }]);
    const otherCoin = await updateTo([{ address: vault, shareBps: 10_000 }], Keypair.generate().publicKey);
    expect(() => check(signed([good[0]!, good[1]!, good[2]!, toMallory]))).toThrow(/other than the one/);
    expect(() => check(signed([good[2]!, splitUp]))).toThrow(/other than the one/);
    expect(() => check(signed([otherCoin]))).toThrow(/something other/);
    expect(() => check(signed([...good, SystemProgram.transfer({ fromPubkey: creator.publicKey, toPubkey: mallory, lamports: 1 })]))).toThrow(/only transfer a fee-routing transaction may carry/);
    expect(() => check(signed([...good, good[3]!]))).toThrow(/exactly once/);
    expect(() => check(signed([good[0]!, good[1]!, good[2]!]))).toThrow(/exactly once/);
  });

  it("with a central vault, builds and accepts exactly 70% to the campaign vault and 30% to the central one", async () => {
    const central = Keypair.generate().publicKey;
    const split = { ...input, central: { address: central.toBase58(), shareBps: 3_000 } };
    const instructions = await buildFeeRoutingInstructions(onCurve, split);
    const data = Buffer.from(instructions[3]!.data);
    expect(data.readUInt32LE(8)).toBe(2);
    expect([new PublicKey(data.subarray(12, 44)).toBase58(), data.readUInt16LE(44)]).toEqual([vault.toBase58(), 7_000]);
    expect([new PublicKey(data.subarray(46, 78)).toBase58(), data.readUInt16LE(78)]).toEqual([central.toBase58(), 3_000]);
    const raw = signed(instructions);
    expect(raw.length).toBeLessThanOrEqual(1232);
    const checkSplit = (bytes: Uint8Array) => checkSignedFeeRouting(bytes, input.creator, input.mint, input.vault, split.central);
    expect(checkSplit(raw).signature).toBeTruthy();

    // 100% to the vault, 60/40, the shares the other way round, or the 30% to someone else: all refused.
    const all = await buildFeeRoutingInstructions(onCurve, input);
    expect(() => checkSplit(signed(all))).toThrow(/other than the one/);
    const sixtyForty = await updateTo([{ address: vault, shareBps: 6_000 }, { address: central, shareBps: 4_000 }]);
    const swapped = await updateTo([{ address: central, shareBps: 7_000 }, { address: vault, shareBps: 3_000 }]);
    const elsewhere = await updateTo([{ address: vault, shareBps: 7_000 }, { address: Keypair.generate().publicKey, shareBps: 3_000 }]);
    for (const wrong of [sixtyForty, swapped, elsewhere]) expect(() => checkSplit(signed([all[2]!, wrong]))).toThrow(/other than the one/);
    // And a 70/30 transaction is not accepted where 100% is required.
    expect(() => check(raw)).toThrow(/other than the one/);
  });

  it("can carry the fixed starter amount to the vault, and nothing else that moves SOL", async () => {
    const withStarter = await buildFeeRoutingInstructions(onCurve, { ...input, starter: true });
    const transfer = withStarter[withStarter.length - 1]!;
    expect(transfer.programId.equals(SystemProgram.programId)).toBe(true);
    expect([transfer.keys[0]!.pubkey.toBase58(), transfer.keys[1]!.pubkey.toBase58()]).toEqual([input.creator, input.vault]);
    expect(Buffer.from(transfer.data).readBigUInt64LE(4)).toBe(VAULT_STARTER_LAMPORTS);
    expect(signed(withStarter).length).toBeLessThanOrEqual(1232);
    expect(check(signed(withStarter)).signature).toBeTruthy();
    // Without it the transaction is still accepted: the starter is optional.
    expect(check(signed(await buildFeeRoutingInstructions(onCurve, input))).signature).toBeTruthy();

    const base = withStarter.slice(0, -1);
    const pay = (to: PublicKey, lamports: bigint) => SystemProgram.transfer({ fromPubkey: creator.publicKey, toPubkey: to, lamports });
    const refused = /only transfer a fee-routing transaction may carry/;
    expect(() => check(signed([...base, pay(vault, VAULT_STARTER_LAMPORTS + 1n)]))).toThrow(refused); // another amount
    expect(() => check(signed([...base, pay(Keypair.generate().publicKey, VAULT_STARTER_LAMPORTS)]))).toThrow(refused); // another destination
    expect(() => check(signed([...base, pay(vault, VAULT_STARTER_LAMPORTS), pay(vault, VAULT_STARTER_LAMPORTS)]))).toThrow(refused); // twice
    expect(() => check(signed([...base, SystemProgram.assign({ accountPubkey: creator.publicKey, programId: vault })]))).toThrow(refused); // not a transfer at all
  });

  it("refuses a nonsensical central share", async () => {
    const bad = (central: { address: string; shareBps: number }) => buildFeeRoutingInstructions(onCurve, { ...input, central }).then(() => null, (error: Error) => error.message);
    expect(await bad({ address: Keypair.generate().publicKey.toBase58(), shareBps: 0 })).toMatch(/between 1 and 9,999/);
    expect(await bad({ address: Keypair.generate().publicKey.toBase58(), shareBps: 10_000 })).toMatch(/between 1 and 9,999/);
    expect(await bad({ address: vault.toBase58(), shareBps: 3_000 })).toMatch(/same account/);
  });

  it("the relay accepts only the signed-in wallet's own, signed transaction", async () => {
    const good = await buildFeeRoutingInstructions(onCurve, input);
    const stranger = Keypair.generate();
    expect(() => check(signed(good, stranger))).toThrow(/signed by exactly the signed-in wallet/);
    const unsigned = new VersionedTransaction(new TransactionMessage({ payerKey: creator.publicKey, recentBlockhash: "11111111111111111111111111111111", instructions: good }).compileToV0Message()).serialize();
    expect(() => check(unsigned)).toThrow(/not signed/);
    expect(() => check(new Uint8Array([1, 2, 3]))).toThrow(/not a valid transaction/);
  });
});

describe("routing the fees of a coin paired with something other than SOL", () => {
  const pair = Keypair.generate().publicKey;
  const central = Keypair.generate().publicKey;
  const quote = { mint: pair.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58() };
  const paired: PumpState = { ...onCurve, quoteIsSol: false, quoteMint: pair.toBase58() };
  const split = { ...input, central: { address: central.toBase58(), shareBps: 3_000 }, quote };
  const feeAccountOwner = pumpSdk.creatorVaultPda(pumpSdk.feeSharingConfigPda(mint));
  const ata = (owner: PublicKey, program = TOKEN_PROGRAM_ID) => getAssociatedTokenAddressSync(pair, owner, true, program);
  const checkPaired = (raw: Uint8Array, q: typeof quote | null = quote) => checkSignedFeeRouting(raw, input.creator, input.mint, input.vault, split.central, q);

  it("opens the config's own fee account and the creator's account in the pair token before setting the split", async () => {
    // The order that ran to completion in simulation on mainnet for a newly created paired coin (2026-12-22).
    const instructions = await buildFeeRoutingInstructions(paired, { ...split, starter: true });
    expect(instructions.map((ix) => ix.programId.toBase58())).toEqual([
      ComputeBudgetProgram.programId.toBase58(),
      pumpSdk.PUMP_PROGRAM_ID.toBase58(), // sweep
      pumpSdk.PUMP_FEE_PROGRAM_ID.toBase58(), // create the sharing config
      ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), // the config's fee account, in the pair token
      ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), // the creator's account, in the pair token
      pumpSdk.PUMP_FEE_PROGRAM_ID.toBase58(), // set the split
      SystemProgram.programId.toBase58(), // starter SOL to the vault
    ]);
    expect(instructions[3]!.keys.map((k) => k.pubkey.toBase58()).slice(0, 4)).toEqual([input.creator, ata(feeAccountOwner).toBase58(), feeAccountOwner.toBase58(), pair.toBase58()]);
    expect(instructions[4]!.keys.map((k) => k.pubkey.toBase58()).slice(0, 4)).toEqual([input.creator, ata(creator.publicKey).toBase58(), input.creator, pair.toBase58()]);
    // The sweep and the split name the pair token, not wrapped SOL.
    for (const index of [1, 5]) {
      expect(instructions[index]!.keys.some((k) => k.pubkey.equals(pair))).toBe(true);
      expect(instructions[index]!.keys.some((k) => k.pubkey.equals(NATIVE_MINT))).toBe(false);
    }
    // 70% to the vault, 30% to the central vault, exactly as for a SOL coin.
    const data = Buffer.from(instructions[5]!.data);
    expect([data.readUInt32LE(8), new PublicKey(data.subarray(12, 44)).toBase58(), data.readUInt16LE(44), new PublicKey(data.subarray(46, 78)).toBase58(), data.readUInt16LE(78)]).toEqual([2, input.vault, 7_000, central.toBase58(), 3_000]);

    const raw = signed(instructions);
    expect(raw.length).toBeLessThanOrEqual(1232);
    expect(checkPaired(raw).signature).toBeTruthy();
  });

  it("carries a 0.03 SOL starter, which the relay accepts for a paired coin and for nothing else", async () => {
    const pay = (lamports: bigint) => SystemProgram.transfer({ fromPubkey: creator.publicKey, toPubkey: vault, lamports });
    const withStarter = await buildFeeRoutingInstructions(paired, { ...split, starter: true });
    const transfer = withStarter.at(-1)!;
    expect(transfer.programId.equals(SystemProgram.programId)).toBe(true);
    expect(Buffer.from(transfer.data).readBigUInt64LE(4)).toBe(PAIR_VAULT_STARTER_LAMPORTS);
    expect(PAIR_VAULT_STARTER_LAMPORTS).toBe(30_000_000n);
    expect(vaultStarter(true)).toEqual({ lamports: 30_000_000n, below: 15_000_000n });
    expect(vaultStarter(false)).toEqual({ lamports: VAULT_STARTER_LAMPORTS, below: 5_000_000n });

    const base = withStarter.slice(0, -1);
    const refused = /only transfer a fee-routing transaction may carry/;
    expect(checkPaired(signed([...base, pay(PAIR_VAULT_STARTER_LAMPORTS)])).signature).toBeTruthy();
    // A paired lock with the SOL coins' amount, or any other amount, is not this transaction.
    expect(() => checkPaired(signed([...base, pay(VAULT_STARTER_LAMPORTS)]))).toThrow(refused);
    expect(() => checkPaired(signed([...base, pay(PAIR_VAULT_STARTER_LAMPORTS + 1n)]))).toThrow(refused);
    // And a SOL coin's lock still carries 0.01 SOL and is refused with 0.03.
    const sol = await buildFeeRoutingInstructions(onCurve, { ...input, starter: true });
    expect(Buffer.from(sol.at(-1)!.data).readBigUInt64LE(4)).toBe(VAULT_STARTER_LAMPORTS);
    expect(() => check(signed([...sol.slice(0, -1), pay(PAIR_VAULT_STARTER_LAMPORTS)]))).toThrow(refused);
  });

  it("derives every account with the pair token's own program", async () => {
    const instructions = await buildFeeRoutingInstructions(paired, { ...split, quote: { mint: pair.toBase58(), tokenProgram: TOKEN_2022_PROGRAM_ID.toBase58() } });
    expect(instructions[3]!.keys[1]!.pubkey.equals(ata(feeAccountOwner, TOKEN_2022_PROGRAM_ID))).toBe(true);
    expect(instructions[3]!.keys[5]!.pubkey.equals(TOKEN_2022_PROGRAM_ID)).toBe(true);
  });

  it("with a config the creator can still edit, opens the accounts of whoever is paid out now", async () => {
    const other = Keypair.generate().publicKey;
    const instructions = await buildFeeRoutingInstructions({ ...sharing({ shareholders: [{ address: other.toBase58(), shareBps: 10_000 }] }), quoteIsSol: false, quoteMint: pair.toBase58() }, split);
    const opened = instructions.filter((ix) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).map((ix) => ix.keys[2]!.pubkey.toBase58());
    expect(opened).toEqual([feeAccountOwner.toBase58(), other.toBase58()]);
    expect(checkPaired(signed(instructions)).signature).toBeTruthy();
  });

  it("is refused without the pair, with another token than the coin's pair, and after the curve", async () => {
    const reject = (pump: PumpState, who: Parameters<typeof buildFeeRoutingInstructions>[1]) => buildFeeRoutingInstructions(pump, who).then(() => null, (error: FeeRoutingError) => [error.code, error.message]);
    expect(await reject(paired, { ...split, quote: null })).toEqual(["NOT_SUPPORTED", expect.stringContaining("not switched on here")]);
    expect(await reject(paired, { ...split, quote: { mint: Keypair.generate().publicKey.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58() } })).toEqual(["NOT_SUPPORTED", expect.stringContaining("not switched on here")]);
    expect((await reject({ ...paired, venue: "PUMP_SWAP", migrated: true, pool: "pool" }, split))?.[0]).toBe("NOT_SUPPORTED");
    // A SOL coin is built exactly as before, whatever is passed as a pair.
    const sol = await buildFeeRoutingInstructions(onCurve, { ...input, quote });
    expect(sol.some((ix) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID))).toBe(false);
  });

  it("the relay lets a paired lock open pair-token accounts and nothing else, and a SOL lock none at all", async () => {
    const good = await buildFeeRoutingInstructions(paired, split);
    const refused = /only token accounts a fee-routing transaction may open/;
    const withExtra = (extra: TransactionInstruction) => signed([...good.slice(0, 3), extra, ...good.slice(3)]);
    const stranger = Keypair.generate().publicKey;
    const otherToken = Keypair.generate().publicKey;

    // Opening one more pair-token account for someone is harmless and accepted: it moves nothing.
    expect(checkPaired(withExtra(createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, ata(stranger), stranger, pair))).signature).toBeTruthy();
    // Another token, a wrong address, another token program, the non-idempotent form: refused.
    expect(() => checkPaired(withExtra(createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, getAssociatedTokenAddressSync(otherToken, stranger, true), stranger, otherToken)))).toThrow(refused);
    expect(() => checkPaired(withExtra(createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, ata(creator.publicKey), stranger, pair)))).toThrow(refused);
    expect(() => checkPaired(withExtra(createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, ata(stranger, TOKEN_2022_PROGRAM_ID), stranger, pair, TOKEN_2022_PROGRAM_ID)))).toThrow(refused);
    expect(() => checkPaired(withExtra(createAssociatedTokenAccountInstruction(creator.publicKey, ata(stranger), stranger, pair)))).toThrow(refused);
    // A token transfer is not an account opening: nothing but the listed instructions gets through.
    expect(() => checkPaired(withExtra(createTransferInstruction(ata(creator.publicKey), ata(stranger), creator.publicKey, 1n)))).toThrow(/something other than routing/);
    // The same transaction checked as a SOL coin's (no pair known to the relay): no token account may be opened at all.
    expect(() => checkPaired(signed(good), null)).toThrow(/opens no token accounts/);
  });
});
