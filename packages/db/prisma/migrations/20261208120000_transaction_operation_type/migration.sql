-- Pluggy operationType: tells card bill payments from refunds and fees (docs/architecture.md).
ALTER TABLE "Transaction" ADD COLUMN "operationType" TEXT;

-- The POSTED row a sync took as a stale PENDING row's replacement: restores the row if it
-- comes back, and lets each POSTED row replace one row at most across syncs.
ALTER TABLE "Transaction" ADD COLUMN "replacedById" UUID;
CREATE INDEX "Transaction_replacedById_idx" ON "Transaction"("replacedById");

-- The sync (not a person) hid the row as replaced: only then is it shown again when it returns.
ALTER TABLE "Transaction" ADD COLUMN "hiddenBySync" BOOLEAN NOT NULL DEFAULT false;
