-- One POSTED row replaces one PENDING row at most. Built concurrently so the Transaction table
-- stays writable; a migration holding only this statement runs outside a transaction block.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "Transaction_replacedById_key" ON "Transaction"("replacedById");
