import type { ChainReader, CreatorFeeSource, PairConverter, PairVenue, PumpState, SwapAdapter, VaultSigner } from "@holderflow/blockchain";
import type { ExecutionBlock } from "@holderflow/config";
import type { Db } from "@holderflow/database";
import type { RealtimeEvent } from "@holderflow/types";
import type { PairCatalogue, PairMarketSource } from "./pairs";

export type PublishableEvent = Omit<RealtimeEvent, "seq" | "at">;

export interface EventPublisher {
  publish(event: PublishableEvent): Promise<void>;
}

/** Collects events in memory. Used by tests and by processes that have no Redis. */
export class MemoryEventPublisher implements EventPublisher {
  readonly events: PublishableEvent[] = [];
  async publish(event: PublishableEvent): Promise<void> {
    this.events.push(event);
  }
}

export interface Logger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

export const silentLogger: Logger = { info: () => {}, warn: () => {}, error: () => {} };

export interface EngineLimits {
  operationalReserveLamports: bigint;
  globalMaxRoundLamports: bigint;
  /** null = no deployment-wide daily ceiling. */
  globalMaxDailyLamports: bigint | null;
  /** Operator ceilings; campaign settings can be stricter but never looser. */
  maxSlippageBps: bigint;
  maxPriceImpactBps: bigint;
  maxPriorityFeeMicroLamports: bigint;
  priorityFeeMicroLamports: bigint;
  maxComputeUnits: number;
  maxQuoteAgeMs: number;
  /** Hard cap on candidates examined per round, to bound RPC usage. */
  maxCandidatesPerRound: number;
}

/** See RECIPIENT_MODE in @holderflow/config. */
export type RecipientMode = "ENROLLED" | "HOLDERS" | "BURN";

export interface EngineContext {
  db: Db;
  /** Defaults to "ENROLLED". */
  recipientMode?: RecipientMode;
  /**
   * Whether a campaign can be closed and its vault paid back to the creator. Unset or false:
   * what enters a vault stays in the coin.
   */
  refundsEnabled?: boolean;
  /** Whether coins paired with something other than SOL are handled at all. Off unless set. */
  pairingEnabled?: boolean;
  /**
   * Where a coin paired with something other than SOL is bought with its pair token: one venue
   * for the bonding curve and one for the coin's own pool after it. The first that supports the
   * coin's present state is used. Absent: such coins are not bought.
   */
  pairVenues?: PairVenue[];
  /** How a pair token is exchanged for SOL. Absent: pair tokens are never exchanged. */
  pairConverter?: PairConverter;
  /**
   * While set, only these wallets may launch or register a paired coin: the test phase, before
   * pairing is opened to everyone. Null or absent: no such limit.
   */
  pairCreators?: ReadonlySet<string> | null;
  /**
   * The checked list of pairs (see pairs.ts), as the worker last built it. Null or absent: no
   * pair has been checked, so no paired coin is launched or registered.
   */
  pairCatalogue?: () => Promise<PairCatalogue | null>;
  /** Where the pair picker's logos and market figures come from. Absent: it shows names only. */
  pairMarket?: PairMarketSource;
  /** The pair tokens Pump.fun lists, by mint. Only these are ever exchanged; anything else sent to a vault is left alone. */
  pairList?: () => Promise<ReadonlySet<string>>;
  /**
   * The central vault arrangement (see MAIN_TOKEN_MINT and CENTRAL_FEE_SHARE_BPS). Absent or
   * shareBps 0: every coin routes 100% of its creator fees to its own vault.
   */
  central?: { mainMint: string | null; shareBps: number };
  /** Coins run by the DAM engine (DAM_ENGINE_MINTS). The Igloo round runner never runs a round for one of them. */
  damMints?: ReadonlySet<string>;
  /** Where accrued creator fees are read from and collected. Absent: fees are never collected. */
  feeSource?: CreatorFeeSource;
  reader: ChainReader;
  signer: VaultSigner;
  /** Liquidity adapters in order of preference; the first that supports the token is used. */
  adapters: SwapAdapter[];
  events: EventPublisher;
  limits: EngineLimits;
  network: string;
  /** Returns the reasons spending is currently blocked; an empty list means execution is allowed. */
  executionBlocks: () => Promise<ExecutionBlock[]>;
  readPumpState: (mint: string) => Promise<PumpState>;
  now: () => Date;
  sleep?: (ms: number) => Promise<void>;
  logger: Logger;
  /** Test hook, called at named points so tests can simulate a process crash. */
  checkpoint?: (name: string) => void | Promise<void>;
}

export const DEFAULT_LIMITS: Omit<EngineLimits, "operationalReserveLamports" | "globalMaxRoundLamports" | "globalMaxDailyLamports" | "maxSlippageBps" | "maxPriceImpactBps" | "maxPriorityFeeMicroLamports"> = {
  priorityFeeMicroLamports: 10_000n,
  maxComputeUnits: 1_400_000,
  maxQuoteAgeMs: 15_000,
  maxCandidatesPerRound: 20_000,
};
