import type { PublishableEvent, EventPublisher } from "@holderflow/engine";
import type { RealtimeEvent, RefundJob, RoundJob, VerifySignatureJob } from "@holderflow/types";
import type { Cache, EventHub, HealthProbe, JobQueue } from "./deps";

/** In-process implementations, used by the test suite. Production wiring (Redis, BullMQ) lives in main.ts. */

export class MemoryQueue implements JobQueue {
  readonly signatures: VerifySignatureJob[] = [];
  readonly rounds: RoundJob[] = [];
  async enqueueSignature(job: VerifySignatureJob): Promise<void> {
    if (!this.signatures.some((s) => s.signature === job.signature)) this.signatures.push(job);
  }
  async enqueueRound(job: RoundJob): Promise<void> {
    this.rounds.push(job);
  }
  readonly refunds: RefundJob[] = [];
  async enqueueRefund(job: RefundJob): Promise<void> {
    this.refunds.push(job);
  }
  async stats() {
    return {};
  }
}

export class MemoryHub implements EventHub, EventPublisher {
  private seq = 0;
  private readonly listeners = new Set<(event: RealtimeEvent) => void>();
  readonly log: RealtimeEvent[] = [];

  async publish(event: PublishableEvent): Promise<void> {
    const full: RealtimeEvent = { ...event, seq: ++this.seq, at: new Date().toISOString() };
    this.log.push(full);
    for (const listener of this.listeners) listener(full);
  }
  subscribe(listener: (event: RealtimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async backlog(afterSeq: number): Promise<RealtimeEvent[]> {
    return this.log.filter((e) => e.seq > afterSeq);
  }
}

export class MemoryCache implements Cache {
  private readonly values = new Map<string, { value: string; expiresAt: number }>();
  constructor(private readonly now: () => number = Date.now) {}
  async get(key: string): Promise<string | null> {
    const hit = this.values.get(key);
    return hit && hit.expiresAt > this.now() ? hit.value : null;
  }
  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.values.set(key, { value, expiresAt: this.now() + ttlSeconds * 1000 });
  }
}

export const memoryHealth: HealthProbe = { redis: async () => true, heartbeats: async () => ({}) };
