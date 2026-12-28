-- V2 phase 4: the Community Pick and Snowball Battles. Additive: two new tables.
-- Both are free and cosmetic. Nothing here holds or moves funds.

-- One vote per Resident per UTC day. The primary key is what enforces it.
CREATE TABLE IF NOT EXISTS "CommunityVote" (
  "residentId" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "mint" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CommunityVote_pkey" PRIMARY KEY ("residentId", "day"),
  CONSTRAINT "CommunityVote_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "CommunityVote_day_mint_idx" ON "CommunityVote"("day", "mint");

-- A thrown snowball. `slot` runs from 1 to the day's allowance; the unique index is what
-- stops a Resident from throwing more than that, however fast the requests arrive.
CREATE TABLE IF NOT EXISTS "SnowballThrow" (
  "id" BIGSERIAL NOT NULL,
  "residentId" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "slot" INTEGER NOT NULL,
  "target" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "points" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SnowballThrow_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SnowballThrow_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "SnowballThrow_residentId_day_slot_key" ON "SnowballThrow"("residentId", "day", "slot");
CREATE INDEX IF NOT EXISTS "SnowballThrow_day_target_idx" ON "SnowballThrow"("day", "target");
