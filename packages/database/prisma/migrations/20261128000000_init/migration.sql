-- CreateEnum
CREATE TYPE "CampaignState" AS ENUM ('DRAFT', 'VERIFYING', 'AWAITING_FUNDS', 'READY', 'QUOTING', 'PURCHASING', 'PURCHASE_CONFIRMED', 'SELECTING_RECIPIENTS', 'DISTRIBUTING', 'RECONCILING', 'COMPLETED', 'PAUSED', 'FAILED', 'CLOSED');

-- CreateEnum
CREATE TYPE "DepositSource" AS ENUM ('VERIFIED_CREATOR_FEE', 'DIRECT_DEPOSIT', 'UNCLASSIFIED');

-- CreateEnum
CREATE TYPE "CommitmentLevel" AS ENUM ('CONFIRMED', 'FINALIZED');

-- CreateEnum
CREATE TYPE "RoundStatus" AS ENUM ('PLANNED', 'PURCHASING', 'PURCHASED', 'SELECTING', 'DISTRIBUTING', 'RECONCILING', 'COMPLETED', 'DEFERRED', 'FAILED');

-- CreateEnum
CREATE TYPE "RecipientStatus" AS ENUM ('SELECTED', 'SUBMITTED', 'CONFIRMED', 'FAILED');

-- CreateEnum
CREATE TYPE "TxKind" AS ENUM ('SWAP', 'DISTRIBUTION_BATCH', 'REFUND');

-- CreateEnum
CREATE TYPE "TxStatus" AS ENUM ('BUILT', 'SUBMITTED', 'CONFIRMED', 'FINALIZED', 'FAILED', 'EXPIRED', 'AMBIGUOUS');

-- CreateEnum
CREATE TYPE "SwapStatus" AS ENUM ('QUOTED', 'REJECTED', 'SUBMITTED', 'CONFIRMED', 'FAILED', 'AMBIGUOUS');

-- CreateEnum
CREATE TYPE "LedgerType" AS ENUM ('DEPOSIT', 'SWAP_SOL_OUT', 'SWAP_TOKEN_IN', 'NETWORK_FEE', 'ACCOUNT_RENT', 'DISTRIBUTION_TOKEN_OUT', 'PROTOCOL_FEE', 'WITHDRAWAL', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "LedgerAsset" AS ENUM ('SOL', 'TOKEN');

-- CreateEnum
CREATE TYPE "ConsentStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "VaultCustody" AS ENUM ('CUSTODIAL_ISOLATED_SIGNER', 'PROGRAM_CONTROLLED');

-- CreateEnum
CREATE TYPE "AdminRoleKind" AS ENUM ('OWNER', 'OPERATOR', 'VIEWER');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'ACTIVE', 'COMPLETED', 'FAILED', 'DEAD');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "plan" TEXT NOT NULL DEFAULT 'FREE',
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Wallet" (
    "address" TEXT NOT NULL,
    "userId" TEXT,
    "firstSeenAt" TIMESTAMP(3),
    "lastActiveAt" TIMESTAMP(3),
    "observedTxCount" INTEGER NOT NULL DEFAULT 0,
    "isPlainWallet" BOOLEAN,
    "accountCheckedAt" TIMESTAMP(3),
    "denylisted" BOOLEAN NOT NULL DEFAULT false,
    "denylistReason" TEXT,
    "underReview" BOOLEAN NOT NULL DEFAULT false,
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("address")
);

-- CreateTable
CREATE TABLE "WalletConsent" (
    "id" TEXT NOT NULL,
    "walletAddress" TEXT NOT NULL,
    "status" "ConsentStatus" NOT NULL DEFAULT 'ACTIVE',
    "scope" TEXT NOT NULL DEFAULT 'ALL_CAMPAIGNS',
    "signedMessage" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokeMessage" TEXT,
    "revokeSignature" TEXT,
    CONSTRAINT "WalletConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletActivity" (
    "id" TEXT NOT NULL,
    "walletAddress" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "slot" BIGINT NOT NULL,
    "blockTime" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WalletActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Token" (
    "mint" TEXT NOT NULL,
    "name" TEXT,
    "symbol" TEXT,
    "decimals" INTEGER NOT NULL,
    "tokenProgram" TEXT NOT NULL,
    "supply" DECIMAL(40,0) NOT NULL,
    "logoUri" TEXT,
    "metadataUri" TEXT,
    "mintAuthority" TEXT,
    "freezeAuthority" TEXT,
    "extensions" JSONB NOT NULL DEFAULT '[]',
    "venue" TEXT NOT NULL,
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "validatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Token_pkey" PRIMARY KEY ("mint")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "creatorWallet" TEXT NOT NULL,
    "state" "CampaignState" NOT NULL DEFAULT 'DRAFT',
    "pauseRequested" BOOLEAN NOT NULL DEFAULT false,
    "pausedBy" TEXT,
    "creatorEvidence" JSONB NOT NULL,
    "riskDisclosureVersion" TEXT NOT NULL,
    "roundCount" INTEGER NOT NULL DEFAULT 0,
    "lastRoundAt" TIMESTAMP(3),
    "nextEligibleAt" TIMESTAMP(3),
    "lastEvaluatedAt" TIMESTAMP(3),
    "lastDeferReason" TEXT,
    "lockToken" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignSettings" (
    "campaignId" TEXT NOT NULL,
    "feeAllocationBps" INTEGER NOT NULL,
    "minRoundLamports" BIGINT NOT NULL,
    "minValuePerRecipientLamports" BIGINT NOT NULL,
    "maxRecipientsPerRound" INTEGER NOT NULL,
    "maxRoundLamports" BIGINT NOT NULL,
    "maxDailyLamports" BIGINT,
    "maxPriceImpactBps" INTEGER NOT NULL,
    "slippageBps" INTEGER NOT NULL,
    "maxCostToValueBps" INTEGER NOT NULL,
    "intervalSeconds" INTEGER NOT NULL,
    "minTransactionCount" INTEGER NOT NULL,
    "minWalletAgeDays" INTEGER NOT NULL,
    "activeWithinDays" INTEGER NOT NULL,
    "startAt" TIMESTAMP(3),
    "stopAt" TIMESTAMP(3),
    "stopAfterTotalLamports" BIGINT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CampaignSettings_pkey" PRIMARY KEY ("campaignId")
);

-- CreateTable
CREATE TABLE "CampaignVault" (
    "campaignId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "custody" "VaultCustody" NOT NULL,
    "signerKeyId" TEXT NOT NULL,
    "lastSeenSignature" TEXT,
    "confirmedBalanceLamports" BIGINT NOT NULL DEFAULT 0,
    "balanceObservedAt" TIMESTAMP(3),
    "balanceObservedSlot" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CampaignVault_pkey" PRIMARY KEY ("campaignId")
);

-- CreateTable
CREATE TABLE "FeeDeposit" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "source" "DepositSource" NOT NULL,
    "sourceWallet" TEXT,
    "amountLamports" BIGINT NOT NULL,
    "slot" BIGINT NOT NULL,
    "blockTime" TIMESTAMP(3),
    "commitment" "CommitmentLevel" NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FeeDeposit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DistributionRound" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "status" "RoundStatus" NOT NULL DEFAULT 'PLANNED',
    "trigger" TEXT NOT NULL,
    "availableLamports" BIGINT NOT NULL,
    "budgetLamports" BIGINT NOT NULL,
    "purchaseLamports" BIGINT NOT NULL DEFAULT 0,
    "solSpentLamports" BIGINT NOT NULL DEFAULT 0,
    "feesLamports" BIGINT NOT NULL DEFAULT 0,
    "rentLamports" BIGINT NOT NULL DEFAULT 0,
    "tokensPurchased" DECIMAL(40,0),
    "tokensDistributed" DECIMAL(40,0) NOT NULL DEFAULT 0,
    "eligibleCount" INTEGER NOT NULL DEFAULT 0,
    "plannedRecipients" INTEGER NOT NULL DEFAULT 0,
    "confirmedRecipients" INTEGER NOT NULL DEFAULT 0,
    "amountPerRecipient" DECIMAL(40,0),
    "selectionAlgorithm" TEXT,
    "selectionSeed" TEXT,
    "eligibleSetHash" TEXT,
    "eligibleSnapshot" JSONB,
    "deferReason" TEXT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "DistributionRound_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DistributionRecipient" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "amount" DECIMAL(40,0) NOT NULL,
    "status" "RecipientStatus" NOT NULL DEFAULT 'SELECTED',
    "batchIndex" INTEGER,
    "signature" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "failure" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DistributionRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SwapExecution" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "inputLamports" BIGINT NOT NULL,
    "expectedOut" DECIMAL(40,0) NOT NULL,
    "minOut" DECIMAL(40,0) NOT NULL,
    "actualOut" DECIMAL(40,0),
    "priceImpactBps" INTEGER,
    "slippageBps" INTEGER NOT NULL,
    "quoteFetchedAt" TIMESTAMP(3) NOT NULL,
    "routeSummary" JSONB NOT NULL,
    "status" "SwapStatus" NOT NULL,
    "rejection" TEXT,
    "signature" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SwapExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlockchainTransaction" (
    "id" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "campaignId" TEXT,
    "roundId" TEXT,
    "kind" "TxKind" NOT NULL,
    "status" "TxStatus" NOT NULL,
    "batchIndex" INTEGER,
    "slot" BIGINT,
    "blockTime" TIMESTAMP(3),
    "feeLamports" BIGINT,
    "lastValidBlockHeight" BIGINT,
    "error" TEXT,
    "submittedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BlockchainTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TokenBalanceSnapshot" (
    "id" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "balance" DECIMAL(40,0) NOT NULL,
    "slot" BIGINT,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TokenBalanceSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceSnapshot" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "quote" TEXT NOT NULL,
    "price" DECIMAL(40,18) NOT NULL,
    "source" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PriceSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsSnapshot" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AnalyticsSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "roundId" TEXT,
    "type" "LedgerType" NOT NULL,
    "asset" "LedgerAsset" NOT NULL,
    "amount" DECIMAL(40,0) NOT NULL,
    "signature" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "memo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignStateTransition" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "fromState" "CampaignState" NOT NULL,
    "toState" "CampaignState" NOT NULL,
    "trigger" TEXT NOT NULL,
    "jobId" TEXT,
    "roundId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CampaignStateTransition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkerJob" (
    "id" TEXT NOT NULL,
    "queue" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "campaignId" TEXT,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "WorkerJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "wallet" TEXT,
    "campaignId" TEXT,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "actorWallet" TEXT,
    "actorRole" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SystemConfiguration" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SystemConfiguration_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AdministrativeRole" (
    "id" TEXT NOT NULL,
    "wallet" TEXT NOT NULL,
    "role" "AdminRoleKind" NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "AdministrativeRole_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_mint_key" ON "Campaign"("mint");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignVault_address_key" ON "CampaignVault"("address");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignVault_signerKeyId_key" ON "CampaignVault"("signerKeyId");

-- CreateIndex
CREATE UNIQUE INDEX "SwapExecution_roundId_key" ON "SwapExecution"("roundId");

-- CreateIndex
CREATE UNIQUE INDEX "BlockchainTransaction_signature_key" ON "BlockchainTransaction"("signature");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerEntry_idempotencyKey_key" ON "LedgerEntry"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "AdministrativeRole_wallet_key" ON "AdministrativeRole"("wallet");

-- CreateIndex
CREATE INDEX "Wallet_userId_idx" ON "Wallet"("userId");

-- CreateIndex
CREATE INDEX "WalletConsent_walletAddress_status_idx" ON "WalletConsent"("walletAddress", "status");

-- CreateIndex
CREATE INDEX "WalletConsent_status_expiresAt_idx" ON "WalletConsent"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "WalletActivity_walletAddress_blockTime_idx" ON "WalletActivity"("walletAddress", "blockTime");

-- CreateIndex
CREATE UNIQUE INDEX "WalletActivity_walletAddress_signature_key" ON "WalletActivity"("walletAddress", "signature");

-- CreateIndex
CREATE INDEX "Campaign_state_idx" ON "Campaign"("state");

-- CreateIndex
CREATE INDEX "Campaign_creatorWallet_idx" ON "Campaign"("creatorWallet");

-- CreateIndex
CREATE INDEX "Campaign_createdAt_idx" ON "Campaign"("createdAt");

-- CreateIndex
CREATE INDEX "FeeDeposit_campaignId_processedAt_idx" ON "FeeDeposit"("campaignId", "processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FeeDeposit_campaignId_signature_key" ON "FeeDeposit"("campaignId", "signature");

-- CreateIndex
CREATE INDEX "DistributionRound_campaignId_startedAt_idx" ON "DistributionRound"("campaignId", "startedAt");

-- CreateIndex
CREATE INDEX "DistributionRound_status_idx" ON "DistributionRound"("status");

-- CreateIndex
CREATE UNIQUE INDEX "DistributionRound_campaignId_number_key" ON "DistributionRound"("campaignId", "number");

-- CreateIndex
CREATE INDEX "DistributionRecipient_roundId_status_idx" ON "DistributionRecipient"("roundId", "status");

-- CreateIndex
CREATE INDEX "DistributionRecipient_wallet_idx" ON "DistributionRecipient"("wallet");

-- CreateIndex
CREATE INDEX "DistributionRecipient_campaignId_confirmedAt_idx" ON "DistributionRecipient"("campaignId", "confirmedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DistributionRecipient_campaignId_wallet_key" ON "DistributionRecipient"("campaignId", "wallet");

-- CreateIndex
CREATE INDEX "SwapExecution_campaignId_createdAt_idx" ON "SwapExecution"("campaignId", "createdAt");

-- CreateIndex
CREATE INDEX "BlockchainTransaction_campaignId_createdAt_idx" ON "BlockchainTransaction"("campaignId", "createdAt");

-- CreateIndex
CREATE INDEX "BlockchainTransaction_roundId_idx" ON "BlockchainTransaction"("roundId");

-- CreateIndex
CREATE INDEX "BlockchainTransaction_status_idx" ON "BlockchainTransaction"("status");

-- CreateIndex
CREATE INDEX "TokenBalanceSnapshot_mint_wallet_observedAt_idx" ON "TokenBalanceSnapshot"("mint", "wallet", "observedAt");

-- CreateIndex
CREATE INDEX "TokenBalanceSnapshot_mint_observedAt_idx" ON "TokenBalanceSnapshot"("mint", "observedAt");

-- CreateIndex
CREATE INDEX "PriceSnapshot_asset_quote_observedAt_idx" ON "PriceSnapshot"("asset", "quote", "observedAt");

-- CreateIndex
CREATE INDEX "AnalyticsSnapshot_campaignId_computedAt_idx" ON "AnalyticsSnapshot"("campaignId", "computedAt");

-- CreateIndex
CREATE INDEX "LedgerEntry_campaignId_createdAt_idx" ON "LedgerEntry"("campaignId", "createdAt");

-- CreateIndex
CREATE INDEX "LedgerEntry_campaignId_asset_idx" ON "LedgerEntry"("campaignId", "asset");

-- CreateIndex
CREATE INDEX "CampaignStateTransition_campaignId_createdAt_idx" ON "CampaignStateTransition"("campaignId", "createdAt");

-- CreateIndex
CREATE INDEX "WorkerJob_status_createdAt_idx" ON "WorkerJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "WorkerJob_campaignId_idx" ON "WorkerJob"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkerJob_queue_jobId_key" ON "WorkerJob"("queue", "jobId");

-- CreateIndex
CREATE INDEX "Notification_wallet_createdAt_idx" ON "Notification"("wallet", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_targetType_targetId_createdAt_idx" ON "AuditLog"("targetType", "targetId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_actorWallet_createdAt_idx" ON "AuditLog"("actorWallet", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");

-- AddForeignKey
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletConsent" ADD CONSTRAINT "WalletConsent_walletAddress_fkey" FOREIGN KEY ("walletAddress") REFERENCES "Wallet"("address") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletActivity" ADD CONSTRAINT "WalletActivity_walletAddress_fkey" FOREIGN KEY ("walletAddress") REFERENCES "Wallet"("address") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_mint_fkey" FOREIGN KEY ("mint") REFERENCES "Token"("mint") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSettings" ADD CONSTRAINT "CampaignSettings_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignVault" ADD CONSTRAINT "CampaignVault_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeDeposit" ADD CONSTRAINT "FeeDeposit_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DistributionRound" ADD CONSTRAINT "DistributionRound_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DistributionRecipient" ADD CONSTRAINT "DistributionRecipient_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DistributionRecipient" ADD CONSTRAINT "DistributionRecipient_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "DistributionRound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SwapExecution" ADD CONSTRAINT "SwapExecution_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SwapExecution" ADD CONSTRAINT "SwapExecution_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "DistributionRound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlockchainTransaction" ADD CONSTRAINT "BlockchainTransaction_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlockchainTransaction" ADD CONSTRAINT "BlockchainTransaction_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "DistributionRound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsSnapshot" ADD CONSTRAINT "AnalyticsSnapshot_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "DistributionRound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignStateTransition" ADD CONSTRAINT "CampaignStateTransition_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
