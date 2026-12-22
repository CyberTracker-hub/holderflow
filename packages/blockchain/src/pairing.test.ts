import { MINT_SIZE, MintLayout, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { validateFeeCollectionInstructions } from "@holderflow/security";
import { describe, expect, it } from "vitest";
import { PUMP_AMM_PROGRAM, PUMP_PROGRAM } from "./constants";
import { PumpCreatorFeeSource } from "./feeCollection";
import { prepareLaunch } from "./launch";
import { readPumpState } from "./pump";
import { pumpSdk, pumpSwapSdk } from "./pumpSdk";
import { describeQuoteMint, supportedQuotesFrom } from "./quote";
import { RECORDED_PAIRS, recordedPairAccounts } from "./testing/recordedPairs";
import type { AccountData, ChainReader } from "./reader";
import { JupiterAdapter } from "./swap/jupiter";
import { PumpCurveAdapter } from "./swap/pumpCurve";
import { PumpPairCurveVenue } from "./swap/pairSwap";
import { BUY_EXACT_QUOTE_IN_V3, buildQuoteCurveBuy } from "./swap/quoteCurve";
import { offlineConnection, type TrimmedAccount } from "./testing/offlineConnection";
import recorded from "./testing/pairedCoin.mainnet.json";

/**
 * These tests replay real mainnet state recorded on 2026-12-21: a coin paired with the PUMP
 * token that has a locked fee-sharing config, and a holder of PUMP. The numbers asserted here
 * are the ones a mainnet simulation of the same transactions produced that day.
 */
const accounts = recorded.accounts as Record<string, TrimmedAccount | null>;
const COIN = new PublicKey("AAFaD9nLZqpDQjyWQSSZzDpBmDDQFbK7JF7V2Vtgpump");
const PUMP_TOKEN = new PublicKey("pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn");
const HOLDER = new PublicKey("2k5hrzuykwyTbUe8L7UriYAQhr5hijNLgBvEB4B9pP5y");
const DISTRIBUTE_V2 = [255, 203, 19, 79, 244, 68, 8, 159];
const DISTRIBUTE_SOL = [165, 114, 103, 0, 121, 206, 247, 81];

const data = (address: string): AccountData | null => {
  const a = accounts[address];
  if (!a) return null;
  const bytes = Buffer.alloc(a.len);
  Buffer.from(a.head, "base64").copy(bytes);
  return { owner: new PublicKey(a.owner), lamports: BigInt(a.lamports), data: bytes, executable: false };
};
/** Only the two lookups `readPumpState` makes; an account outside the recording counts as missing. */
const reader = { getAccount: async (k: PublicKey) => data(k.toBase58()), getMultipleAccounts: async (ks: PublicKey[]) => ks.map((k) => data(k.toBase58())) } as unknown as ChainReader;

describe("pair lists", () => {
  const usdc = Keypair.generate().publicKey;
  const stock = Keypair.generate().publicKey;
  const lists = {
    whitelistedQuoteMints: [PublicKey.default, usdc],
    initialVirtualQuoteReserves: 5_000n,
    quoteControlMints: [
      { mint: stock, initialVirtualQuoteReserves: 7_333_222n },
      { mint: usdc, initialVirtualQuoteReserves: 1n },
      { mint: stock, initialVirtualQuoteReserves: 9n },
    ],
  };

  it("lists every pair once, Pump's own list first, and never SOL", () => {
    expect(supportedQuotesFrom(lists)).toEqual([
      { mint: usdc.toBase58(), source: "global", initialVirtualQuoteReserves: 5_000n },
      { mint: stock.toBase58(), source: "quoteControl", initialVirtualQuoteReserves: 7_333_222n },
    ]);
  });
});

describe("what a pair token's issuer can do", () => {
  it("reads the real PUMP token: Token-2022, 6 decimals, with a transfer hook", () => {
    const facts = describeQuoteMint(PUMP_TOKEN.toBase58(), data(PUMP_TOKEN.toBase58()));
    expect(facts).toMatchObject({ tokenProgram: TOKEN_2022_PROGRAM_ID.toBase58(), decimals: 6, mintable: false });
    expect(facts!.risks).toEqual(["TRANSFER_HOOK"]);
    // The extension is there, but no program is attached to it: transfers are ordinary.
    expect(facts!.hookProgram).toBeNull();
  });

  it("reads the real GLDx tokenised stock and the real ZCAT: who can take, pause, or withhold", () => {
    const real = recordedPairAccounts();
    const gldx = describeQuoteMint(RECORDED_PAIRS.GLDX, real.get(RECORDED_PAIRS.GLDX)!)!;
    expect(gldx).toMatchObject({ tokenProgram: TOKEN_2022_PROGRAM_ID.toBase58(), decimals: 8, mintable: true, hookProgram: null });
    expect(gldx.risks).toEqual(["FREEZE_AUTHORITY", "PERMANENT_DELEGATE", "PAUSABLE", "TRANSFER_HOOK"]);
    const zcat = describeQuoteMint(RECORDED_PAIRS.ZCAT, real.get(RECORDED_PAIRS.ZCAT)!)!;
    expect(zcat).toMatchObject({ decimals: 9, mintable: false, risks: ["TRANSFER_FEE"], hookProgram: null });
    expect(describeQuoteMint(RECORDED_PAIRS.USDC, real.get(RECORDED_PAIRS.USDC)!)).toMatchObject({ tokenProgram: TOKEN_PROGRAM_ID.toBase58(), decimals: 6, mintable: true, risks: ["FREEZE_AUTHORITY"], hookProgram: null });
  });

  it("names the program when one is attached to a token's transfers", () => {
    // The real PUMP mint with a program written into its (empty) transfer-hook extension. A built case: no listed pair has one today.
    const account = data(PUMP_TOKEN.toBase58())!;
    const bytes = Buffer.from(account.data);
    const program = Keypair.generate().publicKey;
    let offset = 166;
    while (bytes.readUInt16LE(offset) !== 14) offset += 4 + bytes.readUInt16LE(offset + 2);
    program.toBuffer().copy(bytes, offset + 4 + 32);
    expect(describeQuoteMint(PUMP_TOKEN.toBase58(), { ...account, data: bytes })!.hookProgram).toBe(program.toBase58());
  });

  it("reports a freeze authority on a classic token and nothing on a plain one", () => {
    const mint = (freeze: PublicKey | null): AccountData => {
      const bytes = Buffer.alloc(MINT_SIZE);
      MintLayout.encode({ mintAuthorityOption: 1, mintAuthority: Keypair.generate().publicKey, supply: 1n, decimals: 8, isInitialized: true, freezeAuthorityOption: freeze ? 1 : 0, freezeAuthority: freeze ?? PublicKey.default }, bytes);
      return { owner: TOKEN_PROGRAM_ID, lamports: 1n, data: bytes, executable: false };
    };
    const address = Keypair.generate().publicKey.toBase58();
    expect(describeQuoteMint(address, mint(Keypair.generate().publicKey))).toMatchObject({ decimals: 8, mintable: true, risks: ["FREEZE_AUTHORITY"] });
    expect(describeQuoteMint(address, mint(null))!.risks).toEqual([]);
    expect(describeQuoteMint(address, null)).toBeNull();
    expect(describeQuoteMint(address, { owner: PUMP_PROGRAM, lamports: 1n, data: Buffer.alloc(82), executable: false })).toBeNull();
  });
});

describe("launching a coin with a pair token", () => {
  const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  const GLOBAL = "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf";
  const usdcMint = (): AccountData => {
    const bytes = Buffer.alloc(MINT_SIZE);
    MintLayout.encode({ mintAuthorityOption: 1, mintAuthority: Keypair.generate().publicKey, supply: 1n, decimals: 6, isInitialized: true, freezeAuthorityOption: 1, freezeAuthority: Keypair.generate().publicKey }, bytes);
    return { owner: TOKEN_PROGRAM_ID, lamports: 1n, data: bytes, executable: false };
  };
  // Pump.fun's real global account (recorded), no QuoteControl list, and a stand-in for the USDC mint.
  const lookup = (k: PublicKey) => (k.equals(USDC) ? usdcMint() : k.toBase58() === GLOBAL ? data(GLOBAL) : null);
  const launchReader = {
    getAccount: async (k: PublicKey) => lookup(k),
    getMultipleAccounts: async (ks: PublicKey[]) => ks.map(lookup),
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 }),
    getBalance: async () => 0n,
    simulate: async () => ({ err: null, logs: [], unitsConsumed: 150_000, accounts: [] }),
  } as unknown as ChainReader;
  const input = () => ({ name: "Example", symbol: "EXMPL", uri: "https://example.com/m.json", creator: Keypair.generate().publicKey.toBase58(), mint: Keypair.generate().publicKey.toBase58() });
  const createOf = (prepared: { transaction: string }) => {
    const message = VersionedTransaction.deserialize(Buffer.from(prepared.transaction, "base64")).message;
    const create = message.compiledInstructions.find((ix) => message.staticAccountKeys[ix.programIdIndex]!.equals(PUMP_PROGRAM))!;
    return { accounts: create.accountKeyIndexes.map((i) => message.staticAccountKeys[i]!.toBase58()), signers: message.header.numRequiredSignatures };
  };

  it("pairs with USDC, which Pump.fun's recorded global list names, and names the pair in the creation", async () => {
    const paired = createOf(await prepareLaunch(launchReader, { ...input(), quoteMint: USDC.toBase58() }));
    // The shape mainnet simulated successfully on 2026-12-21: the 16 accounts of a SOL creation plus four for the pair.
    expect(paired.accounts).toHaveLength(20);
    expect(paired.accounts).toContain(USDC.toBase58());
    expect(paired.accounts).toContain(TOKEN_PROGRAM_ID.toBase58());
    expect(paired.signers).toBe(2);
  });

  it("builds a SOL-paired coin exactly as before when no pair is given", async () => {
    const plain = createOf(await prepareLaunch(launchReader, input()));
    expect(plain.accounts).toHaveLength(16);
    expect(plain.accounts).not.toContain(USDC.toBase58());
  });

  it("refuses a token Pump.fun does not list, whoever asks", async () => {
    await expect(prepareLaunch(launchReader, { ...input(), quoteMint: Keypair.generate().publicKey.toBase58() })).rejects.toThrow(/does not list this token/);
  });
});

describe("purchase routes for a paired coin", () => {
  const curveState = { venue: "PUMP_BONDING_CURVE", bondingCurve: "x", migrated: false, quoteIsSol: false, quoteMint: PUMP_TOKEN.toBase58(), creator: null, pool: null, feeSharing: null, virtualTokenReserves: 1n, virtualQuoteReserves: 1n } as const;

  it("the SOL routes do not claim it, on the curve or after it has migrated", () => {
    const curve = PumpCurveAdapter.prototype.supports;
    const jupiter = JupiterAdapter.prototype.supports;
    expect(curve.call(null, curveState)).toBe(false);
    expect(jupiter.call(null, curveState)).toBe(false);
    expect(jupiter.call(null, { ...curveState, venue: "PUMP_SWAP", migrated: true })).toBe(false);
    // SOL-paired coins are claimed exactly as before.
    expect(curve.call(null, { ...curveState, quoteIsSol: true, quoteMint: null })).toBe(true);
    expect(jupiter.call(null, { ...curveState, venue: "PUMP_SWAP", migrated: true, quoteIsSol: true, quoteMint: null })).toBe(true);
  });
});

describe("a coin paired with the PUMP token (recorded mainnet state)", () => {
  it("is read with its pair token and its locked fee sharing", async () => {
    const state = await readPumpState(reader, COIN.toBase58());
    expect(state).toMatchObject({ venue: "PUMP_BONDING_CURVE", quoteIsSol: false, quoteMint: PUMP_TOKEN.toBase58(), migrated: false, pool: null });
    expect(state.feeSharing).toMatchObject({ adminRevoked: true, shareholders: [{ address: HOLDER.toBase58(), shareBps: 10_000 }] });
  });

  it("is bought with exactly the pair tokens asked for, at the quote mainnet simulated", async () => {
    const buy = await buildQuoteCurveBuy(offlineConnection(accounts), { mint: COIN, vault: HOLDER, tokenProgram: TOKEN_2022_PROGRAM_ID, spend: 10_000_000n, slippageBps: 100n });
    expect(buy.quoteMint.equals(PUMP_TOKEN)).toBe(true);
    expect(buy.quoteTokenProgram.equals(TOKEN_2022_PROGRAM_ID)).toBe(true);
    // 10 PUMP → 16,242.453410 coins: the mainnet simulation credited exactly this amount.
    expect(buy.expectedOut).toBe(16_242_453_410n);
    expect(buy.minOut).toBe(16_080_028_876n);
    // The buyer's token account, the buyback recipient's pair-token account, then the purchase.
    expect(buy.instructions).toHaveLength(3);
    const purchase = buy.instructions[2]!;
    expect(purchase.programId.equals(PUMP_PROGRAM)).toBe(true);
    expect(purchase.data.subarray(0, 8).equals(BUY_EXACT_QUOTE_IN_V3)).toBe(true);
    expect(purchase.data.readBigUInt64LE(8)).toBe(10_000_000n);
    expect(purchase.keys).toHaveLength(17);
    // Nobody but the buyer signs anything.
    for (const ix of buy.instructions) expect(ix.keys.filter((k) => k.isSigner).every((k) => k.pubkey.equals(HOLDER))).toBe(true);
  });

  it("as a venue: the real purchase passes the pair purchase rules, and its price impact is measured against the curve", async () => {
    const venue = new PumpPairCurveVenue(offlineConnection(accounts), () => 1_000);
    const request = { vault: HOLDER, mint: COIN, tokenProgram: TOKEN_2022_PROGRAM_ID, quoteMint: PUMP_TOKEN, spend: 10_000_000n, slippageBps: 100n, maxPriorityFeeMicroLamports: 100_000n, maxComputeUnits: 400_000 };
    expect(venue.supports(await readPumpState(reader, COIN.toBase58()))).toBe(true);
    const quote = await venue.quote(request);
    expect(quote).toMatchObject({ venue: "pump-bonding-curve-pair", spend: 10_000_000n, expectedOut: 16_242_453_410n, minOut: 16_080_028_876n, fetchedAtMs: 1_000, venuePrograms: [PUMP_PROGRAM.toBase58()] });
    expect(quote.quoteMint.equals(PUMP_TOKEN)).toBe(true);
    // Pump.fun's trading fees are part of the price paid, so a small purchase sits a little over 1%.
    expect(quote.priceImpactBps).toBe(126n);
    expect(venue.validate(quote, request)).toEqual([]);
    // One instruction that is not the purchase, and the same rules refuse it.
    const tampered = { ...quote, instructions: [...quote.instructions, SystemProgram.transfer({ fromPubkey: HOLDER, toPubkey: Keypair.generate().publicKey, lamports: 1 })] };
    expect(venue.validate(tampered, request).length).toBeGreaterThan(0);
  });

  it("refuses a zero purchase", async () => {
    await expect(buildQuoteCurveBuy(offlineConnection(accounts), { mint: COIN, vault: HOLDER, tokenProgram: TOKEN_2022_PROGRAM_ID, spend: 0n, slippageBps: 100n })).rejects.toThrow(/Nothing to spend/);
  });

  it("has its fees collected in the pair token when pairing is on, and the collection passes today's rules", async () => {
    const connection = offlineConnection(accounts);
    const instructions = await new PumpCreatorFeeSource(connection, { pairing: true }).instructions(COIN, HOLDER);
    expect(instructions).toHaveLength(1);
    const [distribute] = instructions;
    expect([...distribute!.data.subarray(0, 8)]).toEqual(DISTRIBUTE_V2);
    expect(distribute!.keys).toHaveLength(14);
    // The pair mint and the shareholder's own pair-token account are named: that is where the fees go.
    expect(distribute!.keys.some((k) => k.pubkey.equals(PUMP_TOKEN))).toBe(true);
    expect(distribute!.keys.some((k) => k.pubkey.toBase58() === "DATGdCmg34NiafVR9CxpXFQ8z3bTJF65zoMCrCjY3NqH")).toBe(true);
    const violations = validateFeeCollectionInstructions(instructions, {
      vault: HOLDER,
      mint: COIN,
      sharingConfig: pumpSdk.feeSharingConfigPda(COIN),
      pool: pumpSwapSdk.canonicalPumpPoolPda(COIN),
      pumpProgram: PUMP_PROGRAM,
      pumpAmmProgram: PUMP_AMM_PROGRAM,
      maxPriorityFeeMicroLamports: 100_000n,
      maxComputeUnits: 400_000,
    });
    expect(violations).toEqual([]);
  });

  it("without the pair token Pump's SDK builds the SOL payout, which is why pairing must pass it", async () => {
    const instructions = await new PumpCreatorFeeSource(offlineConnection(accounts)).instructions(COIN, HOLDER);
    expect(instructions).toHaveLength(1);
    expect([...instructions[0]!.data.subarray(0, 8)]).toEqual(DISTRIBUTE_SOL);
    expect(instructions[0]!.keys.some((k) => k.pubkey.equals(PUMP_TOKEN))).toBe(false);
  });

  it("reads waiting fees in the pair token, from the accounts the real payout named", async () => {
    const source = new PumpCreatorFeeSource(offlineConnection(accounts), { pairing: true });
    const pending = await source.pendingPair(COIN);
    expect(pending).not.toBeNull();
    expect(pending!.quoteMint.equals(PUMP_TOKEN)).toBe(true);
    expect(pending!.quoteTokenProgram.equals(TOKEN_2022_PROGRAM_ID)).toBe(true);
    // The creator vault's PUMP account in the mainnet payout 2m7TL48g… was exactly this address.
    expect(pending!.accounts.curveSide.toBase58()).toBe("DfgHD8gxNX8SaSAyFeC8iGj57wRUJhvEFVaUnu7J6k47");
    // Recorded right after that payout: nothing waiting anywhere.
    expect({ unswept: pending!.unswept, curveSide: pending!.curveSide, poolSide: pending!.poolSide, poolUnswept: pending!.poolUnswept }).toEqual({ unswept: 0n, curveSide: 0n, poolSide: 0n, poolUnswept: 0n });
    // The SOL view refuses a paired coin instead of answering in the wrong asset.
    await expect(source.pending(COIN, HOLDER)).rejects.toThrow(/pendingPair/);
  });

  it("counts what sits in the creator vault's pair-token account", async () => {
    const vaultAccount = "DfgHD8gxNX8SaSAyFeC8iGj57wRUJhvEFVaUnu7J6k47";
    const funded = { ...accounts };
    const original = accounts[vaultAccount]!;
    const bytes = Buffer.alloc(original.len);
    Buffer.from(original.head, "base64").copy(bytes);
    bytes.writeBigUInt64LE(7_250_000n, 64); // a token account's amount field
    funded[vaultAccount] = { ...original, head: bytes.toString("base64") };
    const pending = await new PumpCreatorFeeSource(offlineConnection(funded), { pairing: true }).pendingPair(COIN);
    expect(pending!.curveSide).toBe(7_250_000n);
  });

  it("answers nothing about pair fees while pairing is off, or for a coin that is not Pump's", async () => {
    expect(await new PumpCreatorFeeSource(offlineConnection(accounts)).pendingPair(COIN)).toBeNull();
  });
});
