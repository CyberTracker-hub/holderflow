import type { RealtimeEvent } from "@holderflow/types";
import type { FastifyInstance } from "fastify";
import type { ApiDeps } from "../deps";
import { HttpError } from "../http";

const MAX_CONNECTIONS = 2_000;
const MAX_PER_IP = 8;
const HEARTBEAT_MS = 20_000;
/** Events buffered for a client that is not draining its socket before it is disconnected. */
const MAX_QUEUED = 100;

/**
 * Live updates over Server-Sent Events. Each event carries a monotonic `id`, so a
 * reconnecting browser (EventSource reconnects on its own) resumes from Last-Event-ID
 * and receives what it missed from the Redis backlog. Only public event types are sent.
 */
export function registerEventRoutes(app: FastifyInstance, deps: ApiDeps): void {
  let total = 0;
  const perIp = new Map<string, number>();

  app.get("/v1/events", async (request, reply) => {
    const ip = request.ip;
    if (total >= MAX_CONNECTIONS || (perIp.get(ip) ?? 0) >= MAX_PER_IP) throw new HttpError(429, "TOO_MANY_CONNECTIONS", "Too many live connections.");
    total++;
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);

    const raw = reply.raw;
    reply.hijack();
    const origin = request.headers.origin;
    raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      ...(origin && allowedOrigins(deps).includes(origin) ? { "access-control-allow-origin": origin, vary: "Origin" } : {}),
    });

    let queued = 0;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      total--;
      const remaining = (perIp.get(ip) ?? 1) - 1;
      if (remaining <= 0) perIp.delete(ip);
      else perIp.set(ip, remaining);
      raw.end();
    };
    const write = (chunk: string) => {
      if (closed) return;
      if (queued > MAX_QUEUED) return close(); // slow consumer: drop it rather than buffer without bound
      queued++;
      const flushed = raw.write(chunk, () => void queued--);
      if (!flushed) raw.once("drain", () => (queued = 0));
    };
    const send = (event: RealtimeEvent) => write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

    const unsubscribe = deps.hub.subscribe(send);
    const heartbeat = setInterval(() => write(`: heartbeat ${Date.now()}\n\n`), HEARTBEAT_MS);
    request.raw.on("close", close);

    write("retry: 3000\n\n");
    const lastId = Number(request.headers["last-event-id"] ?? (request.query as { lastEventId?: string }).lastEventId ?? 0);
    if (Number.isFinite(lastId) && lastId > 0) {
      for (const event of await deps.hub.backlog(lastId).catch(() => [])) send(event);
    }
  });
}

export const allowedOrigins = (deps: ApiDeps): string[] => [new URL(deps.env.NEXT_PUBLIC_APP_URL).origin, new URL(deps.env.ADMIN_APP_URL).origin, ...(deps.env.IGLOO_DOMAIN ? [`https://${deps.env.IGLOO_DOMAIN}`] : [])];
