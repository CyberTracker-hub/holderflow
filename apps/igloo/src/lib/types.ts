/** Response shapes of the public API. Amounts are integer strings in base units. */
export interface CampaignSummary {
  campaignId: string;
  mint: string;
  name: string | null;
  symbol: string | null;
  logoUri: string | null;
  venue: string;
  state: string;
  registeredAt: string;
  vaultAddress: string | null;
  roundCount: number;
  lastRoundAt: string | null;
  walletsReached: number;
  retainedRecipients: number | null;
  observedRecipients: number | null;
  retentionBps: string | null;
  solReceivedLamports: string;
  solSpentLamports: string;
  distributionValueUsdMicros: string | null;
  analyticsComputedAt: string | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  /** True for the platform's main token, whose vault is the central vault. */
  isMain?: boolean;
  /** Round minimum plus the fee reserve: what a SOL-paired vault has to hold before it buys. */
  requiredBalanceLamports?: string | null;
  /** Purchases this vault made in buy-lock-burn mode. */
  blocksBuilt?: number;
  /** Base units of the token this campaign's vault has burned. */
  tokensBurned?: string;
  /**
   * From Solana, at most 30 seconds old: the supply now, how much of the registered supply is gone
   * (every burn, whoever made it), and the part this vault did not burn. Null when the chain could
   * not be read.
   */
  supplyNow?: string | null;
  supplyBurned?: string | null;
  burnedByOthers?: string | null;
  /** Supply read from chain when the coin was registered, in base units. */
  tokenSupply?: string;
  tokenDecimals?: number;
  /** SOL in the vault, and the least it must hold before it buys. */
  stockpileLamports?: string;
  minRoundLamports?: string | null;
}

/** The split the "lock fees" button sets for a coin. */
export interface FeePlan {
  isMain: boolean;
  ownShareBps: number;
  centralShareBps: number;
  centralVault: string | null;
  centralMint: string | null;
  notReady: string | null;
}

/** A pair token as the site shows it. `decimals` is null when they could not be read; amounts are then shown in base units. */
export interface PairInfo {
  mint: string;
  symbol: string;
  name: string;
  decimals: number | null;
}

/** What a vault has received, spent on its coin, exchanged for SOL and holds in one pair token, in that token's base units. */
export interface PairHolding extends PairInfo {
  isOwnPair: boolean;
  received: string;
  spentOnCoin: string;
  exchangedForSol: string;
  held: string;
}

/** What a buy-lock-burn round decided and did. `burned` is "0" until the burn transaction is confirmed. */
export interface RoundBurn {
  decision: "SEAL" | "FRACTURE";
  line: { round: number; lamports: string; tokens: string } | null;
  price: { lamports: string; tokens: string } | null;
  /** For a round of a paired coin: the line and the price in the pair token's base units. `line` and `price` are then null. */
  pairLine?: { round: number; quote: string; tokens: string } | null;
  pairPrice?: { quote: string; tokens: string } | null;
  lockedBefore: string | null;
  planned: string;
  burned: string;
  lockedAfter: string | null;
  signature: string | null;
  solscan: string | null;
}

export interface RetentionWindowResult {
  observed: number;
  retained: number;
  notYetDue: number;
  unobserved: number;
  rateBps: string | null;
}

export interface CampaignAnalytics {
  computedAt: string;
  walletsReached: number;
  retainedRecipients: number;
  observedRecipients: number;
  retentionBps: string | null;
  retention: Record<"1h" | "24h" | "7d" | "30d", RetentionWindowResult>;
  solReceivedLamports: { total: string; verifiedCreatorFee: string; directDeposit: string; unclassified: string };
  solSpentLamports: { total: string; purchases: string; networkFees: string; accountRent: string };
  tokensDistributed: string;
  rounds: { completed: number; failed: number; total: number };
  transactions: { total: number; failed: number; failureRateBps: string | null; averageFeeLamports: string | null };
  completionRateBps: string | null;
  costPerRecipientLamports: string | null;
  costPerRetainedRecipientLamports: string | null;
  distributionValueUsdMicros: string | null;
  lastDistributionAt: string | null;
  lastBalanceObservationAt: string | null;
}

export interface CampaignDetail extends CampaignSummary {
  decimals: number;
  tokenProgram: string;
  warnings: string[];
  creatorWallet: string;
  creatorEvidence: { kind: string | null; detail: string };
  pauseRequested: boolean;
  lastDeferReason: string | null;
  lastEvaluatedAt: string | null;
  nextEligibleAt: string | null;
  vault: { address: string; custody: string; custodyExplanation: string; fundsPolicy?: { creatorRefunds: boolean; signerRefusesRefunds: boolean }; confirmedBalanceLamports: string; balanceObservedAt: string | null; bookBalanceLamports: string; bookTokenBalance: string; tokenAccount?: string; solscan: string } | null;
  feePlan?: FeePlan;
  /** Pump.fun's fee-sharing account for this coin, when it has one. */
  feeSharing?: { address: string; adminRevoked: boolean; solscan: string } | null;
  sharedPayouts?: { lamports: string; coins: number };
  /** The pair token this coin trades against on Pump.fun; null for a SOL-paired coin. */
  pair?: PairInfo | null;
  /** Pair tokens that have passed through this vault. Amounts in different tokens are never added together. */
  pairTokens?: PairHolding[];
  /** What the lock sends to the vault when it holds less than `below`, in lamports. */
  vaultStarter?: { lamports: string; below: string };
  /** Where the vault is on the way to its next purchase. Absent from an older API. */
  purchaseStatus?: PurchaseStatus;
  /** False when the site owner has taken this coin out of the Village, the feeds and the leaderboards. */
  listed?: boolean;
  /** SOL the vault got by exchanging pair tokens. Not part of any fee figure. */
  exchangedSol?: { lamports: string; exchanges: number };
  feeRouting: { status: string; vaultShareBps: number; locked: boolean; targetShareBps: number | null; shareholders: Array<{ address: string; shareBps: number }> } | null;
  bondingCurve: { migrated: boolean; venue: string } | null;
  settings: Record<string, string | number | null> | null;
  analytics: CampaignAnalytics | null;
  definitions: Record<string, string>;
}

export interface Stats {
  uniqueWalletsReached: number;
  registeredTokens: number;
  activeCampaigns: number;
  totalSolReceivedLamports: string;
  totalSolSpentLamports: string;
  completedRounds: number;
  confirmedBurns?: number;
  blocksBuilt?: number;
  creatorFeesLamports?: string;
  campaignsThatBurned?: number;
  /** The same counts and sums for the 24 hours before `asOf`. */
  last24h?: { blocksBuilt: number; confirmedBurns: number; buybackLamports: string; creatorFeesLamports: string };
  retainedRecipients: number;
  observedRecipients: number;
  distributionValueUsdMicros: string | null;
  definitions: Record<string, string>;
  asOf: string;
}

export interface ActivityItem {
  type: string;
  at: string;
  mint: string;
  symbol: string | null;
  name: string | null;
  logoUri: string | null;
  amount: string | null;
  amountKind: string | null;
  signature: string | null;
  status: string;
  detail: string | null;
  solscan: string | null;
}

export interface Round {
  /** Set on a round of a paired coin: the pair token and how much of it the purchase spent (null until it has landed). */
  pair?: (PairInfo & { spent: string | null }) | null;
  id: string;
  number: number;
  status: string;
  startedAt: string;
  completedAt: string | null;
  solSpentLamports: string;
  feesLamports: string;
  rentLamports: string;
  tokensPurchased: string | null;
  tokensDistributed: string;
  eligibleCount: number;
  recipients: number;
  amountPerRecipient: string | null;
  selection: { algorithm: string; seed: string; eligibleSetHash: string } | null;
  note: string | null;
  purchase: { adapter: string; status: string; signature: string | null; solscan: string | null } | null;
  distributionTransactions: Array<{ signature: string; solscan: string }>;
  burn?: RoundBurn | null;
}

export interface Recipient {
  wallet: string;
  amount: string;
  distributedAt: string | null;
  currentBalance: string | null;
  balanceObservedAt: string | null;
  retention: string;
  signature: string | null;
  solscan: string | null;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  campaignId: string;
  mint: string;
  name: string | null;
  symbol: string | null;
  state: string;
  walletsReached: number;
  observedRecipients: number;
  retainedRecipients: number;
  retentionBps: number | null;
  solDistributedLamports: string;
  distributionValueUsdMicros: string | null;
  completedRounds: number;
}

export interface NetworkGraph {
  tokens: Array<{ id: string; symbol: string | null; name: string | null; state: string }>;
  wallets: Array<{ id: string }>;
  edges: Array<{ token: string; wallet: string; round: number; at: string | null; signature: string | null; retained: boolean | null }>;
  coverage: { returned: number; total: number; sampled: boolean; note: string };
  asOf: string;
}

export interface WalletLookupResult {
  address: string;
  mode: "ENROLLED" | "HOLDERS";
  enrolled: boolean;
  enrollmentExpiresAt: string | null;
  optedOut: boolean;
  campaigns: Array<{ campaignId: string; mint: string; symbol: string | null; eligible: boolean; reasons: Array<{ code: string; message: string }> }>;
  distributions: Array<{ mint: string; symbol: string | null; decimals: number; amount: string; distributedAt: string | null; signature: string | null; solscan: string | null; lastObservedBalance: string | null; balanceObservedAt: string | null }>;
  privacy: string;
}

export interface TokenPreview {
  mint: { address: string; supported: boolean; tokenProgram: string | null; decimals: number | null; supply: string | null; mintAuthority: string | null; freezeAuthority: string | null; extensions: string[]; name: string | null; symbol: string | null; metadataUri: string | null };
  pump: { venue: string; migrated: boolean; quoteIsSol: boolean; creator: string | null; feeSharing: { adminRevoked: boolean; shareholders: Array<{ address: string; shareBps: number }> } | null };
  routeSupported: boolean;
  blocking: string[];
  warnings: string[];
  existingCampaignId: string | null;
  registrable: boolean;
  riskDisclosureVersion: string;
}

export interface Health {
  status: string;
  network: string;
  checks: { database: boolean; redis: boolean; rpc: boolean };
  execution: { enabled: boolean; blockedBy: string[] };
  demoMode: boolean;
}

/** One confirmed burn, from `/v1/burns`. */
export interface BurnItem {
  mint: string;
  symbol: string | null;
  name: string | null;
  decimals: number;
  amount: string;
  /** This burn as millionths of the supply the coin had when it was registered. */
  supplyPpm: string | null;
  decision: "SEAL" | "FRACTURE" | null;
  block: number | null;
  at: string;
  signature: string | null;
  solscan: string | null;
}

export interface BurnFeed {
  items: BurnItem[];
  totals: { burns: number; coins: number };
  asOf: string;
}

export type BoardKey = "frozen" | "blocks" | "spent";

export interface BoardRow {
  rank: number;
  mint: string;
  name: string | null;
  symbol: string | null;
  isMain: boolean;
  state: string;
  blocksBuilt: number;
  tokensBurned: string;
  supplyBurned?: string | null;
  burnedByOthers?: string | null;
  tokenSupply: string;
  tokenDecimals: number;
  frozenPpm: string | null;
  buybackLamports: string;
  lastRoundAt: string | null;
  registeredAt: string;
}

export interface IglooBoard {
  by: BoardKey;
  ranking: string;
  note: string;
  coins: number;
  items: BoardRow[];
  asOf: string;
}

export interface CreatorCoin {
  mint: string;
  name: string | null;
  symbol: string | null;
  isMain: boolean;
  state: string;
  registeredAt: string;
  vaultAddress: string | null;
  blocksBuilt: number;
  tokensBurned: string;
  supplyBurned?: string | null;
  burnedByOthers?: string | null;
  tokenSupply: string;
  tokenDecimals: number;
  frozenPpm: string | null;
  lastRoundAt: string | null;
  /** Null when Pump.fun's accounts could not be read just now. */
  feeRouting: { status: string; vaultShareBps: number; locked: boolean } | null;
  migrated: boolean | null;
}

export interface CreatorCoins {
  wallet: string;
  solscan: string;
  coins: CreatorCoin[];
  totals: { coins: number; lockedToVault: number; blocksBuilt: number };
  note: string;
  asOf: string;
}

export interface CentralContributors {
  items: Array<{ rank: number | null; mint: string; symbol: string | null; name: string | null; lamports: string; sharePpm: string | null; payouts: number; lastAt: string; pairTokens?: Array<PairInfo & { amount: string; payouts: number }> }>;
  totalLamports: string;
  /** What the coins have sent in pair tokens, per token. Never part of `totalLamports`. */
  pairTotals?: Array<PairInfo & { amount: string }>;
  coins: number;
  asOf: string;
}

/** One block of one coin: what a shared receipt is drawn from. */
export interface BlockReceipt {
  mint: string;
  name: string | null;
  symbol: string | null;
  decimals: number;
  isMain: boolean;
  block: Round;
  /** How many blocks the vault had built once this one was laid. */
  built: number;
  /** The numbers of the blocks before and after this one, or null at either end. */
  previous?: number | null;
  next?: number | null;
  /** Why a block can burn more than it bought: a seal also burns what earlier fractures left locked. */
  breakdown?: { purchased: string; previouslyLocked: string; burned: string; remainingLocked: string | null } | null;
  burnedThrough?: string;
  milestones?: string[];
  /** What this block burned, as millionths of the registered supply. Null until something has been burned. */
  burnedPpm: string | null;
  asOf: string;
}

/** The UTC days on which a coin's vault burned. A day without a burn is not in the list. */
export interface BurnDays {
  mint: string;
  decimals: number;
  from: string;
  to: string;
  timezone: "UTC";
  tokenSupply?: string;
  registeredAt?: string;
  days: Array<{ day: string; burns: number; amount: string; solSpentLamports?: string; blocks?: number[] }>;
  asOf: string;
}

export interface RaceEntry {
  rank: number;
  mint: string;
  name: string | null;
  symbol: string | null;
  blocks: number;
  tokensBurned: string;
  tokenDecimals: number;
  lastBlockAt: string | null;
}

/** This week's race: blocks each coin's own vault has built since Monday 00:00 UTC. */
export interface WeekRace {
  week: { start: string; end: string };
  items: RaceEntry[];
  /** The main token, shown beside the race and not ranked in it. */
  central: Omit<RaceEntry, "rank"> | null;
  previous: { start: string; end: string; podium: RaceEntry[] };
  coins: number;
  note: string;
  asOf: string;
}

export type PurchaseState = "GATHERING_FEES" | "COOLDOWN_ACTIVE" | "WAITING_FOR_NEXT_CHECK" | "READY_FOR_EVALUATION" | "PURCHASE_SUBMITTED" | "PURCHASE_CONFIRMED" | "BURN_CONFIRMED" | "TEMPORARILY_UNAVAILABLE" | "CLOSED";

export interface PurchaseStatus {
  status: PurchaseState;
  reason: string;
  balanceLamports: string | null;
  balanceObservedAt: string | null;
  requiredBalanceLamports: string | null;
  remainingLamports: string | null;
  minimumReached: boolean | null;
  lastPurchaseAt: string | null;
  cooldownEndsAt: string | null;
  cooldownSeconds: number | null;
  lastEvaluatedAt: string | null;
  serviceSeenAt: string | null;
  serviceSilent: boolean;
}

export interface SinceCoin {
  mint: string;
  name: string | null;
  symbol: string | null;
  tokenDecimals: number;
  blocks: number;
  burns: number;
  tokensBurned: string;
  lastBlockAt: string | null;
  placeNow: number | null;
  placeThen: number | null;
  registeredSince: boolean;
}

/** What has happened since a visitor's last visit. */
export interface VillageSince {
  since: string;
  until: string;
  scope: "village" | "followed";
  blocks: number;
  burns: number;
  newIgloos: number;
  placesCompared: boolean;
  coins: SinceCoin[];
  asOf: string;
}

export interface GreatFreeze {
  mint: string;
  symbol: string | null;
  burnedPpm: string | null;
  tokensBurned: string;
  supplyBurned: string | null;
  burnedByOthers: string | null;
  tokenSupply: string;
  tokenDecimals: number;
  milestones: Array<{ percent: number; title: string; description: string; reached: boolean | null }>;
  next: { percent: number; title: string; description: string } | null;
  note: string;
  asOf: string;
}
