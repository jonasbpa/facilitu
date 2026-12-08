-- Pluggy operationType: tells card bill payments from refunds and fees (docs/architecture.md).
ALTER TABLE "Transaction" ADD COLUMN "operationType" TEXT;
