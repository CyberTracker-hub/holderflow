-- DAM.FUN: per-token dams. Additive only: five new tables, nothing existing is altered,
-- renamed or backfilled. Coins from before DAM are shown from the existing tables, read-only.
--
-- To take this migration back out (no on-chain action is undone by doing so):
--   DROP TABLE "DamFlag", "DamLock", "DamJob", "DamEvent", "DamConfig";
--   DELETE FROM "_hf_migrations" WHERE "name" = '20261227000000_dam';

CREATE TABLE "DamConfig" (
    "mint" TEXT NOT NULL,
    "launchKey" TEXT,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DamConfig_pkey" PRIMARY KEY ("mint")
);
CREATE UNIQUE INDEX "DamConfig_launchKey_key" ON "DamConfig"("launchKey");

CREATE TABLE "DamEvent" (
    "seq" BIGSERIAL NOT NULL,
    "key" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DamEvent_pkey" PRIMARY KEY ("seq")
);
-- One event per key: a payout, fill, deposit or lock reported twice is stored once.
CREATE UNIQUE INDEX "DamEvent_key_key" ON "DamEvent"("key");
CREATE INDEX "DamEvent_mint_seq_idx" ON "DamEvent"("mint", "seq");
CREATE INDEX "DamEvent_kind_at_idx" ON "DamEvent"("kind", "at");

-- A dam's history is append-only, like the ledger (function from 20261128000100).
CREATE TRIGGER "DamEvent_append_only"
  BEFORE UPDATE OR DELETE ON "DamEvent"
  FOR EACH ROW EXECUTE FUNCTION hf_reject_mutation();

CREATE TABLE "DamJob" (
    "key" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "reserved" DECIMAL(40,0) NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DamJob_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "DamJob_mint_idx" ON "DamJob"("mint");
CREATE INDEX "DamJob_state_idx" ON "DamJob"("state");
ALTER TABLE "DamJob" ADD CONSTRAINT "DamJob_reserved_nonnegative" CHECK ("reserved" >= 0);

CREATE TABLE "DamLock" (
    "mint" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DamLock_pkey" PRIMARY KEY ("mint")
);

CREATE TABLE "DamFlag" (
    "name" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DamFlag_pkey" PRIMARY KEY ("name")
);
