-- The provider's cleaned description, kept apart from the raw one so a read that omits either
-- never erases what the other said, and whether "descriptionRaw" holds the cleaned text because
-- the bank gave no raw one. Existing rows: cleaned text unknown, "descriptionRaw" taken as raw.
ALTER TABLE "Transaction" ADD COLUMN "descriptionClean" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "descriptionIsFallback" BOOLEAN NOT NULL DEFAULT false;
