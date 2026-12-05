import type { AdminRole, Env } from "@holderflow/config";
import type { EngineContext } from "@holderflow/engine";
import type { NonceStore } from "@holderflow/security";
import type { RealtimeEvent, RefundJob, RoundJob, VerifySignatureJob } from "@holderflow/types";

export interface JobQueue {
  enqueueSignature(job: VerifySignatureJob): Promise<void>;
  enqueueRound(job: RoundJob): Promise<void>;
  /** Returns a closed campaign's remaining funds to its creator. */
  enqueueRefund(job: RefundJob): Promise<void>;
  /** Waiting / active / failed counts per queue, for the admin dashboard. */
  stats(): Promise<Record<string, { waiting: number; active: number; delayed: number; failed: number; completed: number }>>;
}

export interface EventHub {
  /** Registers a listener for live events; returns the unsubscribe function. */
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
  /** Events after `seq`, oldest first, for clients resuming with Last-Event-ID. */
  backlog(afterSeq: number): Promise<RealtimeEvent[]>;
}

export interface Cache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export interface MetadataStorage {
  readonly id: string;
  /** Stores an image and its token metadata document and returns the public metadata URI. */
  put(input: { image: Buffer; contentType: string; document: Record<string, unknown> }): Promise<{ uri: string; imageUri: string }>;
  get(key: string): Promise<{ body: Buffer; contentType: string } | null>;
}

export interface HealthProbe {
  redis(): Promise<boolean>;
  /** Last heartbeat timestamps written by the worker and indexer processes. */
  heartbeats(): Promise<Record<string, string | null>>;
}

export interface ApiDeps {
  env: Env;
  ctx: EngineContext;
  nonces: NonceStore;
  queue: JobQueue;
  hub: EventHub;
  cache: Cache;
  metadata: MetadataStorage | null;
  health: HealthProbe;
  adminWallets: Map<string, AdminRole>;
  inactive: string[];
  logger?: boolean;
}
