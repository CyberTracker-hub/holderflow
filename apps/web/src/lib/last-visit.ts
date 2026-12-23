"use client";

import { useEffect, useState } from "react";

/**
 * When this browser last had the site open, for "while you were away". Kept in the browser only.
 * The earlier time is read once per page load, before it is replaced with the present.
 */
const KEY = "igloo.last-visit.v1";
let previous: string | null | undefined;

function stamp(): void {
  try {
    window.localStorage.setItem(KEY, new Date().toISOString());
  } catch {
    /* without storage there is no "last visit" to compare with */
  }
}

function capture(): string | null {
  if (previous !== undefined) return previous;
  try {
    const stored = window.localStorage.getItem(KEY);
    previous = stored && !Number.isNaN(Date.parse(stored)) ? stored : null;
  } catch {
    previous = null;
  }
  stamp();
  // While the site stays open the visit is still going on.
  window.setInterval(stamp, 60_000);
  return previous;
}

/** The time of the visit before this one, or null on a first visit (and on the server). */
export function useLastVisit(): string | null {
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => setValue(capture()), []);
  return value;
}
