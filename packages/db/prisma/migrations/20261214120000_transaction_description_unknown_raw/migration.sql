-- Rows stored before "descriptionClean" existed may hold the provider's cleaned text in
-- "descriptionRaw" (the bank sent no raw one), and the previous migration took it as raw. That
-- is not known either way: null marks it, so a later read's cleaned text can replace a generic
-- one ("Compra a vista") that carries no refund or payment wording. A row a sync read again since
-- then with a raw and a different cleaned text was settled by that read and stays as it is. A
-- read that brought only the generic cleaned text stored it as both texts, so equal texts still
-- count as unsettled.
ALTER TABLE "Transaction" ALTER COLUMN "descriptionIsFallback" DROP NOT NULL;

DO $$
BEGIN
  IF to_regclass('"_prisma_migrations"') IS NOT NULL THEN
    UPDATE "Transaction"
    SET "descriptionIsFallback" = NULL
    WHERE "source" = 'PROVIDER'
      AND "descriptionIsFallback" = false
      AND ("descriptionClean" IS NULL OR "descriptionClean" = "descriptionRaw")
      AND "createdAt" < (
        SELECT "finished_at"
        FROM "_prisma_migrations"
        WHERE "migration_name" = '20261210120100_transaction_description_clean'
          AND "rolled_back_at" IS NULL
        ORDER BY "finished_at" DESC
        LIMIT 1
      );
  END IF;
END $$;
