import type { DamEvent, DamNetwork } from "./events";
import type { SplitView } from "./split";

/**
 * Persistence for dams. Two implementations exist: the in-memory one below (tests, and the
 * local demo, which can also write it to a JSON file) and a PostgreSQL one in
 * `@holderflow/engine`. Both pass the same contract tests.
 *
 * `commit` is the only way to change anything, and it is all-or-nothing: the events of one step
 * are appended together with the job transition that produced them, so a crash never leaves a
 * confirmed event without its job having moved on, or the other way round.
 */

export type LaunchStage =
  /** The mint exists. Nothing else is set up. */
  | "TOKEN_CREATED"
  /** The fee configuration exists but is not final. */
  | "FEE_SETUP_INCOMPLETE"
  /** Fees are final and flowing to the dam. */
  | "ACTIVE";

export interface DamConfig {
  mint: string;
  name: string | null;
  symbol: string | null;
  logoUri: string | null;
  decimals: number;
  /** Supply at registration, base units. */
  supply: bigint;
  creator: string;
  /** The dam's own address (its vault). Null until it exists. */
  vault: string | null;
  quoteMint: string;
  quoteSymbol: string;
  quoteDecimals: number;
  network: DamNetwork;
  simulated: boolean;
  /** True for the main token, whose dam is The Big DAM. */
  isBigDam: boolean;
  stage: LaunchStage;
  /**
   * DAM: run by the cycle runner in this package. IGLOO_LEGACY: a coin from before DAM whose
   * vault is still run by the Igloo round runner; shown read-only, never advanced from here.
   */
  engine: "DAM" | "IGLOO_LEGACY";
  split: SplitView;
  /** The verified pool, once one exists. */
  pool: string | null;
  paused: boolean;
  pauseReason: string | null;
  /** False when the owner has taken the token out of public lists. */
  listed: boolean;
  createdAtMs: number;
  /** Key of the launch attempt that created it: resuming a launch never creates a second token. */
  launchKey: string | null;
}

export type JobKind = "BUYBACK_ORDER" | "LP";

export type BuyState = "PLANNED" | "BUY_SUBMITTED" | "BOUGHT" | "BURN_SUBMITTED" | "DONE" | "CANCELLED";
export type LpState = "PLANNED" | "SWAP_SUBMITTED" | "SWAPPED" | "DEPOSIT_SUBMITTED" | "DEPOSITED" | "LOCK_SUBMITTED" | "LOCKED" | "CANCELLED";

export interface DamJob {
  /** Stable unique key, e.g. "buy:<mint>:3:1". */
  key: string;
  mint: string;
  kind: JobKind;
  state: BuyState | LpState;
  /** Incremented by every successful transition. A transition names the version it read. */
  version: number;
  /** Quote reserved from the job's budget until it finishes. */
  reserved: bigint;
  /** The signature of the transaction in flight, stored before it is broadcast. */
  signature: string | null;
  /** After this moment an unseen transaction can no longer land. */
  expiresAtMs: number | null;
  attempts: number;
  /** Why the job is not moving, in plain words. Null when it is. */
  waiting: string | null;
  waitCode: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  data: JobData;
}

export interface JobData {
  /** BUYBACK_ORDER: size, position in its plan, the plan's reference price and strategy. */
  order?: bigint;
  index?: number;
  parts?: number;
  strategy?: "SINGLE" | "SPLIT";
  reference?: { quote: string; base: string };
  minOut?: bigint;
  impactPpm?: number | null;
  /** Set when BOUGHT: what the purchase really did, and the burn it decided. */
  spent?: bigint;
  tokens?: bigint;
  decision?: "SEAL" | "FRACTURE";
  plannedBurn?: bigint;
  /** LP: budget taken, what earlier steps left in hand, the deposit made and the lock owed. */
  budget?: bigint;
  heldBase?: bigint;
  heldQuote?: bigint;
  pool?: string;
  depositKey?: string;
  lpReceived?: bigint;
  /** Step the signature in flight belongs to, so it is settled as the right kind of transaction. */
  step?: "BUY" | "BURN" | "SWAP" | "DEPOSIT" | "LOCK";
}

export interface Commit {
  /** Events to append. One that already exists (same key) is skipped. */
  events?: DamEvent[];
  /** Compare-and-swap of one job: applied only if its stored version equals `version`. */
  job?: { key: string; version: number; next: Omit<DamJob, "version"> };
  /** New jobs. A key that already exists makes the whole commit fail. */
  createJobs?: DamJob[];
  config?: DamConfig;
}

export interface CommitResult {
  ok: boolean;
  /** Keys of the events that were new. */
  appended: string[];
  conflict: "JOB_VERSION" | "JOB_EXISTS" | null;
}

export interface DamStore {
  getConfig(mint: string): Promise<DamConfig | null>;
  listConfigs(): Promise<DamConfig[]>;
  events(mint: string): Promise<DamEvent[]>;
  eventByKey(key: string): Promise<DamEvent | null>;
  jobs(mint: string): Promise<DamJob[]>;
  getJob(key: string): Promise<DamJob | null>;
  commit(commit: Commit): Promise<CommitResult>;
  /**
   * Takes the per-mint lease for `owner`. Returns false while another owner holds an unexpired
   * lease. Re-entrant for the same owner.
   */
  acquireLock(mint: string, owner: string, ttlMs: number, nowMs: number): Promise<boolean>;
  releaseLock(mint: string, owner: string): Promise<void>;
  /** Global and per-token pause switches. */
  getFlag(name: string): Promise<string | null>;
  setFlag(name: string, value: string | null): Promise<void>;
}

export const GLOBAL_PAUSE_FLAG = "dam.pause.global";

const clone = <T>(value: T): T => structuredClone(value);

export class MemoryDamStore implements DamStore {
  private readonly configs = new Map<string, DamConfig>();
  private readonly log = new Map<string, DamEvent[]>();
  private readonly keys = new Map<string, DamEvent>();
  private readonly jobMap = new Map<string, DamJob>();
  private readonly locks = new Map<string, { owner: string; untilMs: number }>();
  private readonly flags = new Map<string, string>();
  /** Called after every successful commit; the demo uses it to write its file. */
  onChange: (() => void) | null = null;

  async getConfig(mint: string) {
    const c = this.configs.get(mint);
    return c ? clone(c) : null;
  }
  async listConfigs() {
    return [...this.configs.values()].map(clone);
  }
  async events(mint: string) {
    return (this.log.get(mint) ?? []).map(clone);
  }
  async eventByKey(key: string) {
    const e = this.keys.get(key);
    return e ? clone(e) : null;
  }
  async jobs(mint: string) {
    return [...this.jobMap.values()].filter((j) => j.mint === mint).map(clone);
  }
  async getJob(key: string) {
    const j = this.jobMap.get(key);
    return j ? clone(j) : null;
  }

  async commit(commit: Commit): Promise<CommitResult> {
    // Checks first, writes after: the commit is applied whole or not at all.
    if (commit.job) {
      const current = this.jobMap.get(commit.job.key);
      if (!current || current.version !== commit.job.version) return { ok: false, appended: [], conflict: "JOB_VERSION" };
    }
    for (const job of commit.createJobs ?? []) {
      if (this.jobMap.has(job.key)) return { ok: false, appended: [], conflict: "JOB_EXISTS" };
    }
    const appended: string[] = [];
    for (const event of commit.events ?? []) {
      if (this.keys.has(event.key)) continue;
      const stored = clone(event);
      this.keys.set(event.key, stored);
      const list = this.log.get(event.mint) ?? [];
      list.push(stored);
      this.log.set(event.mint, list);
      appended.push(event.key);
    }
    if (commit.job) this.jobMap.set(commit.job.key, clone({ ...commit.job.next, version: commit.job.version + 1 }));
    for (const job of commit.createJobs ?? []) this.jobMap.set(job.key, clone(job));
    if (commit.config) this.configs.set(commit.config.mint, clone(commit.config));
    this.onChange?.();
    return { ok: true, appended, conflict: null };
  }

  async acquireLock(mint: string, owner: string, ttlMs: number, nowMs: number) {
    const held = this.locks.get(mint);
    if (held && held.owner !== owner && held.untilMs > nowMs) return false;
    this.locks.set(mint, { owner, untilMs: nowMs + ttlMs });
    return true;
  }
  async releaseLock(mint: string, owner: string) {
    if (this.locks.get(mint)?.owner === owner) this.locks.delete(mint);
  }
  async getFlag(name: string) {
    return this.flags.get(name) ?? null;
  }
  async setFlag(name: string, value: string | null) {
    if (value === null) this.flags.delete(name);
    else this.flags.set(name, value);
    this.onChange?.();
  }

  /** Everything in the store, for the demo's file and for comparing two runs. */
  snapshot(): { configs: DamConfig[]; events: DamEvent[]; jobs: DamJob[]; flags: Array<[string, string]> } {
    return {
      configs: [...this.configs.values()].map(clone),
      events: [...this.log.values()].flat().map(clone),
      jobs: [...this.jobMap.values()].map(clone),
      flags: [...this.flags.entries()],
    };
  }

  restore(snapshot: ReturnType<MemoryDamStore["snapshot"]>): void {
    this.configs.clear();
    this.log.clear();
    this.keys.clear();
    this.jobMap.clear();
    this.flags.clear();
    for (const c of snapshot.configs) this.configs.set(c.mint, clone(c));
    for (const e of snapshot.events) {
      const stored = clone(e);
      this.keys.set(e.key, stored);
      const list = this.log.get(e.mint) ?? [];
      list.push(stored);
      this.log.set(e.mint, list);
    }
    for (const j of snapshot.jobs) this.jobMap.set(j.key, clone(j));
    for (const [name, value] of snapshot.flags) this.flags.set(name, value);
  }
}
