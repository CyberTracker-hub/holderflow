import { Prisma, decToBig, type Db } from "@holderflow/database";
import { classifySplit, decodeJson, encodeJson, type Commit, type CommitResult, type DamConfig, type DamEvent, type DamJob, type DamNetwork, type DamStore, WSOL } from "@holderflow/dam";

/**
 * Dams in PostgreSQL.
 *
 * `PgDamStore` holds what the DAM cycle runner writes (tables from migration 20261227000000_dam).
 * `LegacyDamSource` shows every coin registered before DAM as a dam too, straight from the
 * existing Igloo tables: nothing is copied, renamed or rewritten, and nothing here can change
 * those tables. `CompositeDamStore` puts the two behind the one interface the site reads.
 */

const toJson = (value: unknown): Prisma.InputJsonValue => JSON.parse(encodeJson(value)) as Prisma.InputJsonValue;
const fromJson = <T>(value: unknown): T => decodeJson<T>(JSON.stringify(value));

const jobOf = (row: { key: string; mint: string; kind: string; state: string; version: number; reserved: { toFixed(d: number): string }; data: unknown }): DamJob => ({
  ...fromJson<Omit<DamJob, "key" | "mint" | "kind" | "state" | "version" | "reserved">>(row.data),
  key: row.key,
  mint: row.mint,
  kind: row.kind as DamJob["kind"],
  state: row.state as DamJob["state"],
  version: row.version,
  reserved: decToBig(row.reserved),
});

const jobData = (job: Omit<DamJob, "version">) => {
  const { key: _key, mint: _mint, kind: _kind, state: _state, reserved: _reserved, ...rest } = job;
  return toJson(rest);
};

class Conflict extends Error {
  constructor(public readonly code: "JOB_VERSION" | "JOB_EXISTS") {
    super(code);
  }
}

export class PgDamStore implements DamStore {
  constructor(private readonly db: Db) {}

  async getConfig(mint: string): Promise<DamConfig | null> {
    const row = await this.db.damConfig.findUnique({ where: { mint } });
    return row ? fromJson<DamConfig>(row.data) : null;
  }
  async listConfigs(): Promise<DamConfig[]> {
    return (await this.db.damConfig.findMany({ orderBy: { createdAt: "asc" } })).map((row) => fromJson<DamConfig>(row.data));
  }
  async events(mint: string): Promise<DamEvent[]> {
    return (await this.db.damEvent.findMany({ where: { mint }, orderBy: { seq: "asc" } })).map((row) => fromJson<DamEvent>(row.data));
  }
  async eventByKey(key: string): Promise<DamEvent | null> {
    const row = await this.db.damEvent.findUnique({ where: { key } });
    return row ? fromJson<DamEvent>(row.data) : null;
  }
  async jobs(mint: string): Promise<DamJob[]> {
    return (await this.db.damJob.findMany({ where: { mint }, orderBy: { createdAt: "asc" } })).map(jobOf);
  }
  async getJob(key: string): Promise<DamJob | null> {
    const row = await this.db.damJob.findUnique({ where: { key } });
    return row ? jobOf(row) : null;
  }

  /** One transaction: the job's compare-and-swap, new jobs, the events and the config, or none of them. */
  async commit(commit: Commit): Promise<CommitResult> {
    try {
      const appended = await this.db.$transaction(async (tx) => {
        if (commit.job) {
          const { key, version, next } = commit.job;
          const updated = await tx.damJob.updateMany({ where: { key, version }, data: { state: next.state, version: version + 1, reserved: new Prisma.Decimal(next.reserved.toString()), data: jobData(next) } });
          if (updated.count !== 1) throw new Conflict("JOB_VERSION");
        }
        for (const job of commit.createJobs ?? []) {
          const created = await tx.damJob.createMany({ data: [{ key: job.key, mint: job.mint, kind: job.kind, state: job.state, version: job.version, reserved: new Prisma.Decimal(job.reserved.toString()), data: jobData(job) }], skipDuplicates: true });
          if (created.count !== 1) throw new Conflict("JOB_EXISTS");
        }
        const keys: string[] = [];
        for (const event of commit.events ?? []) {
          // The unique key makes a repeated event a no-op instead of an error.
          const created = await tx.damEvent.createMany({ data: [{ key: event.key, mint: event.mint, kind: event.kind, at: new Date(event.atMs), simulated: event.simulated, data: toJson(event) }], skipDuplicates: true });
          if (created.count === 1) keys.push(event.key);
        }
        if (commit.config) {
          const data = toJson(commit.config);
          await tx.damConfig.upsert({ where: { mint: commit.config.mint }, create: { mint: commit.config.mint, launchKey: commit.config.launchKey, data }, update: { launchKey: commit.config.launchKey, data } });
        }
        return keys;
      });
      return { ok: true, appended, conflict: null };
    } catch (error) {
      if (error instanceof Conflict) return { ok: false, appended: [], conflict: error.code };
      throw error;
    }
  }

  async acquireLock(mint: string, owner: string, ttlMs: number, nowMs: number): Promise<boolean> {
    const until = new Date(nowMs + ttlMs);
    const now = new Date(nowMs);
    // Insert, or take over a lease that is ours or has run out. One statement, so two workers cannot both win.
    const rows = await this.db.$queryRaw<Array<{ owner: string }>>(
      Prisma.sql`INSERT INTO "DamLock" ("mint", "owner", "until") VALUES (${mint}, ${owner}, ${until})
        ON CONFLICT ("mint") DO UPDATE SET "owner" = EXCLUDED."owner", "until" = EXCLUDED."until"
        WHERE "DamLock"."owner" = ${owner} OR "DamLock"."until" <= ${now}
        RETURNING "owner"`,
    );
    return rows.length === 1;
  }
  async releaseLock(mint: string, owner: string): Promise<void> {
    await this.db.damLock.deleteMany({ where: { mint, owner } });
  }
  async getFlag(name: string): Promise<string | null> {
    return (await this.db.damFlag.findUnique({ where: { name } }))?.value ?? null;
  }
  async setFlag(name: string, value: string | null): Promise<void> {
    if (value === null) await this.db.damFlag.deleteMany({ where: { name } });
    else await this.db.damFlag.upsert({ where: { name }, create: { name, value }, update: { value } });
  }
}

/* ─────────────── Coins from before DAM, read from the Igloo tables ─────────────── */

export interface LegacySplitReading {
  /** Receivers read from Pump's fee-sharing account. */
  shareholders: Array<{ address: string; shareBps: number }>;
  /** True once the creator can no longer change the split. */
  final: boolean;
}

export interface LegacyDeps {
  db: Db;
  network: DamNetwork;
  /** The main token's mint (its vault is The Big DAM), or null when none is set. */
  mainMint: string | null;
  /** Reads a coin's fee configuration from the chain. Null when it cannot be read: the coin is then shown as Unverified. */
  readSplit(mint: string): Promise<LegacySplitReading | null>;
  /** Mints the owner has taken out of public lists. */
  hidden(): Promise<string[]>;
}

const PUBLIC_STATES = { not: "DRAFT" as const };
const BLOCK_DECISION: Record<string, "SEAL" | "FRACTURE"> = { "igloo-seal-v1": "SEAL", "igloo-fracture-v1": "FRACTURE" };

export class LegacyDamSource {
  constructor(private readonly deps: LegacyDeps) {}

  private async bigVault(): Promise<string | null> {
    if (!this.deps.mainMint) return null;
    const main = await this.deps.db.campaign.findFirst({ where: { mint: this.deps.mainMint, state: PUBLIC_STATES }, include: { vault: true } });
    return main?.vault?.address ?? null;
  }

  private async toConfig(campaign: { mint: string; creatorWallet: string; pauseRequested: boolean; state: string; createdAt: Date; token: { name: string | null; symbol: string | null; logoUri: string | null; decimals: number; supply: { toFixed(d: number): string } }; vault: { address: string } | null }, bigVault: string | null, hidden: string[]): Promise<DamConfig> {
    const isBigDam = campaign.mint === this.deps.mainMint;
    const reading = await this.deps.readSplit(campaign.mint).catch(() => null);
    const split = classifySplit({ shareholders: reading?.shareholders ?? null, final: reading?.final ?? false, ownVault: campaign.vault?.address ?? null, bigDamVault: bigVault, isMainToken: isBigDam });
    return {
      mint: campaign.mint,
      name: campaign.token.name,
      symbol: campaign.token.symbol,
      logoUri: campaign.token.logoUri,
      decimals: campaign.token.decimals,
      supply: decToBig(campaign.token.supply),
      creator: campaign.creatorWallet,
      vault: campaign.vault?.address ?? null,
      quoteMint: WSOL,
      quoteSymbol: "SOL",
      quoteDecimals: 9,
      network: this.deps.network,
      simulated: false,
      isBigDam,
      stage: split.status === "INCOMPLETE" ? "FEE_SETUP_INCOMPLETE" : "ACTIVE",
      engine: "IGLOO_LEGACY",
      split,
      pool: null,
      paused: campaign.pauseRequested || campaign.state === "PAUSED",
      pauseReason: campaign.pauseRequested || campaign.state === "PAUSED" ? "Paused by its creator or the operator." : null,
      listed: !hidden.includes(campaign.mint),
      createdAtMs: campaign.createdAt.getTime(),
      launchKey: null,
    };
  }

  async listConfigs(): Promise<DamConfig[]> {
    const [campaigns, bigVault, hidden] = await Promise.all([this.deps.db.campaign.findMany({ where: { state: PUBLIC_STATES }, include: { token: true, vault: true }, orderBy: { createdAt: "asc" } }), this.bigVault(), this.deps.hidden()]);
    return Promise.all(campaigns.map((c) => this.toConfig(c, bigVault, hidden)));
  }

  async getConfig(mint: string): Promise<DamConfig | null> {
    const campaign = await this.deps.db.campaign.findUnique({ where: { mint }, include: { token: true, vault: true } });
    if (!campaign || campaign.state === "DRAFT") return null;
    return this.toConfig(campaign, await this.bigVault(), await this.deps.hidden());
  }

  /** The vault's SOL books as dam events: what arrived, what each Igloo block bought and burned, and what it cost. */
  async events(mint: string): Promise<DamEvent[]> {
    const { db } = this.deps;
    const campaign = await db.campaign.findUnique({ where: { mint } });
    if (!campaign || campaign.state === "DRAFT") return [];
    const [entries, rounds, deposits] = await Promise.all([
      db.ledgerEntry.findMany({ where: { campaignId: campaign.id }, orderBy: { createdAt: "asc" } }),
      db.distributionRound.findMany({ where: { campaignId: campaign.id }, include: { swap: true, transactions: { where: { kind: "BURN" } } }, orderBy: { number: "asc" } }),
      db.feeDeposit.findMany({ where: { campaignId: campaign.id } }),
    ]);
    const sourceOf = new Map(deposits.map((d) => [d.signature, d.source]));
    // For The Big DAM: which other coin a shared payout came from.
    const sharedWith = new Map<string, string>();
    if (mint === this.deps.mainMint && deposits.length > 0) {
      const others = await db.feeDeposit.findMany({ where: { signature: { in: deposits.map((d) => d.signature) }, campaignId: { not: campaign.id } }, include: { campaign: { select: { mint: true } } } });
      for (const other of others) sharedWith.set(other.signature, other.campaign.mint);
    }
    const base = { mint, network: this.deps.network, simulated: false, quoteMint: WSOL };
    const proof = (signature: string | null, program: string | null = null) => ({ signature, program, simRef: null });
    const events: DamEvent[] = [];
    const perRound = new Map<string, { spent: bigint; costs: bigint; tokens: bigint; burned: bigint }>();
    const round = (id: string) => {
      let r = perRound.get(id);
      if (!r) perRound.set(id, (r = { spent: 0n, costs: 0n, tokens: 0n, burned: 0n }));
      return r;
    };
    for (const entry of entries) {
      const amount = decToBig(entry.amount);
      const atMs = entry.createdAt.getTime();
      if (entry.asset === "TOKEN") {
        if (!entry.roundId) continue;
        if (entry.type === "SWAP_TOKEN_IN") round(entry.roundId).tokens += amount;
        else if (entry.type === "TOKEN_BURN") round(entry.roundId).burned += -amount;
        continue;
      }
      if (entry.roundId) {
        if (entry.type === "SWAP_SOL_OUT") round(entry.roundId).spent += -amount;
        else if (amount < 0n) round(entry.roundId).costs += -amount;
        continue;
      }
      if (amount > 0n) {
        const from = entry.signature ? sharedWith.get(entry.signature) : undefined;
        if (from) events.push({ ...base, kind: "BIG_DAM_SHARE", key: `big:${entry.idempotencyKey}`, atMs, proof: proof(entry.signature), amount, fromMint: from });
        else {
          const verified = entry.memo === "VERIFIED_CREATOR_FEE" || (entry.signature ? sourceOf.get(entry.signature) === "VERIFIED_CREATOR_FEE" : false);
          events.push({ ...base, kind: "FEES_RECEIVED", key: `fee:${entry.idempotencyKey}`, atMs, proof: proof(entry.signature), amount, source: verified ? "PUMP_DISTRIBUTED" : "DIRECT_DEPOSIT", gross: amount, bigDam: 0n });
        }
      } else if (amount < 0n) {
        events.push({ ...base, kind: "LEGACY_COST", key: `legacycost:${entry.idempotencyKey}`, atMs, proof: proof(entry.signature), amount: -amount, reason: entry.type === "NETWORK_FEE" ? "Network fee" : entry.type === "ACCOUNT_RENT" ? "Account rent" : entry.type === "WITHDRAWAL" ? "Withdrawal" : entry.memo ?? entry.type });
      }
    }
    for (const r of rounds) {
      const sums = perRound.get(r.id);
      if (!sums || (sums.spent === 0n && sums.tokens === 0n && sums.burned === 0n && sums.costs === 0n)) continue;
      const burn = r.transactions.find((t) => t.status === "FINALIZED" || t.status === "CONFIRMED");
      events.push({
        ...base,
        kind: "LEGACY_BLOCK",
        key: `legacy:${mint}:${r.number}`,
        atMs: (r.completedAt ?? r.startedAt).getTime(),
        proof: proof(r.swap?.signature ?? null),
        number: r.number,
        spent: sums.spent,
        tokens: sums.tokens,
        burned: sums.burned,
        decision: (r.selectionAlgorithm && BLOCK_DECISION[r.selectionAlgorithm]) || null,
        burnSignature: burn?.signature ?? null,
        costs: sums.costs,
      });
    }
    return events.sort((a, b) => a.atMs - b.atMs);
  }
}

/** Reads see both sources; writes go to the DAM tables only. A coin with a DAM config is no longer read from the Igloo tables' config. */
export class CompositeDamStore implements DamStore {
  constructor(
    private readonly pg: PgDamStore,
    private readonly legacy: LegacyDamSource,
  ) {}

  async getConfig(mint: string) {
    return (await this.pg.getConfig(mint)) ?? (await this.legacy.getConfig(mint));
  }
  async listConfigs() {
    const [own, old] = await Promise.all([this.pg.listConfigs(), this.legacy.listConfigs()]);
    const seen = new Set(own.map((c) => c.mint));
    return [...own, ...old.filter((c) => !seen.has(c.mint))];
  }
  async events(mint: string) {
    // History from before DAM stays visible after a coin gets a DAM config.
    const [old, own, config] = await Promise.all([this.legacy.events(mint), this.pg.events(mint), this.pg.getConfig(mint)]);
    // A coin on the DAM engine books the deposits to its vault itself; only what the Igloo engine did is taken from the old tables.
    return config?.engine === "DAM" ? [...old.filter((event) => event.kind.startsWith("LEGACY_")), ...own] : [...old, ...own];
  }
  async eventByKey(key: string) {
    return this.pg.eventByKey(key);
  }
  jobs(mint: string) {
    return this.pg.jobs(mint);
  }
  getJob(key: string) {
    return this.pg.getJob(key);
  }
  commit(commit: Commit) {
    return this.pg.commit(commit);
  }
  acquireLock(mint: string, owner: string, ttlMs: number, nowMs: number) {
    return this.pg.acquireLock(mint, owner, ttlMs, nowMs);
  }
  releaseLock(mint: string, owner: string) {
    return this.pg.releaseLock(mint, owner);
  }
  getFlag(name: string) {
    return this.pg.getFlag(name);
  }
  setFlag(name: string, value: string | null) {
    return this.pg.setFlag(name, value);
  }
}
