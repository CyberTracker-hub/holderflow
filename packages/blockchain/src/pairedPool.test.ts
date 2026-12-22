import { validateFeeCollectionInstructions } from "@holderflow/security";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { PUMP_AMM_PROGRAM, PUMP_PROGRAM } from "./constants";
import { classifyVaultQuoteDeposits } from "./deposits";
import { PumpCreatorFeeSource, totalPendingPair } from "./feeCollection";
import { readPumpState } from "./pump";
import type { ChainReader } from "./reader";
import { PumpPairCurveVenue, PumpPairPoolVenue, type PairSwapRequest } from "./swap/pairSwap";
import { POOL_BUY_EXACT_QUOTE_IN_V2, buildQuotePoolBuy } from "./swap/quotePool";
import { offlineConnection, type TrimmedAccount } from "./testing/offlineConnection";
import recorded from "./testing/pairedPool.mainnet.json";

/**
 * A coin launched with USDC as its pair, after it left the bonding curve: real mainnet state,
 * recorded on 2026-12-22 and replayed without a network. Pump's own SDK builds every
 * instruction here; the tests check what this code reads from the state and that what the SDK
 * builds passes the rules the signer applies.
 */
const COIN = new PublicKey("BcHEaaTCvycPwwsJ9yQTXdHP9X2gCLkznDbZ8VySpump");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const POOL = new PublicKey("AKQyQgEifBBhQmANuKzrRuRGoKSkKBv8NVdccc87FrR8");
const SHARING = new PublicKey("EVvBHXXipFcz1Eefa6aMBZtLwhLXd2MhgHtp42y8f1rb");
const SHAREHOLDER = "2xthDUYWkf7fogWGKHVp4QJV9N2eNHYKDeWmyBnP9zp3";
const BUYER = new PublicKey("5FEmFhSnrvNFTmgRmKNKW5wcfv1tXVKnYjgEkj2JZEUd");

const accounts = recorded.accounts as Record<string, TrimmedAccount | null>;
const connection = offlineConnection(accounts);
const reader = {
  getAccount: async (key: PublicKey) => {
    const a = await connection.getAccountInfo(key);
    return a ? { owner: a.owner, lamports: BigInt(a.lamports), data: a.data, executable: false } : null;
  },
  getMultipleAccounts: async (keys: PublicKey[]) => (await connection.getMultipleAccountsInfo(keys)).map((a) => (a ? { owner: a.owner, lamports: BigInt(a.lamports), data: a.data, executable: false } : null)),
} as unknown as ChainReader;
const request: PairSwapRequest = { vault: BUYER, mint: COIN, tokenProgram: TOKEN_2022_PROGRAM_ID, quoteMint: USDC, spend: 5_000_000n, slippageBps: 100n, maxPriorityFeeMicroLamports: 100_000n, maxComputeUnits: 400_000 };

describe("a paired coin after the bonding curve (recorded mainnet state)", () => {
  it("is read as a PumpSwap coin on its pair, with its own pool and its fee routing", async () => {
    const pump = await readPumpState(reader, COIN.toBase58());
    expect(pump).toMatchObject({ venue: "PUMP_SWAP", quoteIsSol: false, quoteMint: USDC.toBase58(), pool: POOL.toBase58(), creator: SHARING.toBase58() });
    expect(pump.feeSharing).toMatchObject({ adminRevoked: true, shareholders: [{ address: SHAREHOLDER, shareBps: 10_000 }] });
    // The pool venue takes it; the curve venue no longer does.
    expect(new PumpPairPoolVenue(connection).supports(pump)).toBe(true);
    expect(new PumpPairCurveVenue(connection).supports(pump)).toBe(false);
  });

  it("finds its waiting creator fees in the pool-side account, in the pair token", async () => {
    const waiting = await new PumpCreatorFeeSource(connection, { pairing: true }).pendingPair(COIN);
    // 319.7087 USDC had been swept to the pool-side account and 6.956515 more was still counted
    // inside the pool when the state was recorded; nothing on the curve side any more.
    expect(waiting).toMatchObject({ unswept: 0n, curveSide: 0n, poolSide: 319_708_700n, poolUnswept: 6_956_515n });
    expect(totalPendingPair(waiting!)).toBe(326_665_215n);
    expect(waiting!.quoteMint.equals(USDC)).toBe(true);
    expect(waiting!.quoteTokenProgram.equals(TOKEN_PROGRAM_ID)).toBe(true);
  });

  it("collects them with three of Pump's own instructions, all of which the signer's rules for a collection allow", async () => {
    const source = new PumpCreatorFeeSource(connection, { pairing: true });
    const instructions = await source.instructions(COIN, BUYER);
    // Sweep the pool's counter, move the fees from the pool side to Pump, pay the shareholders.
    expect(instructions.map((ix) => [ix.programId.toBase58(), Buffer.from(ix.data.subarray(0, 8)).toString("hex")])).toEqual([
      [PUMP_AMM_PROGRAM.toBase58(), "20f6bf3408c949ba"],
      [PUMP_AMM_PROGRAM.toBase58(), "01214eb921432c5c"],
      [PUMP_PROGRAM.toBase58(), "ffcb134ff444089f"],
    ]);
    const policy = { vault: BUYER, mint: COIN, sharingConfig: SHARING, pool: POOL, pumpProgram: PUMP_PROGRAM, pumpAmmProgram: PUMP_AMM_PROGRAM, maxPriorityFeeMicroLamports: 100_000n, maxComputeUnits: 400_000 };
    expect(validateFeeCollectionInstructions(instructions, policy)).toEqual([]);
    // The same instructions under another coin's name are refused.
    const elsewhere = Keypair.generate().publicKey;
    expect(validateFeeCollectionInstructions(instructions, { ...policy, mint: elsewhere, sharingConfig: elsewhere, pool: elsewhere }).length).toBeGreaterThan(0);

    // The payout instruction names the coin where the deposit classifier looks for it.
    const payout = instructions[2]!;
    expect(payout.keys[1]!.pubkey.equals(COIN)).toBe(true);
    const shareholderAccount = getAssociatedTokenAddressSync(USDC, new PublicKey(SHAREHOLDER), true).toBase58();
    expect(payout.keys.map((k) => k.pubkey.toBase58())).toContain(shareholderAccount);
    const landed = {
      signature: "s", slot: 1, blockTime: null, err: null, feeLamports: 5_000n, accountKeys: [BUYER.toBase58()], signers: [BUYER.toBase58()], preBalances: [1n], postBalances: [1n],
      instructions: [{ programId: payout.programId.toBase58(), accounts: payout.keys.map((k) => k.pubkey.toBase58()), data: payout.data }],
      preTokenBalances: [{ account: shareholderAccount, mint: USDC.toBase58(), owner: SHAREHOLDER, amount: 10n }],
      postTokenBalances: [{ account: shareholderAccount, mint: USDC.toBase58(), owner: SHAREHOLDER, amount: 319_708_710n }],
    };
    expect(classifyVaultQuoteDeposits(landed, SHAREHOLDER, COIN.toBase58())).toEqual([{ mint: USDC.toBase58(), amount: 319_708_700n, source: "VERIFIED_CREATOR_FEE" }]);
  });

  it("buys the coin in its pool with the pair token: exact amount in, and the purchase rules pass", async () => {
    const venue = new PumpPairPoolVenue(connection, () => 1_000);
    const quote = await venue.quote(request);
    // 5 USDC bought 3,878.807414 coins at the recorded reserves.
    expect(quote).toMatchObject({ venue: "pump-swap-pair", spend: 5_000_000n, expectedOut: 3_878_807_414n, minOut: 3_840_019_339n, fetchedAtMs: 1_000, venuePrograms: [PUMP_AMM_PROGRAM.toBase58()] });
    expect(quote.quoteMint.equals(USDC)).toBe(true);
    expect(quote.quoteTokenProgram.equals(TOKEN_PROGRAM_ID)).toBe(true);
    // The pool's trading fees are part of the price paid: a small purchase sits at about 1%.
    expect(quote.priceImpactBps).toBe(101n);

    // The buyer's coin account does not exist yet, so it is opened; then the purchase. Nothing else.
    expect(quote.instructions.map((ix) => ix.programId.toBase58())).toEqual(["ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", PUMP_AMM_PROGRAM.toBase58()]);
    const buy = quote.instructions[1]!;
    expect(Buffer.from(buy.data.subarray(0, 8)).equals(POOL_BUY_EXACT_QUOTE_IN_V2)).toBe(true);
    // The two amounts the instruction carries: at most what was asked for, at least the minimum.
    expect(buy.data.readBigUInt64LE(8)).toBe(5_000_000n);
    expect(buy.data.readBigUInt64LE(16)).toBe(3_840_019_339n);
    expect(buy.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())).toEqual([BUYER.toBase58()]);

    expect(venue.validate(quote, request)).toEqual([]);
    const tampered = { ...quote, instructions: [...quote.instructions, SystemProgram.transfer({ fromPubkey: BUYER, toPubkey: Keypair.generate().publicKey, lamports: 1 })] };
    expect(venue.validate(tampered, request).length).toBeGreaterThan(0);
  });

  it("quotes more coins for more of the pair token, at a worse price, and refuses what is not this pool", async () => {
    const small = await buildQuotePoolBuy(connection, { mint: COIN, quoteMint: USDC, vault: BUYER, spend: 5_000_000n, slippageBps: 100n });
    const large = await buildQuotePoolBuy(connection, { mint: COIN, quoteMint: USDC, vault: BUYER, spend: 5_000_000_000n, slippageBps: 100n });
    expect(large.expectedOut).toBeGreaterThan(small.expectedOut);
    expect(large.expectedOut * 5_000_000n).toBeLessThan(small.expectedOut * 5_000_000_000n);
    expect(large.priceImpactBps!).toBeGreaterThan(small.priceImpactBps!);
    expect(small.pool.equals(POOL)).toBe(true);

    await expect(buildQuotePoolBuy(connection, { mint: COIN, quoteMint: USDC, vault: BUYER, spend: 0n, slippageBps: 100n })).rejects.toThrow("Nothing to spend");
    await expect(buildQuotePoolBuy(connection, { mint: COIN, quoteMint: PublicKey.default, vault: BUYER, spend: 1n, slippageBps: 100n })).rejects.toThrow(/paired with SOL/);
  });
});
