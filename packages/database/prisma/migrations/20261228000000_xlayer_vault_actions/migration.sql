-- The Big DAM's vault on X Layer: a record of each buy and each burn it has sent.
-- Additive: one new table, nothing existing is changed.
-- To take it back out:  DROP TABLE "XLayerVaultAction";
CREATE TABLE "XLayerVaultAction" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "okbWei" TEXT NOT NULL,
    "tokens" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "XLayerVaultAction_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "XLayerVaultAction_txHash_key" ON "XLayerVaultAction"("txHash");
CREATE INDEX "XLayerVaultAction_createdAt_idx" ON "XLayerVaultAction"("createdAt");
CREATE INDEX "XLayerVaultAction_status_idx" ON "XLayerVaultAction"("status");
