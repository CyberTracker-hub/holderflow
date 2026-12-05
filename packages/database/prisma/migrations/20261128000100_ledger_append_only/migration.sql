-- Financial history is append-only. Corrections are made with ADJUSTMENT entries,
-- never by editing or deleting rows.

CREATE OR REPLACE FUNCTION hf_reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not permitted', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "LedgerEntry_append_only"
  BEFORE UPDATE OR DELETE ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION hf_reject_mutation();

CREATE TRIGGER "CampaignStateTransition_append_only"
  BEFORE UPDATE OR DELETE ON "CampaignStateTransition"
  FOR EACH ROW EXECUTE FUNCTION hf_reject_mutation();

CREATE TRIGGER "AuditLog_append_only"
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION hf_reject_mutation();

-- Amount sanity: deposits are inflows, spending entries are outflows.
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_sign_check" CHECK (
  ("type" IN ('DEPOSIT', 'SWAP_TOKEN_IN') AND "amount" > 0) OR
  ("type" IN ('SWAP_SOL_OUT', 'NETWORK_FEE', 'ACCOUNT_RENT', 'DISTRIBUTION_TOKEN_OUT', 'PROTOCOL_FEE', 'WITHDRAWAL') AND "amount" < 0) OR
  ("type" = 'ADJUSTMENT')
);

ALTER TABLE "FeeDeposit" ADD CONSTRAINT "FeeDeposit_amount_positive" CHECK ("amountLamports" > 0);
ALTER TABLE "DistributionRecipient" ADD CONSTRAINT "DistributionRecipient_amount_positive" CHECK ("amount" > 0);
