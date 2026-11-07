-- Null = not reviewed yet; false = reviewed and not deductible. Existing false rows were never
-- reviewed, so they become null and stay IRPF candidates.
ALTER TABLE "Transaction" ALTER COLUMN "taxDeductible" DROP NOT NULL,
ALTER COLUMN "taxDeductible" DROP DEFAULT;

UPDATE "Transaction" SET "taxDeductible" = NULL WHERE "taxDeductible" = false;
