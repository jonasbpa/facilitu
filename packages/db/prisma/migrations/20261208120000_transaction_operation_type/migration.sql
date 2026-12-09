-- Pluggy operationType: tells card bill payments from refunds and fees (docs/architecture.md).
ALTER TABLE "Transaction" ADD COLUMN "operationType" TEXT;

-- The institution's own id (Pluggy providerId, Open Finance): tells a restated transaction from
-- a different one.
ALTER TABLE "Transaction" ADD COLUMN "providerId" TEXT;

-- The POSTED row a sync took as a stale PENDING row's replacement: restores the row if it
-- comes back, and lets each POSTED row replace one row at most across syncs. Its unique index
-- is built concurrently by the next migration, so writes are not blocked meanwhile.
ALTER TABLE "Transaction" ADD COLUMN "replacedById" UUID;

-- The sync (not a person) hid the row as replaced: only then is it shown again when it returns.
ALTER TABLE "Transaction" ADD COLUMN "hiddenBySync" BOOLEAN NOT NULL DEFAULT false;

-- Payments the provider lists on a bill (Pluggy payments[]): { externalId, date, amountCents }.
ALTER TABLE "CreditCardBill" ADD COLUMN "payments" JSONB NOT NULL DEFAULT '[]';
