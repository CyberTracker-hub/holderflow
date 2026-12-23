"use client";

import type { AuthAction, RealtimeEvent } from "@holderflow/types";
import { useWallet } from "@solana/wallet-adapter-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import bs58 from "bs58";
import { useCallback, useEffect, useRef, useState } from "react";
import { API_URL, api } from "./api";

export interface Proof {
  address: string;
  message: string;
  signature: string;
}

/**
 * Asks the API for a single-use challenge and has the connected wallet sign it.
 * The wallet shows the full human-readable text; nothing is signed blindly.
 */
export function useProof() {
  const { publicKey, signMessage } = useWallet();
  return useCallback(
    async (action: AuthAction, resource?: string): Promise<Proof> => {
      if (!publicKey) throw new Error("Connect a wallet first.");
      if (!signMessage) throw new Error("This wallet cannot sign messages. Use a wallet that supports message signing.");
      const address = publicKey.toBase58();
      const { message } = await api<{ message: string }>("/v1/auth/challenge", { method: "POST", body: { address, action, resource } });
      const signature = await signMessage(new TextEncoder().encode(message));
      return { address, message, signature: bs58.encode(signature) };
    },
    [publicKey, signMessage],
  );
}

export function useSession() {
  const client = useQueryClient();
  const prove = useProof();
  const query = useQuery({ queryKey: ["session"], queryFn: () => api<{ address: string | null; expiresAt: string | null }>("/v1/auth/session"), staleTime: 60_000 });
  const signIn = useCallback(async () => {
    await api("/v1/auth/verify", { method: "POST", body: await prove("SIGN_IN") });
    await client.invalidateQueries({ queryKey: ["session"] });
  }, [client, prove]);
  const signOut = useCallback(async () => {
    await api("/v1/auth/logout", { method: "POST" });
    await client.invalidateQueries({ queryKey: ["session"] });
  }, [client]);
  return { address: query.data?.address ?? null, loading: query.isLoading, signIn, signOut };
}

export type LiveStatus = "connecting" | "live" | "reconnecting";

/**
 * Subscribes to the server-sent event stream. EventSource reconnects by itself and sends
 * Last-Event-ID, so the server replays whatever was missed. Events are de-duplicated by
 * sequence number.
 */
export function useLiveEvents(onEvent: (event: RealtimeEvent) => void): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const handler = useRef(onEvent);
  const lastSeq = useRef(0);
  useEffect(() => {
    handler.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    const source = new EventSource(`${API_URL}/v1/events`);
    const receive = (message: MessageEvent<string>) => {
      try {
        const event = JSON.parse(message.data) as RealtimeEvent;
        if (event.seq <= lastSeq.current) return;
        lastSeq.current = event.seq;
        handler.current(event);
      } catch {
        /* ignore malformed frames */
      }
    };
    const types = ["campaign.registered", "campaign.updated", "campaign.paused", "deposit.confirmed", "swap.confirmed", "round.started", "round.progress", "round.completed", "distribution.confirmed", "burn.confirmed", "refund.confirmed", "analytics.updated", "system.status"];
    for (const type of types) source.addEventListener(type, receive as EventListener);
    source.onopen = () => setStatus("live");
    source.onerror = () => setStatus("reconnecting");
    return () => source.close();
  }, []);

  return status;
}

/** Re-renders on an interval so relative timestamps stay honest. */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

/** Marks <html> while the tab is in the background, so the Village's looping animations can stop (see globals.css). */
export function useTabHiddenClass(): void {
  useEffect(() => {
    const set = () => document.documentElement.classList.toggle("tab-hidden", document.hidden);
    set();
    document.addEventListener("visibilitychange", set);
    return () => document.removeEventListener("visibilitychange", set);
  }, []);
}
