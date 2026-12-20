-- Vaults that buy their coin back, lock it and burn it.
ALTER TYPE "TxKind" ADD VALUE IF NOT EXISTS 'BURN';
ALTER TYPE "LedgerType" ADD VALUE IF NOT EXISTS 'TOKEN_BURN';
