-- A vault exchanging a pair token it holds for SOL (the central vault's share of a paired coin's
-- fees; a paired coin's vault topping up the SOL it pays network fees with).
ALTER TYPE "TxKind" ADD VALUE IF NOT EXISTS 'PAIR_CONVERSION';
