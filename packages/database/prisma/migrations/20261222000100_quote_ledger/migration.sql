-- Books for pair tokens: what a vault receives and spends in a token other than SOL and other
-- than the campaign's own coin (a coin paired with USDC earns its creator fees in USDC, and the
-- central vault receives its share in whatever each coin is paired with).
--
-- Kept in a table of its own, so the SOL and token books and every sum over them stay exactly
-- as they are. Amounts are signed base units of `mint`: positive into the vault, negative out.
CREATE TABLE "QuoteLedgerEntry" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "roundId" TEXT,
    "type" TEXT NOT NULL,
    "mint" TEXT NOT NULL,
    "amount" DECIMAL(40,0) NOT NULL,
    "signature" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "source" TEXT,
    "memo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuoteLedgerEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "QuoteLedgerEntry_type_check" CHECK ("type" IN ('DEPOSIT', 'SWAP_OUT', 'CONVERT_OUT', 'ADJUSTMENT')),
    CONSTRAINT "QuoteLedgerEntry_sign_check" CHECK (
      ("type" = 'DEPOSIT' AND "amount" > 0) OR
      ("type" IN ('SWAP_OUT', 'CONVERT_OUT') AND "amount" < 0) OR
      ("type" = 'ADJUSTMENT' AND "amount" <> 0)
    ),
    CONSTRAINT "QuoteLedgerEntry_mint_check" CHECK (char_length("mint") BETWEEN 32 AND 44)
);

CREATE UNIQUE INDEX "QuoteLedgerEntry_idempotencyKey_key" ON "QuoteLedgerEntry"("idempotencyKey");
CREATE INDEX "QuoteLedgerEntry_campaignId_mint_idx" ON "QuoteLedgerEntry"("campaignId", "mint");
CREATE INDEX "QuoteLedgerEntry_campaignId_createdAt_idx" ON "QuoteLedgerEntry"("campaignId", "createdAt");

ALTER TABLE "QuoteLedgerEntry" ADD CONSTRAINT "QuoteLedgerEntry_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "QuoteLedgerEntry" ADD CONSTRAINT "QuoteLedgerEntry_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "DistributionRound"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only, like the other financial history.
CREATE TRIGGER "QuoteLedgerEntry_append_only"
  BEFORE UPDATE OR DELETE ON "QuoteLedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION hf_reject_mutation();
