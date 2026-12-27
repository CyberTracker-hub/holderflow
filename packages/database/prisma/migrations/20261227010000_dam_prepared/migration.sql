-- DAM.FUN: signed transactions of the DAM cycle runner, kept until their outcome is known.
-- Additive only: one new table, nothing existing is altered.
--
-- To take this migration back out (no on-chain action is undone by doing so):
--   DROP TABLE "DamPrepared";
--   DELETE FROM "_hf_migrations" WHERE "name" = '20261227010000_dam_prepared';

CREATE TABLE "DamPrepared" (
    "key" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DamPrepared_pkey" PRIMARY KEY ("key")
);

CREATE UNIQUE INDEX "DamPrepared_signature_key" ON "DamPrepared"("signature");
CREATE INDEX "DamPrepared_mint_idx" ON "DamPrepared"("mint");
