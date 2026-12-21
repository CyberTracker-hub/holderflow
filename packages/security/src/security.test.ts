import { createBurnCheckedInstruction,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import {
  MemoryNonceStore,
  buildChallengeMessage,
  createSessionToken,
  generateNonce,
  isOnCurveAddress,
  validateBurnInstructions,
  validateDistributionInstructions,
  validateFeeCollectionInstructions,
  validateRefundInstructions,
  validateSwapInstructions,
  verifyChallenge,
  verifySessionToken,
  verifyWebhookAuthorization,
  type BurnPolicy,
  type DistributionPolicy,
  type FeeCollectionPolicy,
  type RefundPolicy,
  type SwapPolicy,
} from "./index";

const now = new Date("2026-11-28T12:00:00Z");

async function issue(store: MemoryNonceStore, wallet: Keypair, overrides: Partial<{ action: string; resource: string; expiresAt: Date }> = {}) {
  const nonce = generateNonce();
  const expiresAt = overrides.expiresAt ?? new Date(now.getTime() + 300_000);
  const message = buildChallengeMessage({
    domain: "holderflow.test",
    uri: "https://holderflow.test",
    network: "devnet",
    address: wallet.publicKey.toBase58(),
    action: overrides.action ?? "SIGN_IN",
    resource: overrides.resource,
    statement: "Sign in to HOLDERFLOW. This does not cost anything or move funds.",
    nonce,
    issuedAt: now,
    expiresAt,
  });
  await store.put(nonce, { address: wallet.publicKey.toBase58(), action: overrides.action ?? "SIGN_IN", resource: overrides.resource ?? null, message, expiresAtMs: expiresAt.getTime() }, 300);
  const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(message), wallet.secretKey));
  return { message, signature };
}

describe("wallet authentication", () => {
  it("does not open with a Sign-In With Solana header, so wallets show it as a plain message", async () => {
    const { message } = await issue(new MemoryNonceStore(), Keypair.generate(), { action: "REGISTER_CAMPAIGN", resource: "So11111111111111111111111111111111111111112" });
    expect(message).not.toMatch(/wants you to sign in with your .* account:/);
    expect(message).toContain("holderflow.test asks you to approve this request with your Solana wallet:");
    expect(message).toContain("Action: REGISTER_CAMPAIGN");
  });

  it("accepts a correctly signed challenge exactly once (replay protection)", async () => {
    const store = new MemoryNonceStore();
    const wallet = Keypair.generate();
    const { message, signature } = await issue(store, wallet);
    const input = { address: wallet.publicKey.toBase58(), message, signature, expectedAction: "SIGN_IN", now };
    expect((await verifyChallenge(store, input)).ok).toBe(true);
    expect(await verifyChallenge(store, input)).toEqual({ ok: false, reason: "UNKNOWN_OR_USED_NONCE" });
  });

  it("rejects a signature from a different key", async () => {
    const store = new MemoryNonceStore();
    const wallet = Keypair.generate();
    const attacker = Keypair.generate();
    const { message } = await issue(store, wallet);
    const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(message), attacker.secretKey));
    expect(await verifyChallenge(store, { address: wallet.publicKey.toBase58(), message, signature, expectedAction: "SIGN_IN", now })).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });

  it("rejects an arbitrary signed message that this server did not issue", async () => {
    const store = new MemoryNonceStore();
    const wallet = Keypair.generate();
    const { message } = await issue(store, wallet);
    const forged = message.replace("Action: SIGN_IN", "Action: REGISTER_CAMPAIGN");
    const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(forged), wallet.secretKey));
    expect(await verifyChallenge(store, { address: wallet.publicKey.toBase58(), message: forged, signature, expectedAction: "REGISTER_CAMPAIGN", now })).toEqual({ ok: false, reason: "MESSAGE_MISMATCH" });
  });

  it("rejects expired challenges, wrong actions and wrong resources", async () => {
    const store = new MemoryNonceStore();
    const wallet = Keypair.generate();
    const address = wallet.publicKey.toBase58();
    const expired = await issue(store, wallet, { expiresAt: new Date(now.getTime() - 1) });
    expect((await verifyChallenge(store, { address, ...expired, expectedAction: "SIGN_IN", now }))).toEqual({ ok: false, reason: "EXPIRED" });
    const signIn = await issue(store, wallet);
    expect((await verifyChallenge(store, { address, ...signIn, expectedAction: "REGISTER_CAMPAIGN", now }))).toEqual({ ok: false, reason: "ACTION_MISMATCH" });
    const scoped = await issue(store, wallet, { action: "REGISTER_CAMPAIGN", resource: "MintA" });
    expect((await verifyChallenge(store, { address, ...scoped, expectedAction: "REGISTER_CAMPAIGN", expectedResource: "MintB", now }))).toEqual({ ok: false, reason: "RESOURCE_MISMATCH" });
  });

  it("issues sessions that expire, cannot be forged and are audience-bound", () => {
    const secret = "s".repeat(40);
    const address = Keypair.generate().publicKey.toBase58();
    const token = createSessionToken({ address, audience: "app", ttlSeconds: 3600, now }, secret);
    expect(verifySessionToken(token, secret, "app", now)?.sub).toBe(address);
    expect(verifySessionToken(token, secret, "admin", now)).toBeNull();
    expect(verifySessionToken(token, "other-secret".repeat(4), "app", now)).toBeNull();
    expect(verifySessionToken(token, secret, "app", new Date(now.getTime() + 3_601_000))).toBeNull();
    const [body, mac] = token.split(".");
    const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), sub: Keypair.generate().publicKey.toBase58() })).toString("base64url");
    expect(verifySessionToken(`${tampered}.${mac}`, secret, "app", now)).toBeNull();
  });

  it("checks webhook authorization in constant time and fails closed", () => {
    expect(verifyWebhookAuthorization("Bearer 0123456789abcdef", "Bearer 0123456789abcdef")).toBe(true);
    expect(verifyWebhookAuthorization("Bearer nope", "Bearer 0123456789abcdef")).toBe(false);
    expect(verifyWebhookAuthorization(undefined, "Bearer 0123456789abcdef")).toBe(false);
    expect(verifyWebhookAuthorization("x", undefined)).toBe(false);
  });

  it("distinguishes wallet addresses from program-derived addresses", () => {
    expect(isOnCurveAddress(Keypair.generate().publicKey.toBase58())).toBe(true);
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("x")], SystemProgram.programId);
    expect(isOnCurveAddress(pda.toBase58())).toBe(false);
  });
});

describe("signing restrictions: distribution transactions", () => {
  const vault = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const alice = Keypair.generate().publicKey;
  const mallory = Keypair.generate().publicKey;
  const vaultAta = getAssociatedTokenAddressSync(mint, vault);
  const ata = (owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner);
  const policy: DistributionPolicy = {
    vault,
    mint,
    tokenProgram: TOKEN_PROGRAM_ID,
    decimals: 6,
    amountPerRecipient: 1_000n,
    allowedRecipients: new Set([alice.toBase58()]),
    maxPriorityFeeMicroLamports: 100_000n,
    maxComputeUnits: 400_000,
  };
  const good = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
    createAssociatedTokenAccountIdempotentInstruction(vault, ata(alice), alice, mint),
    createTransferCheckedInstruction(vaultAta, mint, ata(alice), vault, 1_000n, 6),
  ];
  const rules = (ixs: TransactionInstruction[]) => validateDistributionInstructions(ixs, policy).map((v) => v.rule);

  it("accepts the planned transfers", () => {
    expect(rules(good)).toEqual([]);
  });

  it("rejects a recipient that was not selected", () => {
    expect(rules([createTransferCheckedInstruction(vaultAta, mint, ata(mallory), vault, 1_000n, 6)])).toContain("TRANSFER_DESTINATION");
    expect(rules([createAssociatedTokenAccountIdempotentInstruction(vault, ata(mallory), mallory, mint)])).toContain("ATA_OWNER");
  });

  it("rejects a different amount, a duplicate payment and an excessive priority fee", () => {
    expect(rules([createTransferCheckedInstruction(vaultAta, mint, ata(alice), vault, 999_999n, 6)])).toContain("TRANSFER_AMOUNT");
    expect(rules([good[3]!, good[3]!])).toContain("DUPLICATE_RECIPIENT");
    expect(rules([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000_000 })])).toContain("PRIORITY_FEE_CAP");
  });

  describe("when recipients are paid different amounts (holders)", () => {
    const bob = Keypair.generate().publicKey;
    const planned: DistributionPolicy = { ...policy, amountPerRecipient: 0n, allowedRecipients: new Set([alice.toBase58(), bob.toBase58()]), amounts: new Map([[alice.toBase58(), 700n], [bob.toBase58(), 300n]]) };
    const pay = (owner: PublicKey, amount: bigint) => createTransferCheckedInstruction(vaultAta, mint, ata(owner), vault, amount, 6);
    const check = (ixs: TransactionInstruction[], p: DistributionPolicy = planned) => validateDistributionInstructions(ixs, p).map((v) => v.rule);

    it("accepts each recipient's own planned amount", () => {
      expect(check([pay(alice, 700n), pay(bob, 300n)])).toEqual([]);
    });

    it("rejects amounts swapped between recipients, or any amount off the plan by one unit", () => {
      expect(check([pay(alice, 300n), pay(bob, 700n)])).toEqual(["TRANSFER_AMOUNT", "TRANSFER_AMOUNT"]);
      expect(check([pay(alice, 701n)])).toContain("TRANSFER_AMOUNT");
      expect(check([pay(mallory, 700n)])).toContain("TRANSFER_DESTINATION");
    });

    it("rejects a plan with a missing or zero amount for an allowed recipient", () => {
      expect(check([pay(alice, 700n)], { ...planned, amounts: new Map([[alice.toBase58(), 700n]]) })).toContain("PLANNED_AMOUNT");
      expect(check([pay(alice, 700n)], { ...planned, amounts: new Map([[alice.toBase58(), 700n], [bob.toBase58(), 0n]]) })).toContain("PLANNED_AMOUNT");
    });
  });

  it("rejects SOL transfers, approvals and unknown programs", () => {
    expect(rules([SystemProgram.transfer({ fromPubkey: vault, toPubkey: mallory, lamports: 1 })])).toContain("PROGRAM_NOT_ALLOWED");
    expect(rules([createApproveInstruction(vaultAta, mallory, vault, 1_000n)])).toContain("TOKEN_INSTRUCTION");
    expect(rules([new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(0) })])).toContain("PROGRAM_NOT_ALLOWED");
  });
});

describe("signing restrictions: swap transactions", () => {
  const vault = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const venue = Keypair.generate().publicKey;
  const mallory = Keypair.generate().publicKey;
  const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, vault);
  const policy: SwapPolicy = {
    vault,
    mint,
    tokenProgram: TOKEN_PROGRAM_ID,
    venuePrograms: new Set([venue.toBase58()]),
    maxWrapLamports: 1_000_000n,
    maxPriorityFeeMicroLamports: 100_000n,
    maxComputeUnits: 1_400_000,
  };
  const swapIx = new TransactionInstruction({ programId: venue, keys: [{ pubkey: vault, isSigner: true, isWritable: true }], data: Buffer.from([1]) });
  const good = [
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
    createAssociatedTokenAccountIdempotentInstruction(vault, wsol, vault, NATIVE_MINT),
    SystemProgram.transfer({ fromPubkey: vault, toPubkey: wsol, lamports: 1_000_000 }),
    createSyncNativeInstruction(wsol),
    createAssociatedTokenAccountIdempotentInstruction(vault, getAssociatedTokenAddressSync(mint, vault), vault, mint),
    swapIx,
    createCloseAccountInstruction(wsol, vault, vault),
  ];
  const rules = (ixs: TransactionInstruction[]) => validateSwapInstructions(ixs, policy).map((v) => v.rule);

  it("accepts wrap → venue swap → unwrap", () => {
    expect(rules(good)).toEqual([]);
  });

  it("rejects lamports sent anywhere but the vault's own wSOL account", () => {
    expect(rules([SystemProgram.transfer({ fromPubkey: vault, toPubkey: mallory, lamports: 1 }), swapIx])).toContain("SYSTEM_TRANSFER_DESTINATION");
  });

  it("rejects wrapping more than the round budget", () => {
    expect(rules([SystemProgram.transfer({ fromPubkey: vault, toPubkey: wsol, lamports: 1_000_001 }), swapIx])).toContain("WRAP_LIMIT");
  });

  it("rejects unapproved programs, foreign token accounts, extra signers and top-level token transfers", () => {
    const other = new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(0) });
    expect(rules([other, swapIx])).toContain("PROGRAM_NOT_ALLOWED");
    expect(rules([createAssociatedTokenAccountIdempotentInstruction(vault, getAssociatedTokenAddressSync(mint, mallory), mallory, mint), swapIx])).toContain("ATA_OWNER");
    expect(rules([createCloseAccountInstruction(wsol, mallory, vault), swapIx])).toContain("TOKEN_INSTRUCTION");
    expect(rules([createTransferCheckedInstruction(wsol, NATIVE_MINT, getAssociatedTokenAddressSync(NATIVE_MINT, mallory), vault, 1n, 9), swapIx])).toContain("TOKEN_INSTRUCTION");
    const cosigned = new TransactionInstruction({ programId: venue, keys: [{ pubkey: mallory, isSigner: true, isWritable: false }], data: Buffer.from([1]) });
    expect(rules([cosigned])).toContain("UNEXPECTED_SIGNER");
  });

  it("rejects a transaction that contains no swap at all", () => {
    expect(rules(good.filter((ix) => ix !== swapIx))).toContain("NO_VENUE_INSTRUCTION");
  });
});

describe("signing restrictions: refunds to the creator", () => {
  const vault = Keypair.generate().publicKey;
  const creator = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const mallory = Keypair.generate().publicKey;
  const vaultAta = getAssociatedTokenAddressSync(mint, vault, true);
  const creatorAta = getAssociatedTokenAddressSync(mint, creator, true);
  const policy: RefundPolicy = { vault, creator, mint, tokenProgram: TOKEN_PROGRAM_ID, decimals: 6, maxPriorityFeeMicroLamports: 100_000n, maxComputeUnits: 1_400_000 };
  const rules = (ixs: TransactionInstruction[]) => validateRefundInstructions(ixs, policy).map((v) => v.rule);
  const tokenRefund = [
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
    createAssociatedTokenAccountIdempotentInstruction(vault, creatorAta, creator, mint),
    createTransferCheckedInstruction(vaultAta, mint, creatorAta, vault, 5_000n, 6),
    createCloseAccountInstruction(vaultAta, vault, vault),
  ];

  it("accepts tokens and SOL going to the bound creator", () => {
    expect(rules(tokenRefund)).toEqual([]);
    expect(rules([SystemProgram.transfer({ fromPubkey: vault, toPubkey: creator, lamports: 123 })])).toEqual([]);
  });

  it("rejects SOL or tokens going to anyone else", () => {
    expect(rules([SystemProgram.transfer({ fromPubkey: vault, toPubkey: mallory, lamports: 123 })])).toContain("REFUND_DESTINATION");
    const malloryAta = getAssociatedTokenAddressSync(mint, mallory);
    expect(rules([createTransferCheckedInstruction(vaultAta, mint, malloryAta, vault, 5_000n, 6)])).toContain("REFUND_DESTINATION");
    expect(rules([createAssociatedTokenAccountIdempotentInstruction(vault, malloryAta, mallory, mint)])).toContain("ATA_OWNER");
    // Closing the vault's token account would send its rent to the close destination.
    expect(rules([createCloseAccountInstruction(vaultAta, mallory, vault)])).toContain("CLOSE_ACCOUNT");
  });

  it("rejects anything that is not part of a refund", () => {
    expect(rules([...tokenRefund, createApproveInstruction(vaultAta, mallory, vault, 1n)])).toContain("TOKEN_INSTRUCTION");
    expect(rules([...tokenRefund, new TransactionInstruction({ programId: mallory, keys: [], data: Buffer.alloc(0) })])).toContain("PROGRAM_NOT_ALLOWED");
    expect(rules([SystemProgram.transfer({ fromPubkey: vault, toPubkey: creator, lamports: 1 }), SystemProgram.transfer({ fromPubkey: vault, toPubkey: creator, lamports: 1 })])).toContain("DUPLICATE_INSTRUCTION");
    expect(rules([SystemProgram.assign({ accountPubkey: vault, programId: mallory })])).toContain("SYSTEM_INSTRUCTION");
    expect(rules([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 })])).toContain("EMPTY_REFUND");
    expect(rules([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 9_000_000 }), ...tokenRefund])).toContain("PRIORITY_FEE_CAP");
  });
});

describe("signing restrictions: collecting Pump.fun creator fees", () => {
  const vault = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const sharingConfig = Keypair.generate().publicKey;
  const pool = Keypair.generate().publicKey;
  const pumpProgram = Keypair.generate().publicKey;
  const pumpAmmProgram = Keypair.generate().publicKey;
  const mallory = Keypair.generate().publicKey;
  const policy: FeeCollectionPolicy = { vault, mint, sharingConfig, pool, pumpProgram, pumpAmmProgram, maxPriorityFeeMicroLamports: 100_000n, maxComputeUnits: 400_000 };
  const SWEEP = [32, 246, 191, 52, 8, 201, 73, 186];
  const DISTRIBUTE = [165, 114, 103, 0, 121, 206, 247, 81];
  const CONSOLIDATE = [139, 52, 134, 85, 228, 229, 108, 241];
  const BUY = [102, 6, 61, 18, 1, 218, 235, 234];
  const ix = (programId: PublicKey, discriminator: number[], accounts: PublicKey[], signer: PublicKey | null = null) =>
    new TransactionInstruction({ programId, data: Buffer.from([...discriminator, 0, 0, 0, 0]), keys: accounts.map((pubkey) => ({ pubkey, isSigner: signer !== null && pubkey.equals(signer), isWritable: true })) });
  const rules = (ixs: TransactionInstruction[]) => validateFeeCollectionInstructions(ixs, policy).map((v) => v.rule);

  it("accepts Pump's sweep, consolidation and distribution for this coin, paid by the vault", () => {
    expect(
      rules([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ix(pumpProgram, SWEEP, [vault, mint], vault),
        ix(pumpAmmProgram, CONSOLIDATE, [sharingConfig]),
        ix(pumpProgram, DISTRIBUTE, [mint, sharingConfig, vault]),
      ]),
    ).toEqual([]);
  });

  it("accepts the collection of a coin that has left the bonding curve, where the pool sweep names only the pool", () => {
    // The shape Pump's SDK built for a graduated coin on mainnet (2026-12-21): a pool-side sweep
    // paid by the vault that lists the pool but neither the mint nor the sharing config.
    const creatorVaultAuthority = Keypair.generate().publicKey;
    expect(
      rules([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }),
        ix(pumpAmmProgram, SWEEP, [vault, pool, creatorVaultAuthority], vault),
        ix(pumpAmmProgram, CONSOLIDATE, [sharingConfig, creatorVaultAuthority]),
        ix(pumpProgram, DISTRIBUTE, [mint, sharingConfig, vault]),
      ]),
    ).toEqual([]);
    // Another coin's pool is still another coin.
    expect(rules([ix(pumpAmmProgram, SWEEP, [vault, Keypair.generate().publicKey, creatorVaultAuthority], vault)])).toContain("OTHER_COIN");
    // The pool does not vouch for an instruction of the curve program.
    expect(rules([ix(pumpProgram, DISTRIBUTE, [pool, vault])])).toContain("OTHER_COIN");
  });

  it("rejects any other Pump instruction, such as a purchase with the vault's SOL", () => {
    expect(rules([ix(pumpProgram, BUY, [vault, mint], vault)])).toContain("PUMP_INSTRUCTION");
    // The Pump AMM has its own list: a distribution is not one of its instructions.
    expect(rules([ix(pumpAmmProgram, DISTRIBUTE, [mint])])).toContain("PUMP_INSTRUCTION");
  });

  it("rejects a collection for another coin, other programs, other signers and an empty request", () => {
    expect(rules([ix(pumpProgram, DISTRIBUTE, [Keypair.generate().publicKey, vault])])).toContain("OTHER_COIN");
    expect(rules([SystemProgram.transfer({ fromPubkey: vault, toPubkey: mallory, lamports: 1 })])).toContain("PROGRAM_NOT_ALLOWED");
    expect(rules([ix(pumpProgram, DISTRIBUTE, [mint, mallory], mallory)])).toContain("UNEXPECTED_SIGNER");
    expect(rules([ComputeBudgetProgram.setComputeUnitLimit({ units: 100_000 })])).toContain("NOTHING_TO_COLLECT");
    expect(rules([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000_000 }), ix(pumpProgram, DISTRIBUTE, [mint])])).toContain("PRIORITY_FEE_CAP");
  });
});

describe("signing restrictions: burning what the vault bought back", () => {
  const vault = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const mallory = Keypair.generate().publicKey;
  const vaultAta = getAssociatedTokenAddressSync(mint, vault);
  const policy: BurnPolicy = { vault, mint, tokenProgram: TOKEN_PROGRAM_ID, decimals: 6, amount: 1_000n, maxPriorityFeeMicroLamports: 100_000n, maxComputeUnits: 400_000 };
  const burn = (account: PublicKey, ofMint: PublicKey, authority: PublicKey, amount: bigint, decimals = 6) => createBurnCheckedInstruction(account, ofMint, authority, amount, decimals);
  const rules = (ixs: TransactionInstruction[]) => validateBurnInstructions(ixs, policy).map((v) => v.rule);

  it("accepts one burn of the declared amount from the vault's own token account", () => {
    expect(rules([ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }), burn(vaultAta, mint, vault, 1_000n)])).toEqual([]);
  });

  it("rejects another amount, a second burn, no burn, and a burn of someone else's tokens", () => {
    expect(rules([burn(vaultAta, mint, vault, 1_001n)])).toContain("BURN_AMOUNT");
    expect(rules([burn(vaultAta, mint, vault, 1_000n), burn(vaultAta, mint, vault, 1_000n)])).toContain("BURN_COUNT");
    expect(rules([ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 })])).toContain("BURN_COUNT");
    expect(rules([burn(getAssociatedTokenAddressSync(mint, mallory), mint, vault, 1_000n)])).toContain("BURN_SOURCE");
    expect(rules([burn(vaultAta, Keypair.generate().publicKey, vault, 1_000n)])).toContain("BURN_MINT");
    expect(rules([burn(vaultAta, mint, vault, 1_000n, 9)])).toContain("BURN_DECIMALS");
  });

  it("rejects anything that moves tokens or SOL instead of destroying tokens", () => {
    expect(rules([createTransferCheckedInstruction(vaultAta, mint, getAssociatedTokenAddressSync(mint, mallory), vault, 1_000n, 6)])).toContain("TOKEN_INSTRUCTION");
    expect(rules([createApproveInstruction(vaultAta, mallory, vault, 1_000n)])).toContain("TOKEN_INSTRUCTION");
    expect(rules([burn(vaultAta, mint, vault, 1_000n), SystemProgram.transfer({ fromPubkey: vault, toPubkey: mallory, lamports: 1 })])).toContain("PROGRAM_NOT_ALLOWED");
    expect(rules([burn(vaultAta, mint, mallory, 1_000n)])).toEqual(expect.arrayContaining(["UNEXPECTED_SIGNER", "BURN_AUTHORITY"]));
  });
});
