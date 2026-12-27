import { projectBuy, type PoolReserves } from "../amm";
import type { BuyQuote } from "../buyback";
import type { PoolIdentity } from "../liquidity";
import type { ChainIntent, DamChain, Effects, Outcome } from "../runner";

/**
 * The deterministic local adapter: the same interface the runner uses against a real chain,
 * backed by fixed test data and a constant-product pool model. It has no keys and no network;
 * its "signatures" are labels that start with "sim:" and are never shown as transaction links.
 * Fault switches reproduce a lost broadcast, an RPC timeout after landing, a failed transaction
 * and the different ways a lock can turn out.
 */

export const SIM_AMM_PROGRAM = "sim-amm";
export const SIM_CURVE_PROGRAM = "sim-curve";
export const SIM_TOKEN_PROGRAM = "sim-token";
export const SIM_NETWORK_FEE = 5_000n;
export const SIM_ACCOUNT_RENT = 2_039_280n;

export type LockBehaviour = "BURN" | "FAIL" | "TIMED" | "UNVERIFIED";

export interface SimMarket {
  mint: string;
  quoteMint: string;
  decimals: number;
  quoteDecimals: number;
  /** CURVE: trades on the bonding curve, no pool to deposit into. POOL: migrated. NONE: nowhere to buy. */
  venue: "CURVE" | "POOL" | "NONE";
  pool: string;
  reserves: PoolReserves;
  /**
   * Optional script: at tick i the pool's depth is reset so that `tapeOrder` has exactly this
   * price impact, at the reference price (as if arbitrage had restored it). Used by the
   * fixed examples; without it the pool only moves when the dam trades.
   */
  tapePpm?: number[];
  tapeOrder?: bigint;
  referencePrice?: { quote: bigint; base: bigint };
  lock: LockBehaviour;
  /** Whether the dam's token account exists (the first purchase pays its rent). */
  tokenAccountOpen: boolean;
  /** When false, quotes report a failed simulation. */
  simulationOk?: boolean;
  /** What a measurement of this market reports as volatility, in parts per million. Null: the measurement fails. */
  volatilityPpm?: number | null;
}

interface SimTx {
  key: string;
  signature: string;
  intent: ChainIntent;
  expiresAtMs: number;
  state: "SIGNED" | "LANDED" | "FAILED";
  atMs: number;
  effects: Effects | null;
  error: string | null;
}

export interface SimFaults {
  /** Broadcasts of transactions whose key contains one of these are lost: signed, never landed. */
  lose: string[];
  /** These land, and then the broadcast call throws as an RPC timeout would. */
  timeoutAfterLanding: string[];
  /** These fail on chain and pay their network fee. */
  fail: string[];
}

export class SimChain implements DamChain {
  readonly network = "simulation" as const;
  readonly simulated = true;
  readonly markets = new Map<string, SimMarket>();
  readonly faults: SimFaults = { lose: [], timeoutAfterLanding: [], fail: [] };
  private readonly byKey = new Map<string, SimTx>();
  private readonly bySignature = new Map<string, SimTx>();
  private tickIndex = new Map<string, number>();
  /** How old a quote is when it is handed out. Raise it to test stale-quote handling. */
  quoteAgeMs = 0;
  /** What every transaction pays, and the rent of the dam's first token account. Zero in the worked example, which says so. */
  networkFee = SIM_NETWORK_FEE;
  accountRent = SIM_ACCOUNT_RENT;

  constructor(private clockMs: number) {}

  nowMs(): number {
    return this.clockMs;
  }
  setTime(ms: number): void {
    this.clockMs = ms;
  }
  advanceTime(ms: number): void {
    this.clockMs += ms;
  }

  addMarket(market: SimMarket): void {
    this.markets.set(market.mint, structuredClone(market));
    this.tickIndex.set(market.mint, -1);
  }

  /** Moves a scripted market to its next measurement. Returns false when the script has ended. */
  tick(mint: string): boolean {
    const market = this.need(mint);
    if (!market.tapePpm || !market.tapeOrder || !market.referencePrice) return false;
    const i = (this.tickIndex.get(mint) ?? -1) + 1;
    const ppm = market.tapePpm[i];
    if (ppm === undefined) return false;
    this.tickIndex.set(mint, i);
    const fee = (market.tapeOrder * BigInt(market.reserves.feeBps) + 9_999n) / 10_000n;
    const net = market.tapeOrder - fee;
    // impact = net / (quote + net)  =>  quote = net × (10^6 - ppm) / ppm, rounded up so the impact never exceeds the script.
    const quote = (net * BigInt(1_000_000 - ppm) + BigInt(ppm) - 1n) / BigInt(ppm);
    const base = (quote * market.referencePrice.base) / market.referencePrice.quote;
    // The LP supply scales with the pool so that earlier deposits keep their share.
    const lpSupply = market.reserves.quote === 0n ? market.reserves.lpSupply : (market.reserves.lpSupply * quote) / market.reserves.quote;
    market.reserves = { ...market.reserves, quote, base, lpSupply: lpSupply > 0n ? lpSupply : 1n };
    return true;
  }

  currentTick(mint: string): number {
    return this.tickIndex.get(mint) ?? -1;
  }

  private need(mint: string): SimMarket {
    const market = this.markets.get(mint);
    if (!market) throw new Error(`No simulated market for ${mint}`);
    return market;
  }

  async pool(mint: string): Promise<{ identity: PoolIdentity; reserves: PoolReserves } | null> {
    const m = this.markets.get(mint);
    if (!m || m.venue !== "POOL") return null;
    return {
      identity: { address: m.pool, program: SIM_AMM_PROGRAM, baseMint: m.mint, quoteMint: m.quoteMint, baseDecimals: m.decimals, quoteDecimals: m.quoteDecimals, baseTokenProgram: SIM_TOKEN_PROGRAM, quoteTokenProgram: SIM_TOKEN_PROGRAM, baseVaultOwner: m.pool, quoteVaultOwner: m.pool, lpMint: `${m.pool}-lp` },
      reserves: { ...m.reserves },
    };
  }

  async quoteBuy(mint: string, order: bigint): Promise<BuyQuote | null> {
    const m = this.markets.get(mint);
    if (!m || m.venue === "NONE" || order <= 0n) return null;
    const fill = projectBuy(m.reserves, order);
    return { pool: m.pool, input: order, expectedOut: fill.out, impactPpm: fill.impactPpm, tradeFee: fill.tradeFee, mid: { quote: m.reserves.quote, base: m.reserves.base }, fetchedAtMs: this.clockMs - this.quoteAgeMs, simulationOk: m.simulationOk !== false };
  }

  async prepare(intent: ChainIntent, key: string): Promise<{ signature: string; expiresAtMs: number }> {
    const existing = this.byKey.get(key);
    if (existing && existing.state === "SIGNED" && existing.expiresAtMs > this.clockMs) return { signature: existing.signature, expiresAtMs: existing.expiresAtMs };
    const tx: SimTx = { key, signature: `sim:${key}`, intent, expiresAtMs: this.clockMs + 90_000, state: "SIGNED", atMs: this.clockMs, effects: null, error: null };
    this.byKey.set(key, tx);
    this.bySignature.set(tx.signature, tx);
    return { signature: tx.signature, expiresAtMs: tx.expiresAtMs };
  }

  async broadcast(signature: string): Promise<void> {
    const tx = this.bySignature.get(signature);
    if (!tx) throw new Error("Unknown signature");
    if (tx.state !== "SIGNED") return; // Already landed: a second send of the same transaction changes nothing.
    if (this.faults.lose.some((f) => tx.key.includes(f))) return;
    if (tx.expiresAtMs <= this.clockMs) return;
    this.land(tx);
    if (this.faults.timeoutAfterLanding.some((f) => tx.key.includes(f))) throw new Error("RPC timeout");
  }

  async outcome(signature: string): Promise<Outcome> {
    const tx = this.bySignature.get(signature);
    if (!tx || tx.state === "SIGNED") return { status: "NOT_FOUND" };
    if (tx.state === "FAILED") return { status: "FAILED", atMs: tx.atMs, networkFee: this.networkFee, error: tx.error ?? "failed" };
    return { status: "FINALIZED", atMs: tx.atMs, effects: tx.effects! };
  }

  /** The markets and where their scripts are, for the demo's file. Transactions in flight are not kept: the demo always runs a dam until it is quiet. */
  snapshot(): { clockMs: number; markets: SimMarket[]; ticks: Array<[string, number]> } {
    return { clockMs: this.clockMs, markets: [...this.markets.values()].map((m) => structuredClone(m)), ticks: [...this.tickIndex.entries()] };
  }

  restore(snapshot: ReturnType<SimChain["snapshot"]>): void {
    this.clockMs = snapshot.clockMs;
    this.markets.clear();
    for (const m of snapshot.markets) this.markets.set(m.mint, structuredClone(m));
    this.tickIndex = new Map(snapshot.ticks);
  }

  /** How many transactions of a kind have landed for a mint. Tests use it to prove nothing ran twice. */
  landed(mint: string, kind: ChainIntent["kind"]): number {
    return [...this.byKey.values()].filter((t) => t.state === "LANDED" && t.intent.mint === mint && t.intent.kind === kind).length;
  }

  private fail(tx: SimTx, error: string): void {
    tx.state = "FAILED";
    tx.error = error;
    tx.atMs = this.clockMs;
  }

  private land(tx: SimTx): void {
    const intent = tx.intent;
    const m = this.need(intent.mint);
    if (this.faults.fail.some((f) => tx.key.includes(f))) return this.fail(tx, "Simulated on-chain failure");
    const fx: Effects = { quote: 0n, base: 0n, lp: 0n, networkFee: this.networkFee, rent: 0n, program: m.venue === "POOL" ? SIM_AMM_PROGRAM : SIM_CURVE_PROGRAM };
    if (intent.kind === "BUY" || intent.kind === "LP_SWAP") {
      const input = intent.kind === "BUY" ? intent.order : intent.quoteIn;
      if (m.venue === "NONE" || (intent.kind === "LP_SWAP" && m.venue !== "POOL")) return this.fail(tx, "No market");
      const fill = projectBuy(m.reserves, input);
      if (fill.out < intent.minOut) return this.fail(tx, "Received less than the enforced minimum");
      m.reserves = fill.after;
      fx.quote = -input;
      fx.base = fill.out;
      if (!m.tokenAccountOpen) {
        fx.rent = this.accountRent;
        m.tokenAccountOpen = true;
      }
    } else if (intent.kind === "BURN") {
      fx.base = -intent.amount;
      fx.program = SIM_TOKEN_PROGRAM;
    } else if (intent.kind === "LP_DEPOSIT") {
      if (m.venue !== "POOL") return this.fail(tx, "No pool");
      const r = m.reserves;
      const baseIn = (intent.lpOut * r.base + r.lpSupply - 1n) / r.lpSupply;
      const quoteIn = (intent.lpOut * r.quote + r.lpSupply - 1n) / r.lpSupply;
      if (baseIn > intent.maxBaseIn || quoteIn > intent.maxQuoteIn) return this.fail(tx, "The deposit needs more than the maximum allowed");
      m.reserves = { ...r, base: r.base + baseIn, quote: r.quote + quoteIn, lpSupply: r.lpSupply + intent.lpOut };
      fx.base = -baseIn;
      fx.quote = -quoteIn;
      fx.lp = intent.lpOut;
    } else if (intent.kind === "LP_LOCK") {
      if (m.lock === "FAIL") return this.fail(tx, "The lock transaction failed");
      fx.lp = -intent.lpAmount;
      fx.program = m.lock === "BURN" ? SIM_TOKEN_PROGRAM : "sim-locker";
      fx.lock =
        m.lock === "BURN"
          ? { method: "LP_BURN", lpAmount: intent.lpAmount, finalized: true, withdrawAuthority: null, recoveryAuthority: null, unlocksAtMs: null, lpMintAuthorityIsPool: true }
          : m.lock === "TIMED"
            ? { method: "LOCK_PROGRAM_TIMED", lpAmount: intent.lpAmount, finalized: true, withdrawAuthority: "sim-owner", recoveryAuthority: null, unlocksAtMs: this.clockMs + 180 * 24 * 60 * 60_000, lpMintAuthorityIsPool: true }
            : { method: "UNKNOWN", lpAmount: intent.lpAmount, finalized: true, withdrawAuthority: "sim-owner", recoveryAuthority: null, unlocksAtMs: null, lpMintAuthorityIsPool: true };
    }
    tx.state = "LANDED";
    tx.atMs = this.clockMs;
    tx.effects = fx;
  }
}
