-- A burn is an outflow of tokens. (Separate migration: a new enum value cannot be used in the
-- transaction that adds it.)
ALTER TABLE "LedgerEntry" DROP CONSTRAINT "LedgerEntry_sign_check";
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_sign_check" CHECK (
  ("type" IN ('DEPOSIT', 'SWAP_TOKEN_IN') AND "amount" > 0) OR
  ("type" IN ('SWAP_SOL_OUT', 'NETWORK_FEE', 'ACCOUNT_RENT', 'DISTRIBUTION_TOKEN_OUT', 'PROTOCOL_FEE', 'WITHDRAWAL') AND "amount" < 0) OR
  ("type" = 'TOKEN_BURN' AND "asset" = 'TOKEN' AND "amount" < 0) OR
  ("type" = 'ADJUSTMENT')
);
