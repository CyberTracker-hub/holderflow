import type { ChallengeRecord, NonceStore } from "@holderflow/security";
import { REALTIME_BACKLOG_KEY, REALTIME_CHANNEL, REALTIME_SEQ_KEY, type RealtimeEvent } from "@holderflow/types";
import type { Redis } from "ioredis";
import type { EventPublisher, PublishableEvent } from "./context";

const BACKLOG_SIZE = 500;

/**
 * Publishes events to every API instance through Redis pub/sub. Each event gets a
 * monotonic sequence number and is kept in a capped backlog so reconnecting clients can
 * resume from `Last-Event-ID` without gaps.
 */
export class RedisEventPublisher implements EventPublisher {
  constructor(
    private readonly redis: Redis,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async publish(event: PublishableEvent): Promise<void> {
    const seq = await this.redis.incr(REALTIME_SEQ_KEY);
    const full: RealtimeEvent = { ...event, seq, at: this.now().toISOString() };
    const payload = JSON.stringify(full);
    await this.redis.multi().lpush(REALTIME_BACKLOG_KEY, payload).ltrim(REALTIME_BACKLOG_KEY, 0, BACKLOG_SIZE - 1).publish(REALTIME_CHANNEL, payload).exec();
  }
}

/** Events with seq greater than `afterSeq`, oldest first. */
export async function readEventBacklog(redis: Redis, afterSeq: number, limit = BACKLOG_SIZE): Promise<RealtimeEvent[]> {
  const raw = await redis.lrange(REALTIME_BACKLOG_KEY, 0, limit - 1);
  return raw
    .map((item) => JSON.parse(item) as RealtimeEvent)
    .filter((event) => event.seq > afterSeq)
    .reverse();
}

/** Single-use nonces. GETDEL makes consumption atomic across API instances. */
export class RedisNonceStore implements NonceStore {
  constructor(private readonly redis: Redis) {}

  async put(nonce: string, record: ChallengeRecord, ttlSeconds: number): Promise<void> {
    await this.redis.set(`hf:nonce:${nonce}`, JSON.stringify(record), "EX", ttlSeconds, "NX");
  }

  async take(nonce: string): Promise<ChallengeRecord | null> {
    const raw = await this.redis.getdel(`hf:nonce:${nonce}`);
    return raw ? (JSON.parse(raw) as ChallengeRecord) : null;
  }
}
