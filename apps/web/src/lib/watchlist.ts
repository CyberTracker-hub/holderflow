"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * The coins a visitor follows ("My Village") and whether they asked for notifications.
 * Kept in this browser only: nothing about it is sent to the server, and it is not tied to a wallet.
 */
const KEY = "igloo.my-village.v1";
export const MAX_FOLLOWED = 30;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface Watchlist {
  mints: string[];
  notify: boolean;
  /** Followed coins the visitor does not want notifications about. */
  muted: string[];
}

const EMPTY: Watchlist = { mints: [], notify: false, muted: [] };
const listeners = new Set<() => void>();
/** Used when the browser refuses storage (private windows in some browsers): the list then lasts until the tab closes. */
let memory: string | null = null;
let seen: string | null | undefined;
let current: Watchlist = EMPTY;

function load(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return memory;
  }
}

/** The list as stored. The same object is returned until the stored text changes, as useSyncExternalStore requires. */
export function readWatchlist(): Watchlist {
  if (typeof window === "undefined") return EMPTY;
  const text = load();
  if (text === seen) return current;
  seen = text;
  try {
    const value = JSON.parse(text ?? "null") as { mints?: unknown; notify?: unknown; muted?: unknown } | null;
    const mints = Array.isArray(value?.mints) ? [...new Set(value.mints.filter((m): m is string => typeof m === "string" && MINT.test(m)))].slice(0, MAX_FOLLOWED) : [];
    const muted = Array.isArray(value?.muted) ? value.muted.filter((m): m is string => typeof m === "string" && mints.includes(m)) : [];
    current = { mints, notify: value?.notify === true, muted };
  } catch {
    current = EMPTY;
  }
  return current;
}

function save(next: Watchlist): void {
  const text = JSON.stringify(next);
  memory = text;
  try {
    window.localStorage.setItem(KEY, text);
  } catch {
    /* kept in memory instead */
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab of the site changed the list.
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useWatchlist() {
  const list = useSyncExternalStore(subscribe, readWatchlist, () => EMPTY);
  const toggle = useCallback((mint: string) => {
    const now = readWatchlist();
    if (now.mints.includes(mint)) save({ ...now, mints: now.mints.filter((m) => m !== mint), muted: now.muted.filter((m) => m !== mint) });
    else if (now.mints.length < MAX_FOLLOWED && MINT.test(mint)) save({ ...now, mints: [...now.mints, mint] });
  }, []);
  const setNotify = useCallback((notify: boolean) => save({ ...readWatchlist(), notify }), []);
  const toggleMuted = useCallback((mint: string) => {
    const now = readWatchlist();
    save({ ...now, muted: now.muted.includes(mint) ? now.muted.filter((m) => m !== mint) : [...now.muted, mint] });
  }, []);
  return { mints: list.mints, notify: list.notify, muted: list.muted, full: list.mints.length >= MAX_FOLLOWED, has: (mint: string) => list.mints.includes(mint), toggle, setNotify, toggleMuted };
}
