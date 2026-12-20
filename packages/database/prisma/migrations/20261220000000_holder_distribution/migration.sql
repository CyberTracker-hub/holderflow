-- Campaigns can pay holders in every round, so the same wallet may be paid in many rounds of
-- one campaign. Rows written for such rounds are marked "repeatable".
ALTER TABLE "DistributionRecipient" ADD COLUMN "repeatable" BOOLEAN NOT NULL DEFAULT false;

-- Unchanged guarantee for enrolled recipients: at most one distribution per campaign and wallet.
-- It now covers the rows that are not repeatable, which is every row written before this migration.
DROP INDEX IF EXISTS "DistributionRecipient_campaignId_wallet_key";
CREATE UNIQUE INDEX "DistributionRecipient_once_per_campaign_key" ON "DistributionRecipient"("campaignId", "wallet") WHERE NOT "repeatable";

-- For every recipient, of either kind: at most once per round.
CREATE UNIQUE INDEX "DistributionRecipient_roundId_wallet_key" ON "DistributionRecipient"("roundId", "wallet");
CREATE INDEX "DistributionRecipient_campaignId_wallet_idx" ON "DistributionRecipient"("campaignId", "wallet");
