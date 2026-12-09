-- The institution's own id (Pluggy providerId, Open Finance): tells a restated transaction from
-- a different one. Idempotent: a database that already has it (an earlier build of this
-- change added it to the previous migration) is left as is.
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "providerId" TEXT;
