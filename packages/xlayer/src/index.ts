/**
 * DAM.FUN on X Layer: launching a token through Flap (flap.sh) with the DAM split.
 *
 * X Layer is OKX's EVM layer 2 (chain 196, gas in OKB). Pump.fun does not exist there. Flap
 * does, and its Tax Token V3 carries out a split of the trading tax by itself, in its own
 * contracts: a share to a beneficiary, a share burned, a share added as liquidity whose LP
 * tokens go to the dead address. A DAM launch is one `Portal.newTokenV6` transaction, signed by
 * the creator in their own wallet, with that split set to 20 / 40 / 40. DAM.FUN deploys no
 * contract and holds no key on X Layer.
 *
 * Everything here is pure: building and checking the launch, finding the vanity salt Flap
 * requires, and reading a landed launch back from its transaction. No network.
 *
 * The interface is taken from Flap's own public sources: IPortal.sol in
 * github.com/flap-sh/FlapVaultExample and the launch skill in github.com/flap-sh/flap-skills.
 * The addresses are from docs.flap.sh, "Deployed Contract Addresses", X Layer.
 */
import { decodeEventLog, decodeFunctionData, decodeFunctionResult, encodeFunctionData, getAddress, getContractAddress, isAddress, keccak256, toBytes, zeroAddress, zeroHash, type Address, type Hex } from "viem";

export const XLAYER = {
  id: 196,
  name: "X Layer",
  nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
  rpcUrls: ["https://rpc.xlayer.tech", "https://xlayerrpc.okx.com"],
  explorer: "https://www.okx.com/web3/explorer/xlayer",
} as const;

/** Flap's contracts on X Layer. */
export const FLAP_XLAYER = {
  portal: "0xb30D8c4216E1f21F27444D2FfAee3ad577808678",
  taxTokenV3Impl: "0x777782e7EbB89802E2379E5fFcF7336538f43333",
  taxTokenHelper: "0x0000fdc1C95d399ef5aAe461216b3628C6020000",
  vaultPortal: "0x00003877386745d059d92fa39159595BdaBF0000",
} as const satisfies Record<string, Address>;

/** Flap requires a tax token's address to end in these four characters. */
export const TAX_TOKEN_SUFFIX = "7777";
export const DEAD_ADDRESS: Address = "0x000000000000000000000000000000000000dEaD";

/** Values of Flap's enums, as declared in IPortal.sol. */
export const FLAP = {
  dexThresh: { FOUR_FIFTHS: 1 },
  migratorType: { V2: 1 },
  tokenVersion: { TAXED_V3: 6 },
  dexId: { DEX0: 0 },
  lpFeeProfile: { STANDARD: 0 },
} as const;

/**
 * The DAM split of a token's trading tax, in basis points of what is left of the tax after Flap's
 * own fee. It is written into the token when it is created. Neither the creator nor DAM.FUN can
 * change it afterwards; Flap's Portal administrators can change the address that receives The Big
 * DAM's share (`setTokenBeneficiary`, `updateTaxTokenAddresses` in Flap's IPortal.sol).
 */
export const DAM_SPLIT = {
  /** To The Big DAM (Flap: `mktBps`, paid to the beneficiary). */
  bigDamBps: 2_000,
  /** Burned (Flap: `deflationBps`). */
  burnBps: 4_000,
  /** Added as liquidity; the LP tokens go to the dead address (Flap: `lpBps`). */
  liquidityBps: 4_000,
} as const;

/** The trading tax a creator may choose, in basis points of each trade: 1%, 3%, 5% or 10%. */
export const TAX_RATES = [100, 300, 500, 1_000] as const;
export type TaxRate = (typeof TAX_RATES)[number];

/** Flap's own defaults: the tax applies for 100 years, the anti-farming window is 3 days. */
export const TAX_DURATION_SECONDS = 100n * 365n * 86_400n;
export const ANTI_FARMER_SECONDS = 3n * 86_400n;

const PARAMS = {
  type: "tuple",
  name: "params",
  components: [
    { name: "name", type: "string" },
    { name: "symbol", type: "string" },
    { name: "meta", type: "string" },
    { name: "dexThresh", type: "uint8" },
    { name: "salt", type: "bytes32" },
    { name: "migratorType", type: "uint8" },
    { name: "quoteToken", type: "address" },
    { name: "quoteAmt", type: "uint256" },
    { name: "beneficiary", type: "address" },
    { name: "permitData", type: "bytes" },
    { name: "extensionID", type: "bytes32" },
    { name: "extensionData", type: "bytes" },
    { name: "dexId", type: "uint8" },
    { name: "lpFeeProfile", type: "uint8" },
    { name: "buyTaxRate", type: "uint16" },
    { name: "sellTaxRate", type: "uint16" },
    { name: "taxDuration", type: "uint64" },
    { name: "antiFarmerDuration", type: "uint64" },
    { name: "mktBps", type: "uint16" },
    { name: "deflationBps", type: "uint16" },
    { name: "dividendBps", type: "uint16" },
    { name: "lpBps", type: "uint16" },
    { name: "minimumShareBalance", type: "uint256" },
    { name: "dividendToken", type: "address" },
    { name: "commissionReceiver", type: "address" },
    { name: "tokenVersion", type: "uint8" },
  ],
} as const;

/** The part of Flap's Portal a launch uses. */
export const PORTAL_ABI = [
  { type: "function", name: "newTokenV6", stateMutability: "payable", inputs: [PARAMS], outputs: [{ name: "token", type: "address" }] },
  {
    type: "event",
    name: "TokenCreated",
    inputs: [
      { name: "ts", type: "uint256", indexed: false },
      { name: "creator", type: "address", indexed: false },
      { name: "nonce", type: "uint256", indexed: false },
      { name: "token", type: "address", indexed: false },
      { name: "name", type: "string", indexed: false },
      { name: "symbol", type: "string", indexed: false },
      { name: "meta", type: "string", indexed: false },
    ],
  },
] as const;

export interface LaunchParams {
  name: string;
  symbol: string;
  meta: string;
  dexThresh: number;
  salt: Hex;
  migratorType: number;
  quoteToken: Address;
  quoteAmt: bigint;
  beneficiary: Address;
  permitData: Hex;
  extensionID: Hex;
  extensionData: Hex;
  dexId: number;
  lpFeeProfile: number;
  buyTaxRate: number;
  sellTaxRate: number;
  taxDuration: bigint;
  antiFarmerDuration: bigint;
  mktBps: number;
  deflationBps: number;
  dividendBps: number;
  lpBps: number;
  minimumShareBalance: bigint;
  dividendToken: Address;
  commissionReceiver: Address;
  tokenVersion: number;
}

export interface LaunchInput {
  name: string;
  symbol: string;
  /** The CID Flap's upload returned for the image and description. */
  meta: string;
  /** The same tax on buys and on sells. */
  taxRate: number;
  /** OKB, in wei, the creator buys with in the launch transaction itself. Zero: no first buy. */
  firstBuy: bigint;
  /** The Big DAM on X Layer: the address that receives 20% of the tax. */
  bigDam: string;
  salt: Hex;
}

export class LaunchError extends Error {}

/** What a name and a ticker must look like. Flap itself sets no documented limit; these keep them readable. */
export function checkNameAndSymbol(name: string, symbol: string): string | null {
  if (name.trim().length < 1 || name.trim().length > 32) return "The name must be 1 to 32 characters.";
  if (!/^[A-Za-z0-9]{1,10}$/.test(symbol)) return "The ticker must be 1 to 10 letters or digits.";
  return null;
}

/** The launch transaction's parameters with the DAM split. Throws a LaunchError that says what is wrong. */
export function buildLaunchParams(input: LaunchInput): LaunchParams {
  const bad = checkNameAndSymbol(input.name, input.symbol);
  if (bad) throw new LaunchError(bad);
  if (!input.meta.trim()) throw new LaunchError("The image and description have not been uploaded.");
  if (!(TAX_RATES as readonly number[]).includes(input.taxRate)) throw new LaunchError("The tax must be 1%, 3%, 5% or 10%.");
  if (input.firstBuy < 0n) throw new LaunchError("The first buy cannot be negative.");
  if (!isAddress(input.bigDam) || getAddress(input.bigDam) === zeroAddress || getAddress(input.bigDam) === DEAD_ADDRESS) throw new LaunchError("The Big DAM's address on X Layer is not set.");
  return {
    name: input.name.trim(),
    symbol: input.symbol.toUpperCase(),
    meta: input.meta.trim(),
    dexThresh: FLAP.dexThresh.FOUR_FIFTHS,
    salt: input.salt,
    migratorType: FLAP.migratorType.V2,
    // Native OKB: the first buy is sent as the transaction's value.
    quoteToken: zeroAddress,
    quoteAmt: input.firstBuy,
    beneficiary: getAddress(input.bigDam),
    permitData: "0x",
    extensionID: zeroHash,
    extensionData: "0x",
    dexId: FLAP.dexId.DEX0,
    lpFeeProfile: FLAP.lpFeeProfile.STANDARD,
    buyTaxRate: input.taxRate,
    sellTaxRate: input.taxRate,
    taxDuration: TAX_DURATION_SECONDS,
    antiFarmerDuration: ANTI_FARMER_SECONDS,
    mktBps: DAM_SPLIT.bigDamBps,
    deflationBps: DAM_SPLIT.burnBps,
    dividendBps: 0,
    lpBps: DAM_SPLIT.liquidityBps,
    minimumShareBalance: 0n,
    dividendToken: zeroAddress,
    // No commission is taken for DAM.FUN on top of the split.
    commissionReceiver: zeroAddress,
    tokenVersion: FLAP.tokenVersion.TAXED_V3,
  };
}

/** The transaction a creator signs: to Flap's Portal, with the first buy as its value. */
export function launchTransaction(params: LaunchParams): { to: Address; data: Hex; value: bigint } {
  return { to: FLAP_XLAYER.portal, data: encodeFunctionData({ abi: PORTAL_ABI, functionName: "newTokenV6", args: [params] }), value: params.quoteAmt };
}

/** The address a tax token gets for a salt: Flap's Portal creates a minimal proxy of the token implementation with CREATE2. */
export function predictTokenAddress(salt: Hex, impl: Address = FLAP_XLAYER.taxTokenV3Impl, portal: Address = FLAP_XLAYER.portal): Address {
  const bytecode = `0x3d602d80600a3d3981f3363d3d373d3d3d363d73${impl.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3` as Hex;
  return getContractAddress({ from: portal, salt: toBytes(salt), bytecode, opcode: "CREATE2" });
}

export interface SaltSearch {
  salt: Hex;
  address: Address | null;
  iterations: number;
}

/**
 * Looks for a salt whose token address ends in the suffix Flap requires, starting from `from`
 * and trying at most `attempts` salts. Returns where it stopped, so a caller can go on from
 * there without blocking (a browser calls this in slices). About 65,000 tries on average.
 */
export function searchSalt(from: Hex, attempts: number, suffix: string = TAX_TOKEN_SUFFIX): SaltSearch {
  let salt = from;
  for (let i = 0; i < attempts; i++) {
    const address = predictTokenAddress(salt);
    if (address.toLowerCase().endsWith(suffix)) return { salt, address, iterations: i + 1 };
    salt = keccak256(salt);
  }
  return { salt, address: null, iterations: attempts };
}

/** A starting point for the search that nobody else is likely to pick: the creator, the ticker and the time. */
export const saltSeed = (creator: string, symbol: string, nowMs: number): Hex => keccak256(toBytes(`dam.fun:${creator.toLowerCase()}:${symbol}:${nowMs}`));

export type SplitStatus = "DAM_SPLIT" | "OTHER_SPLIT";

export interface VerifiedLaunch {
  token: Address;
  creator: Address;
  name: string;
  symbol: string;
  meta: string;
  taxRate: { buy: number; sell: number };
  split: { status: SplitStatus; bigDamBps: number; burnBps: number; dividendBps: number; liquidityBps: number; beneficiary: Address };
  firstBuy: bigint;
}

export interface LandedTransaction {
  to: string | null;
  from: string;
  input: Hex;
  value: bigint;
  status: "success" | "reverted";
  logs: ReadonlyArray<{ address: string; topics: readonly Hex[]; data: Hex }>;
}

/**
 * Reads a landed launch back from its transaction and receipt. The result says what the chain
 * shows, not what a site claims: the token's address comes from Flap's own TokenCreated event,
 * and the split is the one in the transaction that created the token.
 *
 * Throws a LaunchError when the transaction is not a successful `newTokenV6` on Flap's Portal.
 * A launch with another split than DAM's is returned as OTHER_SPLIT, never as a DAM launch.
 */
export function verifyLaunch(tx: LandedTransaction, bigDam: string): VerifiedLaunch {
  if (tx.status !== "success") throw new LaunchError("The transaction failed on the chain.");
  if (!tx.to || getAddress(tx.to) !== FLAP_XLAYER.portal) throw new LaunchError("The transaction is not to Flap's Portal on X Layer.");
  let params: LaunchParams;
  try {
    const decoded = decodeFunctionData({ abi: PORTAL_ABI, data: tx.input });
    if (decoded.functionName !== "newTokenV6") throw new Error("other function");
    params = decoded.args[0] as unknown as LaunchParams;
  } catch {
    throw new LaunchError("The transaction is not a token launch (newTokenV6).");
  }
  let created: { creator: Address; token: Address; name: string; symbol: string; meta: string } | null = null;
  for (const log of tx.logs) {
    if (getAddress(log.address) !== FLAP_XLAYER.portal) continue;
    try {
      const event = decodeEventLog({ abi: PORTAL_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (event.eventName === "TokenCreated") created = event.args;
    } catch {
      /* another event of the Portal */
    }
  }
  if (!created) throw new LaunchError("Flap's Portal did not report a created token in this transaction.");
  if (getAddress(created.token) !== predictTokenAddress(params.salt)) throw new LaunchError("The created token is not the one this transaction's salt gives.");
  const isDam =
    Number(params.tokenVersion) === FLAP.tokenVersion.TAXED_V3 &&
    getAddress(params.beneficiary) === getAddress(bigDam) &&
    Number(params.mktBps) === DAM_SPLIT.bigDamBps &&
    Number(params.deflationBps) === DAM_SPLIT.burnBps &&
    Number(params.lpBps) === DAM_SPLIT.liquidityBps &&
    Number(params.dividendBps) === 0 &&
    getAddress(params.commissionReceiver) === zeroAddress;
  return {
    token: getAddress(created.token),
    creator: getAddress(created.creator),
    name: created.name,
    symbol: created.symbol,
    meta: created.meta,
    taxRate: { buy: Number(params.buyTaxRate), sell: Number(params.sellTaxRate) },
    split: { status: isDam ? "DAM_SPLIT" : "OTHER_SPLIT", bigDamBps: Number(params.mktBps), burnBps: Number(params.deflationBps), dividendBps: Number(params.dividendBps), liquidityBps: Number(params.lpBps), beneficiary: getAddress(params.beneficiary) },
    firstBuy: tx.value,
  };
}

/** Where a tax of `amount` goes under the DAM split, to the last unit: the remainder of rounding goes to liquidity. */
export function splitTax(amount: bigint): { bigDam: bigint; burn: bigint; liquidity: bigint } {
  if (amount < 0n) throw new LaunchError("An amount cannot be negative.");
  const bigDam = (amount * BigInt(DAM_SPLIT.bigDamBps)) / 10_000n;
  const burn = (amount * BigInt(DAM_SPLIT.burnBps)) / 10_000n;
  return { bigDam, burn, liquidity: amount - bigDam - burn };
}

export const explorerTx = (hash: string): string => `${XLAYER.explorer}/tx/${hash}`;
export const explorerAddress = (address: string): string => `${XLAYER.explorer}/address/${address}`;
/** The token's own page on Flap, where it is traded. */
export const flapTokenUrl = (token: string): string => `https://flap.sh/token/${token}?chain=xlayer`;


// --- What a launched token says about itself -----------------------------------------------

const view = <const O extends readonly unknown[]>(name: string, outputs: O) => ({ type: "function", name, stateMutability: "view", inputs: [], outputs }) as const;

/** The parts of Flap's IFlapTaxTokenV3 this site reads. */
export const TAX_TOKEN_ABI = [
  view("totalSupply", [{ type: "uint256" }]),
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  view("buyTaxRate", [{ type: "uint16" }]),
  view("sellTaxRate", [{ type: "uint16" }]),
  view("taxProcessor", [{ type: "address" }]),
  view("state", [{ type: "uint8" }]),
] as const;

/** The parts of Flap's ITaxProcessor this site reads: who is paid, in what shares, and the running totals. */
export const TAX_PROCESSOR_ABI = [
  view("marketAddress", [{ type: "address" }]),
  view("feeConfig", [
    {
      type: "tuple",
      components: [
        { name: "marketBps", type: "uint16" },
        { name: "deflationBps", type: "uint16" },
        { name: "lpBps", type: "uint16" },
        { name: "dividendBps", type: "uint16" },
        { name: "feeRate", type: "uint16" },
        { name: "isWeth", type: "bool" },
      ],
    },
  ]),
  view("totalQuoteSentToMarketing", [{ type: "uint256" }]),
  view("marketQuoteBalance", [{ type: "uint256" }]),
  view("totalQuoteAddedToLiquidity", [{ type: "uint256" }]),
  view("totalTokenAddedToLiquidity", [{ type: "uint256" }]),
  view("lpQuoteBalance", [{ type: "uint256" }]),
] as const;

/** Flap's PoolState, in the order IFlapTaxTokenV3 declares it. */
export const POOL_STATES = ["BONDING_CURVE", "MIGRATING", "TAX_ENFORCED_ANTI_FARMER", "TAX_ENFORCED", "TAX_FREE"] as const;
export type PoolState = (typeof POOL_STATES)[number];

/** One read-only call to a contract: the return data, as the chain gave it. */
export type EthCall = (to: Address, data: Hex) => Promise<Hex>;

/**
 * What a token and its tax processor answered when asked. Every field is its own call; a field is
 * null when that call failed or made no sense, so one missing answer never hides the others and
 * nothing is filled in by guessing.
 */
export interface TokenFacts {
  supply: bigint | null;
  /** Tokens held by the dead address. */
  dead: bigint | null;
  state: PoolState | null;
  taxRate: { buy: number; sell: number } | null;
  processor: Address | null;
  /** Who is paid The Big DAM's share right now. Flap's administrators can change it after launch. */
  receiver: Address | null;
  /** The shares the tax processor works to, and Flap's own fee rate, both as the processor reports them. */
  split: { bigDamBps: number; burnBps: number; liquidityBps: number; dividendBps: number; flapFeeBps: number; paidInOkb: boolean } | null;
  /** Paid out to the receiver so far, and what is waiting to be paid. */
  sentToReceiver: bigint | null;
  waitingForReceiver: bigint | null;
  /** Added to the token's pool so far: the paired currency and the tokens. And what is waiting. */
  liquidityQuote: bigint | null;
  liquidityTokens: bigint | null;
  waitingForLiquidity: bigint | null;
}

async function ask(call: EthCall, to: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []): Promise<unknown> {
  try {
    const out = await call(to, encodeFunctionData({ abi, functionName, args } as never));
    if (!out || out === "0x") return null;
    return decodeFunctionResult({ abi, functionName, data: out } as never);
  } catch {
    return null;
  }
}
const amount = (value: unknown): bigint | null => (typeof value === "bigint" ? value : null);
const count = (value: unknown): number | null => (typeof value === "number" || typeof value === "bigint" ? Number(value) : null);
const address = (value: unknown): Address | null => (typeof value === "string" && isAddress(value) && value !== zeroAddress ? getAddress(value) : null);

/** Asks a launched token and its tax processor what they hold, whom they pay and what they have paid. */
export async function readTokenFacts(call: EthCall, token: string): Promise<TokenFacts> {
  if (!isAddress(token)) throw new LaunchError("Not an X Layer address.");
  const at = getAddress(token);
  const [supply, dead, buy, sell, state, processor] = await Promise.all([
    ask(call, at, TAX_TOKEN_ABI, "totalSupply"),
    ask(call, at, TAX_TOKEN_ABI, "balanceOf", [DEAD_ADDRESS]),
    ask(call, at, TAX_TOKEN_ABI, "buyTaxRate"),
    ask(call, at, TAX_TOKEN_ABI, "sellTaxRate"),
    ask(call, at, TAX_TOKEN_ABI, "state"),
    ask(call, at, TAX_TOKEN_ABI, "taxProcessor"),
  ]);
  const p = address(processor);
  const none = [null, null, null, null, null, null, null] as const;
  const [receiver, config, sent, waiting, lpQuote, lpTokens, lpWaiting] = p
    ? await Promise.all([
        ask(call, p, TAX_PROCESSOR_ABI, "marketAddress"),
        ask(call, p, TAX_PROCESSOR_ABI, "feeConfig"),
        ask(call, p, TAX_PROCESSOR_ABI, "totalQuoteSentToMarketing"),
        ask(call, p, TAX_PROCESSOR_ABI, "marketQuoteBalance"),
        ask(call, p, TAX_PROCESSOR_ABI, "totalQuoteAddedToLiquidity"),
        ask(call, p, TAX_PROCESSOR_ABI, "totalTokenAddedToLiquidity"),
        ask(call, p, TAX_PROCESSOR_ABI, "lpQuoteBalance"),
      ])
    : none;
  const c = config as { marketBps?: unknown; deflationBps?: unknown; lpBps?: unknown; dividendBps?: unknown; feeRate?: unknown; isWeth?: unknown } | null;
  const buyRate = count(buy);
  const sellRate = count(sell);
  const stateIndex = count(state);
  return {
    supply: amount(supply),
    dead: amount(dead),
    state: stateIndex === null ? null : (POOL_STATES[stateIndex] ?? null),
    taxRate: buyRate === null || sellRate === null ? null : { buy: buyRate, sell: sellRate },
    processor: p,
    receiver: address(receiver),
    split:
      c && count(c.marketBps) !== null && count(c.deflationBps) !== null && count(c.lpBps) !== null && count(c.dividendBps) !== null && count(c.feeRate) !== null
        ? { bigDamBps: count(c.marketBps)!, burnBps: count(c.deflationBps)!, liquidityBps: count(c.lpBps)!, dividendBps: count(c.dividendBps)!, flapFeeBps: count(c.feeRate)!, paidInOkb: c.isWeth === true }
        : null,
    sentToReceiver: amount(sent),
    waitingForReceiver: amount(waiting),
    liquidityQuote: amount(lpQuote),
    liquidityTokens: amount(lpTokens),
    waitingForLiquidity: amount(lpWaiting),
  };
}

/** True when a read found nothing at all: the chain did not answer, or there is no token at the address. */
export const factsAreEmpty = (facts: TokenFacts): boolean => Object.values(facts).every((value) => value === null);

// --- Trading on Flap's bonding curve --------------------------------------------------------
//
// From Flap's own trade documentation (flap-sh/flap-skills, trade-flap-token/references):
// the Portal reports a token's state, quotes an order net of tax and Portal fee, and swaps. A
// buy with the native coin is one call with the amount as its value; a sell needs the token's
// allowance to the Portal first. Once a token has moved to the exchange (status DEX) the Portal
// no longer trades it. Nothing here signs: these functions build what a wallet is asked to sign.

const TOKEN_STATE = {
  type: "tuple",
  components: [
    { name: "status", type: "uint8" },
    { name: "reserve", type: "uint256" },
    { name: "circulatingSupply", type: "uint256" },
    { name: "price", type: "uint256" },
    { name: "tokenVersion", type: "uint8" },
    { name: "r", type: "uint256" },
    { name: "h", type: "uint256" },
    { name: "k", type: "uint256" },
    { name: "dexSupplyThresh", type: "uint256" },
    { name: "quoteTokenAddress", type: "address" },
    { name: "nativeToQuoteSwapEnabled", type: "bool" },
    { name: "extensionID", type: "bytes32" },
    { name: "buyTaxRate", type: "uint256" },
    { name: "sellTaxRate", type: "uint256" },
    { name: "pool", type: "address" },
    { name: "progress", type: "uint256" },
    { name: "lpFeeProfile", type: "uint8" },
    { name: "dexId", type: "uint8" },
  ],
} as const;
const TRADE_EVENT = [
  { name: "ts", type: "uint256", indexed: false },
  { name: "token", type: "address", indexed: false },
  { name: "trader", type: "address", indexed: false },
  { name: "amount", type: "uint256", indexed: false },
  { name: "eth", type: "uint256", indexed: false },
  { name: "fee", type: "uint256", indexed: false },
  { name: "postPrice", type: "uint256", indexed: false },
] as const;

export const PORTAL_TRADE_ABI = [
  { type: "function", name: "getTokenV8Safe", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [TOKEN_STATE] },
  { type: "function", name: "quoteExactInput", stateMutability: "nonpayable", inputs: [{ name: "params", type: "tuple", components: [{ name: "inputToken", type: "address" }, { name: "outputToken", type: "address" }, { name: "inputAmount", type: "uint256" }] }], outputs: [{ type: "uint256" }] },
  {
    type: "function",
    name: "swapExactInput",
    stateMutability: "payable",
    inputs: [{ name: "params", type: "tuple", components: [{ name: "inputToken", type: "address" }, { name: "outputToken", type: "address" }, { name: "inputAmount", type: "uint256" }, { name: "minOutputAmount", type: "uint256" }, { name: "permitData", type: "bytes" }] }],
    outputs: [{ type: "uint256" }],
  },
  { type: "event", name: "TokenBought", inputs: TRADE_EVENT },
  { type: "event", name: "TokenSold", inputs: TRADE_EVENT },
] as const;

export const ERC20_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
] as const;

/** Flap's token status, in the order its documentation gives. */
export const CURVE_STATUSES = ["INVALID", "TRADABLE", "IN_DUEL", "KILLED", "DEX", "STAGED"] as const;
export type CurveStatus = (typeof CURVE_STATUSES)[number];

export interface CurveState {
  status: CurveStatus;
  /** The native coin held by the curve, in wei. */
  reserve: bigint;
  circulatingSupply: bigint;
  /** The circulating supply at which the token moves to the exchange. */
  dexSupplyThresh: bigint;
  buyTaxBps: number;
  sellTaxBps: number;
  /** The exchange pool, once there is one. */
  pool: Address | null;
  /** True when the token is priced in the chain's native coin (OKB on X Layer). */
  quoteIsNative: boolean;
  /** How far along the curve the token is: circulating supply over the threshold, in basis points. Computed here, so it depends on no unit of Flap's. */
  progressBps: number | null;
}

/** A token's state on Flap's curve, or null when the Portal does not know the token or could not be read. */
export async function readCurve(call: EthCall, token: string, portal: Address = FLAP_XLAYER.portal): Promise<CurveState | null> {
  if (!isAddress(token)) throw new LaunchError("Not an X Layer address.");
  const raw = (await ask(call, portal, PORTAL_TRADE_ABI, "getTokenV8Safe", [getAddress(token)])) as Record<string, unknown> | null;
  if (!raw) return null;
  const status = CURVE_STATUSES[Number(raw.status)];
  const reserve = amount(raw.reserve);
  const circulating = amount(raw.circulatingSupply);
  const threshold = amount(raw.dexSupplyThresh);
  if (!status || reserve === null || circulating === null || threshold === null) return null;
  const quote = typeof raw.quoteTokenAddress === "string" ? raw.quoteTokenAddress : "";
  return {
    status,
    reserve,
    circulatingSupply: circulating,
    dexSupplyThresh: threshold,
    buyTaxBps: Number(raw.buyTaxRate ?? 0),
    sellTaxBps: Number(raw.sellTaxRate ?? 0),
    pool: address(raw.pool),
    quoteIsNative: quote === zeroAddress,
    progressBps: status === "DEX" ? 10_000 : threshold > 0n ? Math.min(10_000, Number((circulating * 10_000n) / threshold)) : null,
  };
}

export type TradeSide = "BUY" | "SELL";

const tradePair = (side: TradeSide, token: Address) => (side === "BUY" ? { inputToken: zeroAddress, outputToken: token } : { inputToken: token, outputToken: zeroAddress });
function tradeInput(token: string, inputAmount: bigint): Address {
  if (!isAddress(token)) throw new LaunchError("Not an X Layer address.");
  if (inputAmount <= 0n) throw new LaunchError("The amount must be more than nothing.");
  return getAddress(token);
}

/** The read-only call that prices an order. The answer is already net of the token's tax and the Portal's fee. Never sent as a transaction. */
export function quoteRequest(side: TradeSide, token: string, inputAmount: bigint, portal: Address = FLAP_XLAYER.portal): { to: Address; data: Hex } {
  const at = tradeInput(token, inputAmount);
  return { to: portal, data: encodeFunctionData({ abi: PORTAL_TRADE_ABI, functionName: "quoteExactInput", args: [{ ...tradePair(side, at), inputAmount }] }) };
}
export const decodeQuote = (data: Hex): bigint => decodeFunctionResult({ abi: PORTAL_TRADE_ABI, functionName: "quoteExactInput", data });

/** The least a trader accepts: the quote less the slippage they allowed. Never zero. */
export function minOutput(expected: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 9_999) throw new LaunchError("Slippage must be between 0% and 99.99%.");
  if (expected <= 0n) throw new LaunchError("The quote is zero, so there is nothing to trade.");
  const min = (expected * BigInt(10_000 - slippageBps)) / 10_000n;
  if (min <= 0n) throw new LaunchError("The minimum received would be zero. Trade a larger amount or allow less slippage.");
  return min;
}

export interface WalletTx {
  to: Address;
  data: Hex;
  value: bigint;
}

/**
 * What a wallet signs for one order. A buy is one transaction with the amount as its value. A
 * sell is the swap, and before it an approval of exactly the amount sold when the Portal's
 * allowance is short: never more than that amount.
 */
export function tradeTransactions(input: { side: TradeSide; token: string; inputAmount: bigint; minOutputAmount: bigint; allowance?: bigint; portal?: Address }): { approve: WalletTx | null; swap: WalletTx } {
  const portal = input.portal ?? FLAP_XLAYER.portal;
  const at = tradeInput(input.token, input.inputAmount);
  if (input.minOutputAmount <= 0n) throw new LaunchError("An order needs a minimum to receive.");
  const swap: WalletTx = { to: portal, value: input.side === "BUY" ? input.inputAmount : 0n, data: encodeFunctionData({ abi: PORTAL_TRADE_ABI, functionName: "swapExactInput", args: [{ ...tradePair(input.side, at), inputAmount: input.inputAmount, minOutputAmount: input.minOutputAmount, permitData: "0x" }] }) };
  const short = input.side === "SELL" && (input.allowance ?? 0n) < input.inputAmount;
  return { approve: short ? { to: at, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [portal, input.inputAmount] }) } : null, swap };
}

export interface CurveTrade {
  side: TradeSide;
  atMs: number;
  trader: Address;
  /** Tokens bought or sold, in the token's base units. */
  tokens: bigint;
  /** The native coin paid or received, in wei, as the Portal's event states it. */
  okb: bigint;
  fee: bigint;
  txHash: string | null;
  logIndex: number | null;
}

export interface RawLog {
  address: string;
  topics: readonly Hex[] | Hex[];
  data: Hex;
  transactionHash?: string;
  logIndex?: string | number;
}

/** The trades of one token among a batch of the Portal's logs. The token is in the event's data, not its topics, so the filter is here. */
export function decodeTrades(logs: RawLog[], token: string, portal: Address = FLAP_XLAYER.portal): CurveTrade[] {
  const want = token.toLowerCase();
  const out: CurveTrade[] = [];
  for (const log of logs) {
    if (log.address.toLowerCase() !== portal.toLowerCase()) continue;
    let event: { eventName: string; args: Record<string, unknown> };
    try {
      event = decodeEventLog({ abi: PORTAL_TRADE_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] }) as never;
    } catch {
      continue;
    }
    if (event.eventName !== "TokenBought" && event.eventName !== "TokenSold") continue;
    if (String(event.args.token).toLowerCase() !== want) continue;
    out.push({ side: event.eventName === "TokenBought" ? "BUY" : "SELL", atMs: Number(event.args.ts) * 1_000, trader: getAddress(String(event.args.trader)), tokens: event.args.amount as bigint, okb: event.args.eth as bigint, fee: event.args.fee as bigint, txHash: log.transactionHash ?? null, logIndex: log.logIndex === undefined ? null : Number(log.logIndex) });
  }
  return out.sort((a, b) => a.atMs - b.atMs || (a.logIndex ?? 0) - (b.logIndex ?? 0));
}

/** topic0 of the two trade events, for a log filter. */
export const TRADE_TOPICS: readonly Hex[] = [keccak256(toBytes("TokenBought(uint256,address,address,uint256,uint256,uint256,uint256)")), keccak256(toBytes("TokenSold(uint256,address,address,uint256,uint256,uint256,uint256)"))];

export interface TaxFlow {
  /** volume × the token's tax rate. */
  tax: bigint;
  /** Flap's own fee, taken from the tax first. */
  flapFee: bigint;
  burn: bigint;
  liquidity: bigint;
  bigDam: bigint;
  /** flapFee + burn + liquidity + bigDam === tax. Always true; returned so it can be shown. */
  reconciles: boolean;
}

/** From trading volume to what each part of the DAM split receives. Flap's fee rate is an input: it is Flap's to set. */
export function simulateTax(input: { volume: bigint; taxBps: number; flapFeeBps: number }): TaxFlow {
  if (input.volume < 0n) throw new LaunchError("Volume must not be negative.");
  for (const bps of [input.taxBps, input.flapFeeBps]) if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new LaunchError("A rate must be between 0% and 100%.");
  const tax = (input.volume * BigInt(input.taxBps)) / 10_000n;
  const flapFee = (tax * BigInt(input.flapFeeBps)) / 10_000n;
  const parts = splitTax(tax - flapFee);
  return { tax, flapFee, burn: parts.burn, liquidity: parts.liquidity, bigDam: parts.bigDam, reconciles: flapFee + parts.burn + parts.liquidity + parts.bigDam === tax };
}
