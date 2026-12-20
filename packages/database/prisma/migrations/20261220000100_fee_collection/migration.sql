-- A transaction in which a vault collects its coin's Pump.fun creator fees.
ALTER TYPE "TxKind" ADD VALUE IF NOT EXISTS 'FEE_COLLECTION';
