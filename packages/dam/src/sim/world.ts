import { createHash } from "node:crypto";
import { BUYBACK_DEFAULTS } from "../buyback";
import type { ReplayDto, ReplayStepDto } from "../dto";
import { WSOL, encodeEvent, type DamEvent } from "../events";
import { projectLedger } from "../ledger";
import { REGIME_DEFAULTS } from "../regime";
import { POLICY_DEFAULTS, advance, recordFees, recordObservation, type DamPolicy, type RunnerCtx } from "../runner";
import { classifySplit, fullAllocation, regimeLabel, type LiquidityRegime, type SplitView } from "../split";
import { MemoryDamStore, type DamConfig } from "../store";
import { eventLine, receiptOf } from "../views";
import { SIM_AMM_PROGRAM, SIM_TOKEN_PROGRAM, SimChain, type LockBehaviour, type SimMarket } from "./chain";

/**
 * The fixed test data of the local demo, and the things a visitor can do in it. Every event is
 * produced by the real runner against the simulation adapter; nothing is hand-written into the
 * books except a legacy coin's historical Igloo blocks, which is how they enter in production
 * too (read-only, from the existing tables).
 */

export const SOL = 1_000_000_000n;
const MIN = 60_000;
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** A stable address-shaped id for a simulated account. Starts with "Sim" so it can never be mistaken for a real one. */
export function simAddress(label: string): string {
  const hash = createHash("sha256").update(label).digest();
  let n = BigInt(`0x${hash.toString("hex")}`);
  let out = "";
  while (out.length < 40) {
    out += B58[Number(n % 58n)];
    n /= 58n;
  }
  return `Sim${out}`;
}

export const simPolicy = (overrides: Partial<DamPolicy> = {}): DamPolicy => ({
  ...POLICY_DEFAULTS,
  executionEnabled: true,
  expectedPool: { allowedPrograms: [SIM_AMM_PROGRAM], allowedTokenPrograms: [SIM_TOKEN_PROGRAM] },
  ...overrides,
});

export type Scenario = "NORMAL" | "LOW" | "HIGH" | "EXTREME" | "WAITING_FOR_POOL";
export const SCENARIOS: readonly Scenario[] = ["LOW", "NORMAL", "HIGH", "EXTREME", "WAITING_FOR_POOL"];
/** The market condition a scenario's measurements lead to. */
export const regimeOfScenario = (scenario: Scenario): LiquidityRegime => (scenario === "LOW" ? "LOW" : scenario === "HIGH" ? "HIGH" : scenario === "EXTREME" ? "EXTREME_VOLATILITY" : "NORMAL");

/** Reference price of every simulated token: 1 SOL buys 1,000,000 whole tokens (6 decimals). */
const REFERENCE = { quote: SOL, base: 1_000_000n * 1_000_000n };

/** The measurement script of the worked low-liquidity example, for a 4 SOL order, in parts per million. */
export const LOW_TAPE_PPM = [2_900, 4_200, 2_700, 3_300, 4_600, 3_100, 2_800];
/** A deep pool: a 4 SOL order moves the price about 0.03%. */
export const NORMAL_TAPE_PPM = [300, 320, 290, 310, 300, 330, 300];
/** A very deep pool: a 4 SOL order moves the price about 0.006%. */
export const HIGH_TAPE_PPM = [60, 70, 55, 65, 60, 70, 60];
/** What a measurement reports as volatility: calm in three scenarios, 8.5% in the extreme one. */
export const CALM_VOLATILITY_PPM = 8_000;
export const EXTREME_VOLATILITY_PPM = 85_000;

function market(mint: string, scenario: Scenario, lock: LockBehaviour = "BURN", feeBps = 0): SimMarket {
  const quote = scenario === "LOW" ? 1_375n * SOL : scenario === "HIGH" ? 66_000n * SOL : 13_000n * SOL;
  return {
    mint,
    quoteMint: WSOL,
    decimals: 6,
    quoteDecimals: 9,
    venue: scenario === "WAITING_FOR_POOL" ? "CURVE" : "POOL",
    pool: simAddress(`pool:${mint}`),
    reserves: { quote, base: (quote * REFERENCE.base) / REFERENCE.quote, feeBps, lpSupply: 1_000_000_000_000n },
    tapePpm: scenario === "LOW" ? LOW_TAPE_PPM : scenario === "HIGH" ? HIGH_TAPE_PPM : scenario === "NORMAL" || scenario === "EXTREME" ? NORMAL_TAPE_PPM : undefined,
    volatilityPpm: scenario === "EXTREME" ? EXTREME_VOLATILITY_PPM : CALM_VOLATILITY_PPM,
    tapeOrder: 4n * SOL,
    referencePrice: REFERENCE,
    lock,
    tokenAccountOpen: false,
  };
}

const locked8020 = (vault: string, big: string): SplitView => classifySplit({ shareholders: [{ address: vault, shareBps: 8_000 }, { address: big, shareBps: 2_000 }], final: true, ownVault: vault, bigDamVault: big, isMainToken: false });

export interface TokenSpec {
  label: string;
  name: string;
  symbol: string;
  createdAtMs: number;
  stage?: DamConfig["stage"];
  split?: SplitView;
  engine?: DamConfig["engine"];
  isBigDam?: boolean;
  launchKey?: string | null;
}

export function configFor(spec: TokenSpec, bigVault: string): DamConfig {
  const mint = simAddress(`mint:${spec.label}`);
  const vault = simAddress(`vault:${spec.label}`);
  return {
    mint,
    name: spec.name,
    symbol: spec.symbol,
    logoUri: null,
    decimals: 6,
    supply: 1_000_000_000n * 1_000_000n,
    creator: simAddress(`creator:${spec.label}`),
    vault,
    quoteMint: WSOL,
    quoteSymbol: "SOL",
    quoteDecimals: 9,
    network: "simulation",
    simulated: true,
    isBigDam: spec.isBigDam ?? false,
    stage: spec.stage ?? "ACTIVE",
    engine: spec.engine ?? "DAM",
    split: spec.split ?? (spec.isBigDam ? classifySplit({ shareholders: [{ address: vault, shareBps: 10_000 }], final: true, ownVault: vault, bigDamVault: vault, isMainToken: true }) : locked8020(vault, bigVault)),
    pool: null,
    paused: false,
    pauseReason: null,
    listed: true,
    createdAtMs: spec.createdAtMs,
    launchKey: spec.launchKey ?? null,
  };
}

export interface World {
  store: MemoryDamStore;
  chain: SimChain;
  policy: DamPolicy;
  bigMint: string;
  bigVault: string;
  ctx: RunnerCtx;
}

/**
 * Runs a dam until it has nothing more to do right now, moving the scripted market one
 * measurement forward (and the clock by `stepMs`) each time it stops to wait.
 */
export async function runToQuiet(world: World, mint: string, stepMs = MIN + 1_000, maxRounds = 24): Promise<string[]> {
  const did: string[] = [];
  for (let round = 0; round < maxRounds; round++) {
    const report = await advance(world.ctx, mint);
    did.push(...report.steps);
    const codes = report.waiting.map((w) => w.code);
    const retry = codes.some((c) => c === "SPACING" || c === "IMPACT_TOO_HIGH" || c === "PRICE_ABOVE_REFERENCE" || c === "OUTCOME_UNKNOWN");
    if (!retry) break;
    world.chain.advanceTime(stepMs);
    if (!world.chain.tick(mint) && !codes.includes("SPACING") && !codes.includes("OUTCOME_UNKNOWN")) break;
  }
  const config = await world.store.getConfig(mint);
  const pool = await world.chain.pool(mint);
  if (config && pool && config.pool !== pool.identity.address) await world.store.commit({ config: { ...config, pool: pool.identity.address } });
  return did;
}

/** Three spaced measurements of the reference order, taken from the market as it is. */
export async function measure(world: World, mint: string, count = 3): Promise<void> {
  for (let i = 0; i < count; i++) {
    const pool = await world.chain.pool(mint);
    if (!pool) return;
    const quote = await world.chain.quoteBuy(mint, world.policy.regime.referenceOrder);
    await recordObservation(world.ctx, { mint, pool: pool.identity.address, order: world.policy.regime.referenceOrder, impactPpm: quote?.impactPpm ?? null, source: "sim-quote", volatilityPpm: world.chain.markets.get(mint)?.volatilityPpm ?? null });
    world.chain.advanceTime(MIN + 1_000);
  }
}

/** Creator fees arrive whole in the test data and are divided once: own share to the dam, the rest to The Big DAM. */
export async function payFees(world: World, mint: string, amount: bigint, id: string): Promise<void> {
  await recordFees(world.ctx, { mint, key: `sim-${id}`, amount, source: "UNDIVIDED", bigDamMint: mint === world.bigMint ? null : world.bigMint });
}

export function emptyWorld(startMs: number, policy: DamPolicy = simPolicy()): World {
  const store = new MemoryDamStore();
  const chain = new SimChain(startMs);
  const bigVault = simAddress("vault:big");
  const bigMint = simAddress("mint:big");
  return { store, chain, policy, bigMint, bigVault, ctx: { store, chain, policy, owner: "sim-worker" } };
}

export async function addToken(world: World, spec: TokenSpec, scenario: Scenario, lock: LockBehaviour = "BURN", feeBps = 25): Promise<DamConfig> {
  const config = configFor(spec, world.bigVault);
  await world.store.commit({ config });
  world.chain.addMarket(market(config.mint, scenario, lock, feeBps));
  world.chain.tick(config.mint);
  return config;
}

/* ─────────────── The demo world ─────────────── */

/**
 * Builds the demo's starting data. Amounts and order are fixed; times are placed relative to
 * `nowMs` so that "this week" in The Race always has something in it.
 */
export async function buildWorld(nowMs: number): Promise<World> {
  const day = 24 * 60 * MIN;
  const world = emptyWorld(nowMs - 21 * day);
  const at = (ms: number) => world.chain.setTime(Math.max(world.chain.nowMs() + 1, ms));
  const weekStart = (() => {
    const d = new Date(nowMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  })();
  /** A moment inside this week and not in the future: `f` runs from 0 (Monday 00:00 UTC) to 1 (now). */
  const thisWeek = (f: number) => weekStart + Math.floor(Math.max(0, nowMs - weekStart - 30 * MIN) * f);

  const big = await addToken(world, { label: "big", name: "Main Token (test data)", symbol: "MAIN", createdAtMs: nowMs - 40 * day, isBigDam: true }, "NORMAL");
  if (big.mint !== world.bigMint) throw new Error("Big DAM mint mismatch");

  // Timber: a healthy dam, seven cycles, normal liquidity.
  at(nowMs - 20 * day);
  const timber = await addToken(world, { label: "timber", name: "Timber", symbol: "TMBR", createdAtMs: world.chain.nowMs() }, "NORMAL");
  for (const [i, when, amount] of [
    [1, nowMs - 19 * day, 60n * SOL],
    [2, nowMs - 16 * day, 85n * SOL],
    [3, nowMs - 13 * day, 42n * SOL],
    [4, nowMs - 11 * day, 70n * SOL],
    [5, nowMs - 9 * day, 55n * SOL],
    [6, nowMs - 8 * day, 90n * SOL],
    [7, thisWeek(0.35), 100n * SOL],
  ] as const) {
    at(when);
    await measure(world, timber.mint);
    await payFees(world, timber.mint, amount, `timber-${i}`);
    await runToQuiet(world, timber.mint);
  }

  // Low Tide: the worked low-liquidity example. 100 SOL in: 20 to The Big DAM, 20 buyback in five 4 SOL orders, 52 liquidity, 8 Reservoir.
  at(nowMs - 6 * day);
  const tide = await addToken(world, { label: "tide", name: "Low Tide", symbol: "TIDE", createdAtMs: world.chain.nowMs() }, "LOW");
  at(thisWeek(0.55));
  await measure(world, tide.mint);
  await payFees(world, tide.mint, 100n * SOL, "tide-1");
  await runToQuiet(world, tide.mint);

  // Sapling: still on the bonding curve. Buybacks run; the liquidity budget waits for a pool.
  at(nowMs - 3 * day);
  const sapling = await addToken(world, { label: "sapling", name: "Sapling", symbol: "SAP", createdAtMs: world.chain.nowMs() }, "WAITING_FOR_POOL");
  at(thisWeek(0.7));
  await payFees(world, sapling.mint, 12n * SOL, "sapling-1");
  await runToQuiet(world, sapling.mint);

  // Two different tokens that share a ticker. Their books never touch.
  at(nowMs - 5 * day);
  const logA = await addToken(world, { label: "log-a", name: "Log", symbol: "LOG", createdAtMs: world.chain.nowMs() }, "NORMAL");
  const logB = await addToken(world, { label: "log-b", name: "Logjam", symbol: "LOG", createdAtMs: world.chain.nowMs() + 1 }, "NORMAL");
  at(thisWeek(0.8));
  await measure(world, logA.mint);
  await payFees(world, logA.mint, 30n * SOL, "log-a-1");
  await runToQuiet(world, logA.mint);
  at(thisWeek(0.85));
  await measure(world, logB.mint);
  await payFees(world, logB.mint, 44n * SOL, "log-b-1");
  await runToQuiet(world, logB.mint);

  // Driftwood: the token exists, the fee setup was never finished. It can be resumed; no second token is made.
  at(nowMs - 2 * day);
  const driftVault = simAddress("vault:drift");
  await addToken(world, { label: "drift", name: "Driftwood", symbol: "DRIFT", createdAtMs: world.chain.nowMs(), stage: "FEE_SETUP_INCOMPLETE", launchKey: "seed-drift", split: classifySplit({ shareholders: [{ address: driftVault, shareBps: 8_000 }, { address: world.bigVault, shareBps: 2_000 }], final: false, ownVault: driftVault, bigDamVault: world.bigVault, isMainToken: false }) }, "WAITING_FOR_POOL");

  // Old Frost: a coin from before DAM with a final 70/30 split and Igloo blocks. Shown as it is.
  at(nowMs - 30 * day);
  const frostVault = simAddress("vault:frost");
  const frost = await addToken(world, { label: "frost", name: "Old Frost", symbol: "FROST", createdAtMs: world.chain.nowMs(), engine: "IGLOO_LEGACY", split: classifySplit({ shareholders: [{ address: frostVault, shareBps: 7_000 }, { address: world.bigVault, shareBps: 3_000 }], final: true, ownVault: frostVault, bigDamVault: world.bigVault, isMainToken: false }) }, "WAITING_FOR_POOL");
  const legacy: DamEvent[] = [];
  const blocks: Array<[number, bigint, bigint, "SEAL" | "FRACTURE"]> = [
    [1, 7n * SOL, 6_900_000n * 1_000_000n, "SEAL"],
    [2, 5n * SOL, 5_300_000n * 1_000_000n, "FRACTURE"],
    [3, 9n * SOL, 8_100_000n * 1_000_000n, "SEAL"],
  ];
  const base = { mint: frost.mint, network: "simulation" as const, simulated: true, quoteMint: WSOL };
  let lockedTokens = 0n;
  blocks.forEach(([number, spent, tokens, decision], i) => {
    const atMs = nowMs - (28 - i * 6) * day;
    const burned = decision === "SEAL" ? lockedTokens + tokens : tokens / 2n;
    lockedTokens = decision === "SEAL" ? 0n : lockedTokens + tokens - burned;
    legacy.push({ ...base, kind: "FEES_RECEIVED", key: `fee:sim-frost-${number}`, atMs: atMs - MIN, proof: { signature: null, program: null, simRef: `sim-frost-fee-${number}` }, amount: spent + 20_000n, source: "PUMP_DISTRIBUTED", gross: spent + 20_000n, bigDam: 0n });
    legacy.push({ ...base, kind: "LEGACY_BLOCK", key: `legacy:${frost.mint}:${number}`, atMs, proof: { signature: null, program: null, simRef: `sim-frost-block-${number}` }, number, spent, tokens, burned, decision, burnSignature: null, costs: 20_000n });
  });
  await world.store.commit({ events: legacy });

  // Hollow Reed: a fee configuration that pays an address nobody can identify.
  at(nowMs - 4 * day);
  await addToken(world, { label: "reed", name: "Hollow Reed", symbol: "REED", createdAtMs: world.chain.nowMs(), split: classifySplit({ shareholders: null, final: false, ownVault: simAddress("vault:reed"), bigDamVault: world.bigVault, isMainToken: false }) }, "WAITING_FOR_POOL");

  // The Big DAM uses what it received the way any dam does.
  at(thisWeek(0.9));
  await measure(world, world.bigMint);
  await runToQuiet(world, world.bigMint);
  world.chain.setTime(Math.max(world.chain.nowMs() + 1, nowMs));
  return world;
}

/* ─────────────── What a visitor can do in the demo ─────────────── */

export interface LaunchInput {
  /** Identity of this launch attempt. Starting again with the same key returns the same token. */
  launchKey: string;
  name: string;
  symbol: string;
}

/** Creates a simulated token. Stops after creation: the fee setup is a separate step that can be resumed. */
export async function simulateLaunch(world: World, input: LaunchInput): Promise<{ config: DamConfig; created: boolean }> {
  const existing = (await world.store.listConfigs()).find((c) => c.launchKey === input.launchKey);
  if (existing) return { config: existing, created: false };
  const label = `launch:${input.launchKey}`;
  const vault = simAddress(`vault:${label}`);
  const config = configFor(
    { label, name: input.name, symbol: input.symbol, createdAtMs: world.chain.nowMs(), stage: "TOKEN_CREATED", launchKey: input.launchKey, split: classifySplit({ shareholders: [{ address: simAddress(`creator:${label}`), shareBps: 10_000 }], final: false, ownVault: vault, bigDamVault: world.bigVault, isMainToken: false }) },
    world.bigVault,
  );
  await world.store.commit({ config });
  world.chain.addMarket(market(config.mint, "NORMAL", "BURN", 25));
  world.chain.tick(config.mint);
  return { config, created: true };
}

/** Moves a simulated launch one step on: write the 80/20 configuration, then make it final. */
export async function continueLaunch(world: World, mint: string): Promise<DamConfig> {
  const config = await world.store.getConfig(mint);
  if (!config || !config.simulated) throw new Error("Not a simulated token");
  if (config.stage === "ACTIVE") return config;
  const shareholders = [{ address: config.vault!, shareBps: 8_000 }, { address: world.bigVault, shareBps: 2_000 }];
  const final = config.stage === "FEE_SETUP_INCOMPLETE";
  const next: DamConfig = { ...config, stage: final ? "ACTIVE" : "FEE_SETUP_INCOMPLETE", split: classifySplit({ shareholders, final, ownVault: config.vault, bigDamVault: world.bigVault, isMainToken: false }) };
  await world.store.commit({ config: next });
  return next;
}

/** Demo only: put a simulated token's market into one of the scenarios by hand. */
export async function setScenario(world: World, mint: string, scenario: Scenario): Promise<void> {
  const config = await world.store.getConfig(mint);
  if (!config || !config.simulated) throw new Error("Not a simulated token");
  const current = world.chain.markets.get(mint);
  world.chain.addMarket({ ...market(mint, scenario, current?.lock ?? "BURN", current?.reserves.feeBps ?? 25), tokenAccountOpen: current?.tokenAccountOpen ?? false });
  world.chain.tick(mint);
}

/** Demo only: creator fees arrive for a simulated token and its dam does what it does. */
export async function simulateFees(world: World, mint: string, amount: bigint, id: string): Promise<string[]> {
  const config = await world.store.getConfig(mint);
  if (!config || !config.simulated) throw new Error("Not a simulated token");
  if (config.stage !== "ACTIVE") throw new Error("The dam is not active yet");
  await measure(world, mint);
  await payFees(world, mint, amount, id);
  return runToQuiet(world, mint);
}

/* ─────────────── Replay build ─────────────── */

/**
 * One complete cycle from fee to receipt, on fixed data and a fixed clock, in a world of its
 * own. It reads and writes nothing outside itself, so replaying never changes any dam's books,
 * and every replay produces the same events: `fingerprint` is their hash.
 */
export async function replayBuild(scenario: Scenario, fees: bigint = 100n * SOL): Promise<ReplayDto> {
  const start = Date.UTC(2027, 0, 4, 12, 0, 0);
  // The worked example states its costs: none. Trading fee, network fee and rent are all zero here.
  const policy = simPolicy({ buyback: { ...BUYBACK_DEFAULTS, fixedCostPerOrder: 0n, accountCost: 0n }, regime: REGIME_DEFAULTS });
  const world = emptyWorld(start, policy);
  world.chain.networkFee = 0n;
  world.chain.accountRent = 0n;
  await addToken(world, { label: "big", name: "Main Token (test data)", symbol: "MAIN", createdAtMs: start, isBigDam: true }, "NORMAL", "BURN", 0);
  const names: Record<Scenario, [string, string]> = { LOW: ["Low Tide", "TIDE"], NORMAL: ["Timber", "TMBR"], HIGH: ["Deep Water", "DEEP"], EXTREME: ["White Water", "WILD"], WAITING_FOR_POOL: ["Sapling", "SAP"] };
  const token = await addToken(world, { label: `replay-${scenario}`, name: names[scenario][0], symbol: names[scenario][1], createdAtMs: start }, scenario, "BURN", 0);
  await measure(world, token.mint);
  await payFees(world, token.mint, fees, `replay-${scenario}`);
  await runToQuiet(world, token.mint);

  const config = (await world.store.getConfig(token.mint))!;
  const events = (await world.store.events(token.mint)).filter((e) => e.kind !== "IMPACT_OBSERVED");
  const steps: ReplayStepDto[] = events.map((event, index) => {
    const ledger = projectLedger(token.mint, events.slice(0, index + 1));
    const line = eventLine(event);
    return {
      index,
      event: line,
      receipt: receiptOf(config, events, line.id, world.bigMint)!,
      after: { received: ledger.received.toString(), buybackSpent: ledger.buyback.spent.toString(), liquidityDeposited: ledger.liquidity.depositedQuote.toString(), reservoir: ledger.reservoir.toString(), sections: ledger.sections.length, tokensBought: ledger.tokens.bought.toString(), tokensBurned: ledger.tokens.burned.toString() },
    };
  });
  const regime = regimeOfScenario(scenario);
  const a = fullAllocation(fees, regime);
  const market: Record<Scenario, string> = {
    LOW: "Measured price impact of a 4 SOL order, one measurement per minute: 0.29%, 0.42%, 0.27%, 0.33%, 0.46%, 0.31%, 0.28%. Limit: 0.35%.",
    NORMAL: "A deep pool: the whole buyback budget is inside the 0.35% limit as one order.",
    HIGH: "A very deep pool: a 4 SOL order moves the price about 0.006%, under the 0.01% line for high liquidity, three measurements in a row.",
    EXTREME: "Volatility measured at 8.5%, three measurements in a row, above the 5% line. That overrides the liquidity level: most of the dam's share goes to the Reservoir.",
    WAITING_FOR_POOL: "The token is still on its bonding curve. There is no pool to deposit into, so the liquidity budget waits.",
  };
  return {
    scenario,
    title: scenario === "WAITING_FOR_POOL" ? "Waiting for pool" : regimeLabel(regime),
    assumptions: [`Fixed test data. ${fees / SOL} SOL of creator fees arrive whole and are divided once.`, "This example charges no trading fee, no network fee and no rent, so the figures are exact.", market[scenario]],
    allocation: { gross: fees.toString(), bigDam: a.bigDam.toString(), own: a.own.toString(), buyback: a.buyback.toString(), liquidity: a.liquidity.toString(), reservoir: a.reservoir.toString() },
    steps,
    fingerprint: createHash("sha256").update(events.map(encodeEvent).join("\n")).digest("hex").slice(0, 16),
  };
}
