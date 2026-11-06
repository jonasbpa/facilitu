-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "billsSyncedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CreditCardBill" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "externalId" TEXT NOT NULL,
    "dueDate" DATE NOT NULL,
    "totalCents" BIGINT NOT NULL,
    "minimumPaymentCents" BIGINT,
    "financeChargesCents" BIGINT NOT NULL DEFAULT 0,
    "financeCharges" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditCardBill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CreditCardBill_workspaceId_idx" ON "CreditCardBill"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "CreditCardBill_accountId_externalId_key" ON "CreditCardBill"("accountId", "externalId");

-- AddForeignKey
ALTER TABLE "CreditCardBill" ADD CONSTRAINT "CreditCardBill_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditCardBill" ADD CONSTRAINT "CreditCardBill_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security (ADR 0004): bills follow their account, so a private card's bills are
-- visible only to its owner. Grants come from the default privileges of the first migration.
ALTER TABLE "CreditCardBill" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "CreditCardBill"
  USING (
    "workspaceId" = app_workspace_id()
    AND EXISTS (SELECT 1 FROM "Account" a WHERE a."id" = "accountId")
  )
  WITH CHECK (
    "workspaceId" = app_workspace_id()
    AND EXISTS (SELECT 1 FROM "Account" a WHERE a."id" = "accountId")
  );
