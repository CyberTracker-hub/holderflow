-- V2 phase 2: Igloo Residents. Additive: three new tables, nothing existing is changed.
-- A Resident is a wallet that signed in and held enough of the main token when it was
-- checked. The tables hold cosmetic progress only; no funds, no ledger rows.
CREATE TABLE IF NOT EXISTS "Resident" (
  "id" TEXT NOT NULL,
  "wallet" TEXT NOT NULL,
  "number" SERIAL NOT NULL,
  "joinedAt" TIMESTAMP(3) NOT NULL,
  -- Seconds between two consecutive checks that both found enough tokens. Only ever grows.
  "qualifiedSeconds" BIGINT NOT NULL DEFAULT 0,
  "qualifies" BOOLEAN NOT NULL DEFAULT true,
  "lastBalance" DECIMAL(40, 0) NOT NULL DEFAULT 0,
  "lastCheckedAt" TIMESTAMP(3) NOT NULL,
  "pausedAt" TIMESTAMP(3),
  "pauses" INTEGER NOT NULL DEFAULT 0,
  "cosmetics" JSONB NOT NULL DEFAULT '{}',
  "showWallet" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "Resident_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Resident_wallet_key" ON "Resident"("wallet");
CREATE UNIQUE INDEX IF NOT EXISTS "Resident_number_key" ON "Resident"("number");
CREATE INDEX IF NOT EXISTS "Resident_lastCheckedAt_idx" ON "Resident"("lastCheckedAt");
CREATE INDEX IF NOT EXISTS "Resident_qualifiedSeconds_idx" ON "Resident"("qualifiedSeconds");

-- The holding history: one row when a wallet moves in and one each time it drops below or
-- climbs back over the line. Routine checks that change nothing are not logged.
CREATE TABLE IF NOT EXISTS "ResidentEvent" (
  "id" BIGSERIAL NOT NULL,
  "residentId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "balance" DECIMAL(40, 0) NOT NULL,
  "required" DECIMAL(40, 0) NOT NULL,
  "at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ResidentEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ResidentEvent_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ResidentEvent_residentId_at_idx" ON "ResidentEvent"("residentId", "at");

CREATE TABLE IF NOT EXISTS "ResidentAchievement" (
  "residentId" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "earnedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ResidentAchievement_pkey" PRIMARY KEY ("residentId", "key"),
  CONSTRAINT "ResidentAchievement_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
