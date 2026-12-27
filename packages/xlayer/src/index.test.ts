import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, toBytes, zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { DAM_SPLIT, DEAD_ADDRESS, FLAP, FLAP_XLAYER, LaunchError, PORTAL_ABI, TAX_DURATION_SECONDS, buildLaunchParams, launchTransaction, predictTokenAddress, saltSeed, searchSalt, splitTax, verifyLaunch, type LandedTransaction, type LaunchParams } from "./index";

/**
 * The launch on X Layer, without a chain: what the creator is asked to sign, the salt Flap
 * requires, and what is read back from a landed transaction. The transactions here are built
 * with the same encoding a wallet uses; Flap's contracts are not run.
 */
const BIG_DAM = "0x1111111111111111111111111111111111111111";
const CREATOR = "0x2222222222222222222222222222222222222222";
const OKB = 10n ** 18n;
const seed = saltSeed(CREATOR, "LODGE", 1_800_000_000_000);

// Found once, by the search below, and kept so the other tests do not repeat the search.
let found: { salt: Hex; address: string } | null = null;
function salt(): Hex {
  if (!found) {
    let from = seed;
    for (;;) {
      const step = searchSalt(from, 50_000);
      if (step.address) {
        found = { salt: step.salt, address: step.address };
        break;
      }
      from = step.salt;
    }
  }
  return found.salt;
}
const input = (over: Partial<Parameters<typeof buildLaunchParams>[0]> = {}) => ({ name: "Beaver Lodge", symbol: "lodge", meta: "bafkreitestcid", taxRate: 300, firstBuy: OKB / 10n, bigDam: BIG_DAM, salt: salt(), ...over });

function landed(params: LaunchParams, over: Partial<LandedTransaction> & { token?: string; from?: string } = {}): LandedTransaction {
  const tx = launchTransaction(params);
  const topics = encodeEventTopics({ abi: PORTAL_ABI, eventName: "TokenCreated" }) as Hex[];
  const data = encodeAbiParameters(
    [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "address" }, { type: "string" }, { type: "string" }, { type: "string" }],
    [1_800_000_000n, (over.from ?? CREATOR) as `0x${string}`, 7n, (over.token ?? predictTokenAddress(params.salt)) as `0x${string}`, params.name, params.symbol, params.meta],
  );
  return { to: tx.to, from: over.from ?? CREATOR, input: tx.data, value: tx.value, status: "success", logs: [{ address: FLAP_XLAYER.portal, topics, data }], ...over };
}

describe("the vanity salt", () => {
  it("is found from a seed, gives an address ending in 7777, and the search can be continued in slices", () => {
    const s = salt();
    expect(predictTokenAddress(s).toLowerCase().endsWith("7777")).toBe(true);
    expect(found!.address).toBe(predictTokenAddress(s));
    // The same seed gives the same salt: the search is deterministic.
    let from = seed;
    let slices = 0;
    for (;;) {
      const step = searchSalt(from, 20_000);
      slices += 1;
      if (step.address) {
        expect(step.salt).toBe(s);
        break;
      }
      expect(step.iterations).toBe(20_000);
      from = step.salt;
    }
    expect(slices).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it("depends on who launches, what and when", () => {
    expect(saltSeed(CREATOR, "LODGE", 1)).not.toBe(saltSeed(CREATOR, "LODGE", 2));
    expect(saltSeed(CREATOR, "LODGE", 1)).not.toBe(saltSeed(BIG_DAM, "LODGE", 1));
    expect(saltSeed(CREATOR.toUpperCase().replace("0X", "0x"), "LODGE", 1)).toBe(saltSeed(CREATOR, "LODGE", 1));
  });
});

describe("what the creator signs", () => {
  it("is a tax token with the DAM split: 20% to The Big DAM, 40% burned, 40% liquidity to the dead address", () => {
    const params = buildLaunchParams(input());
    expect(params).toMatchObject({ name: "Beaver Lodge", symbol: "LODGE", beneficiary: BIG_DAM, mktBps: 2_000, deflationBps: 4_000, lpBps: 4_000, dividendBps: 0, buyTaxRate: 300, sellTaxRate: 300 });
    expect(params.mktBps + params.deflationBps + params.dividendBps + params.lpBps).toBe(10_000);
    expect(DAM_SPLIT.bigDamBps + DAM_SPLIT.burnBps + DAM_SPLIT.liquidityBps).toBe(10_000);
    expect(params).toMatchObject({ tokenVersion: FLAP.tokenVersion.TAXED_V3, migratorType: FLAP.migratorType.V2, dexThresh: FLAP.dexThresh.FOUR_FIFTHS, quoteToken: zeroAddress, taxDuration: TAX_DURATION_SECONDS });
    // No commission for the platform on top of the split, and nothing paid to holders.
    expect(params.commissionReceiver).toBe(zeroAddress);
    expect(params.minimumShareBalance).toBe(0n);
  });

  it("goes to Flap's Portal with the first buy as its value, and encodes to what decodes back", () => {
    const params = buildLaunchParams(input());
    const tx = launchTransaction(params);
    expect(tx.to).toBe(FLAP_XLAYER.portal);
    expect(tx.value).toBe(OKB / 10n);
    expect(tx.data).toBe(encodeFunctionData({ abi: PORTAL_ABI, functionName: "newTokenV6", args: [params] }));
    expect(launchTransaction(buildLaunchParams(input({ firstBuy: 0n }))).value).toBe(0n);
  });

  it("is refused with a reason when something is wrong", () => {
    for (const [over, message] of [
      [{ name: "" }, "name"],
      [{ name: "x".repeat(33) }, "name"],
      [{ symbol: "TOO LONG" }, "ticker"],
      [{ symbol: "" }, "ticker"],
      [{ meta: " " }, "uploaded"],
      [{ taxRate: 200 }, "1%, 3%, 5% or 10%"],
      [{ taxRate: 0 }, "1%, 3%, 5% or 10%"],
      [{ firstBuy: -1n }, "negative"],
      [{ bigDam: "" }, "Big DAM"],
      [{ bigDam: zeroAddress }, "Big DAM"],
      [{ bigDam: DEAD_ADDRESS }, "Big DAM"],
      [{ bigDam: "not-an-address" }, "Big DAM"],
    ] as const) {
      expect(() => buildLaunchParams(input(over)), JSON.stringify(over, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v))).toThrow(message);
    }
    expect(() => buildLaunchParams(input({ name: "" }))).toThrow(LaunchError);
  });
});

describe("reading a landed launch back", () => {
  it("finds the token, the creator, the tax and the split in the transaction itself", () => {
    const params = buildLaunchParams(input({ taxRate: 500 }));
    const launch = verifyLaunch(landed(params), BIG_DAM);
    expect(launch).toEqual({
      token: predictTokenAddress(params.salt),
      creator: CREATOR,
      name: "Beaver Lodge",
      symbol: "LODGE",
      meta: "bafkreitestcid",
      taxRate: { buy: 500, sell: 500 },
      split: { status: "DAM_SPLIT", bigDamBps: 2_000, burnBps: 4_000, dividendBps: 0, liquidityBps: 4_000, beneficiary: BIG_DAM },
      firstBuy: OKB / 10n,
    });
    expect(launch.token.toLowerCase().endsWith("7777")).toBe(true);
  });

  it("does not call it a DAM launch when the split, the receiver or a commission differs", () => {
    const base = buildLaunchParams(input());
    for (const change of [{ mktBps: 10_000, deflationBps: 0, lpBps: 0 }, { beneficiary: CREATOR as `0x${string}` }, { commissionReceiver: CREATOR as `0x${string}` }, { mktBps: 2_000, deflationBps: 3_000, lpBps: 4_000, dividendBps: 1_000 }]) {
      const launch = verifyLaunch(landed({ ...base, ...change }), BIG_DAM);
      expect(launch.split.status, JSON.stringify(change)).toBe("OTHER_SPLIT");
    }
    // The same transaction read with another Big DAM address is not a DAM launch either.
    expect(verifyLaunch(landed(base), CREATOR).split.status).toBe("OTHER_SPLIT");
  });

  it("refuses a failed transaction, another contract, another function, and a token the salt does not give", () => {
    const params = buildLaunchParams(input());
    expect(() => verifyLaunch(landed(params, { status: "reverted" }), BIG_DAM)).toThrow("failed");
    expect(() => verifyLaunch(landed(params, { to: CREATOR }), BIG_DAM)).toThrow("Flap's Portal");
    expect(() => verifyLaunch(landed(params, { to: null }), BIG_DAM)).toThrow("Flap's Portal");
    expect(() => verifyLaunch(landed(params, { input: "0xdeadbeef" }), BIG_DAM)).toThrow("not a token launch");
    expect(() => verifyLaunch(landed(params, { logs: [] }), BIG_DAM)).toThrow("did not report");
    expect(() => verifyLaunch(landed(params, { token: CREATOR }), BIG_DAM)).toThrow("salt");
    // An event that looks right but comes from another contract does not count.
    const fake = landed(params);
    expect(() => verifyLaunch({ ...fake, logs: [{ ...fake.logs[0]!, address: CREATOR }] }, BIG_DAM)).toThrow("did not report");
  });
});

describe("the split of a tax", () => {
  it("adds up to the last unit, with the remainder of rounding in liquidity", () => {
    expect(splitTax(100n * OKB)).toEqual({ bigDam: 20n * OKB, burn: 40n * OKB, liquidity: 40n * OKB });
    for (const amount of [0n, 1n, 3n, 7n, 9_999n, 10n ** 30n + 1n]) {
      const parts = splitTax(amount);
      expect(parts.bigDam + parts.burn + parts.liquidity).toBe(amount);
    }
    expect(splitTax(1n)).toEqual({ bigDam: 0n, burn: 0n, liquidity: 1n });
    expect(() => splitTax(-1n)).toThrow();
    expect(keccak256(toBytes("x"))).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
