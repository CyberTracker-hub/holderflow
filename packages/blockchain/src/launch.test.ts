import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { checkSignedLaunch, prepareLaunch } from "./launch";
import { pumpSdk } from "./pumpSdk";
import type { ChainReader } from "./reader";

const BLOCKHASH = "11111111111111111111111111111111";

const LIGHTHOUSE = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");

async function signedLaunch(options: { extra?: boolean; unsigned?: boolean; otherPayer?: boolean; walletGuards?: boolean } = {}) {
  const creator = Keypair.generate();
  const mint = Keypair.generate();
  const payer = options.otherPayer ? Keypair.generate() : creator;
  const create = await pumpSdk.PUMP_SDK.createV2Instruction({ mint: mint.publicKey, name: "Igloo Test", symbol: "IGLOO", uri: "https://example.com/metadata.json", creator: creator.publicKey, user: payer.publicKey, mayhemMode: false });
  const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), create];
  // What Phantom does before signing: a priority fee and Lighthouse assertions around the dapp's instructions.
  if (options.walletGuards) {
    instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000 }));
    instructions.push(new TransactionInstruction({ programId: LIGHTHOUSE, keys: [{ pubkey: payer.publicKey, isSigner: false, isWritable: false }], data: Buffer.from([5, 0, 1, 2, 3]) }));
    instructions.push(new TransactionInstruction({ programId: LIGHTHOUSE, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: false }], data: Buffer.from([2, 9]) }));
  }
  if (options.extra) instructions.push(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1_000_000 }));
  const transaction = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: BLOCKHASH, instructions }).compileToV0Message());
  if (!options.unsigned) transaction.sign([payer, mint]);
  return { raw: transaction.serialize(), creator: creator.publicKey.toBase58(), mint: mint.publicKey.toBase58() };
}

describe("relaying a signed launch", () => {
  it("accepts a fully signed coin creation for the signed-in wallet and its mint", async () => {
    const { raw, creator, mint } = await signedLaunch();
    const checked = checkSignedLaunch(raw, creator, mint);
    expect(checked.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/);
  });

  it("accepts the same creation after a wallet added a priority fee and Lighthouse assertions", async () => {
    const { raw, creator, mint } = await signedLaunch({ walletGuards: true });
    expect(checkSignedLaunch(raw, creator, mint).signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/);
  });

  it("still refuses a transfer hidden among wallet-added instructions", async () => {
    const { raw, creator, mint } = await signedLaunch({ walletGuards: true, extra: true });
    expect(() => checkSignedLaunch(raw, creator, mint)).toThrow(/something other than the coin creation/);
  });

  it("refuses a transaction that carries anything besides the creation", async () => {
    const { raw, creator, mint } = await signedLaunch({ extra: true });
    expect(() => checkSignedLaunch(raw, creator, mint)).toThrow(/something other than the coin creation/);
  });

  it("refuses a transaction for another wallet or another mint", async () => {
    const { raw, creator, mint } = await signedLaunch();
    expect(() => checkSignedLaunch(raw, Keypair.generate().publicKey.toBase58(), mint)).toThrow(/signed-in wallet/);
    expect(() => checkSignedLaunch(raw, creator, Keypair.generate().publicKey.toBase58())).toThrow(/signed-in wallet/);
  });

  it("refuses an unsigned transaction and plain garbage", async () => {
    const { raw, creator, mint } = await signedLaunch({ unsigned: true });
    expect(() => checkSignedLaunch(raw, creator, mint)).toThrow(/not fully signed/);
    expect(() => checkSignedLaunch(new Uint8Array([1, 2, 3]), creator, mint)).toThrow(/not a valid transaction/);
  });

  it("refuses a plain transfer dressed up as a launch", () => {
    const creator = Keypair.generate();
    const mint = Keypair.generate();
    const transaction = new VersionedTransaction(
      new TransactionMessage({ payerKey: creator.publicKey, recentBlockhash: BLOCKHASH, instructions: [SystemProgram.transfer({ fromPubkey: creator.publicKey, toPubkey: mint.publicKey, lamports: 5 }), SystemProgram.transfer({ fromPubkey: mint.publicKey, toPubkey: creator.publicKey, lamports: 1 })] }).compileToV0Message(),
    );
    transaction.sign([creator, mint]);
    expect(() => checkSignedLaunch(transaction.serialize(), creator.publicKey.toBase58(), mint.publicKey.toBase58())).toThrow(/something other than the coin creation/);
  });
});

describe("preparing a launch", () => {
  const reader = {
    getAccount: async () => null,
    getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 100 }),
    getBalance: async () => 0n,
    simulate: async () => ({ err: "AccountNotFound", logs: [], unitsConsumed: null, accounts: [] }),
  } as unknown as ChainReader;

  it("reports the wallet balance so an empty wallet is caught before the wallet is asked to sign", async () => {
    const prepared = await prepareLaunch(reader, { name: "Igloo Test", symbol: "IGLOO", uri: "https://example.com/metadata.json", creator: Keypair.generate().publicKey.toBase58(), mint: Keypair.generate().publicKey.toBase58() });
    expect(prepared.balanceLamports).toBe("0");
    expect(prepared.simulationError).toContain("AccountNotFound");
  });

  it("refuses the one combination of text lengths that Pump cannot create (355-byte mint)", async () => {
    // 8 + 3 + 26 = 37 bytes of text puts the mint at exactly 355 bytes.
    const input = { name: "Sim Test", symbol: "SIM", uri: "https://example.com/m.json", creator: Keypair.generate().publicKey.toBase58(), mint: new PublicKey(Keypair.generate().publicKey).toBase58() };
    await expect(prepareLaunch(reader, input)).rejects.toThrow(/edge case/);
    await expect(prepareLaunch(reader, { ...input, name: "Sim Tests" })).resolves.toBeDefined();
  });
});
