"use client";

import { useSyncExternalStore } from "react";

/**
 * The holiday look: falling snow and a string of lights on every igloo, from 23 December to
 * 1 January (UTC). It switches itself off after that. A visitor can turn it off; the choice is
 * kept in this browser.
 */
const KEY = "igloo.holiday.off";
const listeners = new Set<() => void>();
let off: boolean | null = null;

export function inSeason(now: Date): boolean {
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  return (month === 11 && day >= 23) || (month === 0 && day <= 1);
}

function isOff(): boolean {
  if (off === null) {
    try {
      off = window.localStorage.getItem(KEY) === "1";
    } catch {
      off = false;
    }
  }
  return off;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const state = (): "off-season" | "on" | "off" => (!inSeason(new Date()) ? "off-season" : isOff() ? "off" : "on");

/** "off-season" on the server and outside the dates, so nothing of the look is rendered there. */
export function useHoliday() {
  const now = useSyncExternalStore(subscribe, state, () => "off-season" as const);
  const toggle = () => {
    off = !isOff();
    try {
      window.localStorage.setItem(KEY, off ? "1" : "0");
    } catch {
      /* lasts until the tab closes */
    }
    for (const listener of listeners) listener();
  };
  return { season: now !== "off-season", on: now === "on", toggle };
}
