-- DAM.FUN on X Layer: the register of tokens launched through Flap with the DAM split.
-- Additive only: one new table, nothing existing is altered.
--
-- To take this migration back out (no on-chain action is undone by doing so):
--   DROP TABLE "XLayerToken";
--   DELETE FROM "_hf_migrations" WHERE "name" = '20261227020000_xlayer_tokens';

CREATE TABLE "XLayerToken" (
    "address" TEXT NOT NULL,
    "creator" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "meta" TEXT NOT NULL,
    "taxBuyBps" INTEGER NOT NULL,
    "taxSellBps" INTEGER NOT NULL,
    "txHash" TEXT NOT NULL,
    "firstBuyWei" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "XLayerToken_pkey" PRIMARY KEY ("address")
);

CREATE UNIQUE INDEX "XLayerToken_txHash_key" ON "XLayerToken"("txHash");
CREATE INDEX "XLayerToken_createdAt_idx" ON "XLayerToken"("createdAt");
