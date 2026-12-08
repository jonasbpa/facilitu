-- Pluggy operationType: tells card bill payments from refunds and fees (docs/architecture.md).
ALTER TABLE "Transaction" ADD COLUMN "operationType" TEXT;

-- When a sync ignored a stale PENDING row (not a person), so it is restored if it comes back.
ALTER TABLE "Transaction" ADD COLUMN "autoIgnoredAt" TIMESTAMP(3);
