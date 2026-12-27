/**
 * DAM Rewards: an optional reward pot, paid for separately.
 *
 * A pot is funded from its own source. It never takes from a dam's vault, from The Big DAM or
 * from creator fees, and enabling it adds no fee to any trade. One pot is settled per period
 * from a recorded snapshot of balances; what each holder may claim is fixed at settlement, and
 * a claim can be paid once. Amounts are integers; units left over by rounding stay in the pot.
 */

export interface Holding {
  holder: string;
  balance: bigint;
}

export interface Exclusion {
  address: string;
  reason: string;
}

export interface RewardPeriod {
  id: string;
  mint: string;
  /** Where the pot's funds came from. Never a dam vault. */
  source: string;
  simulated: boolean;
  pot: bigint;
  startMs: number;
  endMs: number;
  /** When the balances were read. */
  snapshotAtMs: number;
  rule: string;
  excluded: Exclusion[];
  eligibleTotal: bigint;
  entitlements: Array<{ holder: string; balance: bigint; amount: bigint }>;
  /** Units the division left over. They stay in the pot. */
  remainder: bigint;
}

export type ClaimError = "REWARDS_OFF" | "UNKNOWN_PERIOD" | "NOT_ELIGIBLE" | "WRONG_RECIPIENT" | "UNVERIFIED_RECIPIENT" | "UNFUNDED" | "NOTHING_TO_CLAIM";

export const CLAIM_ERROR_TEXT: Record<ClaimError, string> = {
  REWARDS_OFF: "Rewards are not turned on for this token.",
  UNKNOWN_PERIOD: "There is no such reward period.",
  NOT_ELIGIBLE: "This address held no counted balance when the period was settled.",
  WRONG_RECIPIENT: "A reward is paid to the address that earned it and to no other.",
  UNVERIFIED_RECIPIENT: "The receiving address has not been verified, so nothing is paid.",
  UNFUNDED: "The pot does not hold enough to pay this claim, so nothing is paid.",
  NOTHING_TO_CLAIM: "This address's share of the period rounds down to nothing.",
};

export interface ClaimReceipt {
  id: string;
  periodId: string;
  mint: string;
  holder: string;
  amount: bigint;
  atMs: number;
  simulated: boolean;
  /** True when this request found the claim already paid and returned the first payment's receipt. Nothing was paid twice. */
  repeated: boolean;
}

/** Divides a pot among the counted balances, each share rounded down. The remainder is reported, never dropped. */
export function settlePeriod(input: { id: string; mint: string; source: string; simulated: boolean; pot: bigint; startMs: number; endMs: number; snapshotAtMs: number; holdings: Holding[]; excluded: Exclusion[] }): RewardPeriod {
  if (input.pot < 0n) throw new Error("A pot must not be negative");
  if (input.endMs <= input.startMs) throw new Error("A period must end after it starts");
  const out = new Set(input.excluded.map((e) => e.address));
  const merged = new Map<string, bigint>();
  for (const h of input.holdings) {
    if (h.balance < 0n) throw new Error("A balance must not be negative");
    if (out.has(h.holder) || h.balance === 0n) continue;
    merged.set(h.holder, (merged.get(h.holder) ?? 0n) + h.balance);
  }
  const eligibleTotal = [...merged.values()].reduce((a, b) => a + b, 0n);
  const entitlements = [...merged.entries()].map(([holder, balance]) => ({ holder, balance, amount: eligibleTotal === 0n ? 0n : (input.pot * balance) / eligibleTotal })).sort((a, b) => (b.amount === a.amount ? a.holder.localeCompare(b.holder) : b.amount > a.amount ? 1 : -1));
  const paidOut = entitlements.reduce((s, e) => s + e.amount, 0n);
  return {
    id: input.id,
    mint: input.mint,
    source: input.source,
    simulated: input.simulated,
    pot: input.pot,
    startMs: input.startMs,
    endMs: input.endMs,
    snapshotAtMs: input.snapshotAtMs,
    rule: "Each counted address receives the pot times its balance, divided by all counted balances, rounded down.",
    excluded: input.excluded,
    eligibleTotal,
    entitlements,
    remainder: input.pot - paidOut,
  };
}

export interface RewardView {
  enabled: boolean;
  funded: bigint;
  paid: bigint;
  /** What the pot still holds: funded minus paid. */
  balance: bigint;
  periods: RewardPeriod[];
  claims: ClaimReceipt[];
}

/**
 * The books of one token's reward pot. Off until it is turned on. Every change goes through one
 * queue, so two requests arriving together are handled one after the other and a claim can never
 * be paid twice or beyond what the pot holds.
 */
export class RewardBook {
  private enabled = false;
  private funded = 0n;
  private paid = 0n;
  private readonly periods = new Map<string, RewardPeriod>();
  private readonly claims = new Map<string, ClaimReceipt>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly mint: string,
    private readonly simulated: boolean,
  ) {}

  private serial<T>(work: () => T): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  view(): RewardView {
    return { enabled: this.enabled, funded: this.funded, paid: this.paid, balance: this.funded - this.paid, periods: [...this.periods.values()].sort((a, b) => b.endMs - a.endMs), claims: [...this.claims.values()].sort((a, b) => b.atMs - a.atMs) };
  }

  /** Turns the module on and puts funds from the named separate source into the pot. */
  fund(amount: bigint): Promise<RewardView> {
    return this.serial(() => {
      if (amount <= 0n) throw new Error("Funding must be more than nothing");
      this.enabled = true;
      this.funded += amount;
      return this.view();
    });
  }

  /** Settles one period. Its pot must be covered by funds not already promised to earlier periods. */
  settle(input: Omit<Parameters<typeof settlePeriod>[0], "mint" | "simulated">): Promise<RewardPeriod> {
    return this.serial(() => {
      if (!this.enabled) throw new Error(CLAIM_ERROR_TEXT.REWARDS_OFF);
      const existing = this.periods.get(input.id);
      if (existing) return existing;
      const promised = [...this.periods.values()].reduce((s, p) => s + p.pot, 0n);
      if (promised + input.pot > this.funded) throw new Error("The pot is not funded for this period.");
      const period = settlePeriod({ ...input, mint: this.mint, simulated: this.simulated });
      this.periods.set(period.id, period);
      return period;
    });
  }

  /**
   * Pays one holder's share of one period, once. A second request for the same holder and period
   * returns the first receipt, marked as repeated, and pays nothing.
   */
  claim(input: { periodId: string; holder: string; recipient: string; recipientVerified: boolean; atMs: number }): Promise<{ ok: true; receipt: ClaimReceipt } | { ok: false; error: ClaimError; message: string }> {
    return this.serial(() => {
      const fail = (error: ClaimError) => ({ ok: false as const, error, message: CLAIM_ERROR_TEXT[error] });
      if (!this.enabled) return fail("REWARDS_OFF");
      const period = this.periods.get(input.periodId);
      if (!period) return fail("UNKNOWN_PERIOD");
      if (input.recipient !== input.holder) return fail("WRONG_RECIPIENT");
      if (!input.recipientVerified) return fail("UNVERIFIED_RECIPIENT");
      const entitlement = period.entitlements.find((e) => e.holder === input.holder);
      if (!entitlement) return fail("NOT_ELIGIBLE");
      const key = `${period.id}:${input.holder}`;
      const earlier = this.claims.get(key);
      if (earlier) return { ok: true as const, receipt: { ...earlier, repeated: true } };
      if (entitlement.amount === 0n) return fail("NOTHING_TO_CLAIM");
      if (this.paid + entitlement.amount > this.funded) return fail("UNFUNDED");
      this.paid += entitlement.amount;
      const receipt: ClaimReceipt = { id: `reward:${key}`, periodId: period.id, mint: this.mint, holder: input.holder, amount: entitlement.amount, atMs: input.atMs, simulated: this.simulated, repeated: false };
      this.claims.set(key, receipt);
      return { ok: true as const, receipt };
    });
  }

  /** What an address has earned, can still claim and has been paid, over every settled period. */
  account(holder: string): { earned: bigint; paid: bigint; available: bigint } {
    let earned = 0n;
    let paid = 0n;
    for (const period of this.periods.values()) {
      const entitlement = period.entitlements.find((e) => e.holder === holder);
      if (!entitlement) continue;
      earned += entitlement.amount;
      if (this.claims.has(`${period.id}:${holder}`)) paid += entitlement.amount;
    }
    return { earned, paid, available: earned - paid };
  }
}
