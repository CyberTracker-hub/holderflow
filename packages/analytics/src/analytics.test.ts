import { describe, expect, it } from "vitest";
import { computeRetention, costPerRecipient, costPerRetainedRecipient, historicalUsdMicros } from "./index";

const t = (iso: string) => new Date(iso);

describe("retention", () => {
  const now = t("2026-11-28T12:00:00Z");
  const recipients = [
    // held at 24h
    { wallet: "a", distributedAt: t("2026-11-26T12:00:00Z"), snapshots: [{ observedAt: t("2026-11-27T12:05:00Z"), balance: 10n }] },
    // sold before 24h
    { wallet: "b", distributedAt: t("2026-11-26T12:00:00Z"), snapshots: [{ observedAt: t("2026-11-27T13:00:00Z"), balance: 0n }] },
    // window elapsed, but only an early snapshot exists → unobserved, not assumed
    { wallet: "c", distributedAt: t("2026-11-26T12:00:00Z"), snapshots: [{ observedAt: t("2026-11-26T13:00:00Z"), balance: 10n }] },
    // distributed 2h ago → not yet due for 24h
    { wallet: "d", distributedAt: t("2026-11-28T10:00:00Z"), snapshots: [] },
  ];

  it("counts only observed recipients in the denominator", () => {
    const r = computeRetention(recipients, "24h", now);
    expect(r).toMatchObject({ observed: 2, retained: 1, notYetDue: 1, unobserved: 1, rateBps: 5000n });
  });

  it("returns null instead of 0% or 100% when nothing is observable", () => {
    expect(computeRetention(recipients, "30d", now).rateBps).toBeNull();
  });
});

describe("cost metrics", () => {
  it("divides in integers and returns null for empty denominators", () => {
    expect(costPerRecipient(1_000_000n, 3)).toBe(333_333n);
    expect(costPerRecipient(1_000_000n, 0)).toBeNull();
    expect(costPerRetainedRecipient(1_000_000n, 2)).toBe(500_000n);
  });
});

describe("historical pricing", () => {
  const prices = [
    { observedAt: t("2026-11-01T00:00:00Z"), solUsdMicros: 100_000_000n },
    { observedAt: t("2026-11-28T00:00:00Z"), solUsdMicros: 200_000_000n },
  ];

  it("uses the observation closest to the event, not the current price", () => {
    expect(historicalUsdMicros(1_000_000_000n, t("2026-11-01T00:10:00Z"), prices)).toBe(100_000_000n);
  });

  it("returns null when no observation is close enough", () => {
    expect(historicalUsdMicros(1_000_000_000n, t("2026-11-10T00:00:00Z"), prices)).toBeNull();
  });
});
