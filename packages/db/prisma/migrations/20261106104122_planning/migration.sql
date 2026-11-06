-- CreateEnum
CREATE TYPE "GoalKind" AS ENUM ('SAVINGS', 'EMERGENCY_FUND');

-- CreateTable
CREATE TABLE "Budget" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "categoryId" UUID NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Budget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Goal" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "GoalKind" NOT NULL DEFAULT 'SAVINGS',
    "targetCents" BIGINT NOT NULL,
    "targetDate" DATE,
    "accountId" UUID,
    "savedCents" BIGINT NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Goal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecurringEntry" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "dayOfMonth" INTEGER NOT NULL,
    "categoryId" UUID,
    "accountId" UUID,
    "startMonth" TEXT,
    "endMonth" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecurringEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BalanceSnapshot" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "balanceCents" BIGINT NOT NULL,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BalanceSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Budget_workspaceId_categoryId_key" ON "Budget"("workspaceId", "categoryId");

-- CreateIndex
CREATE INDEX "Goal_workspaceId_idx" ON "Goal"("workspaceId");

-- CreateIndex
CREATE INDEX "RecurringEntry_workspaceId_idx" ON "RecurringEntry"("workspaceId");

-- CreateIndex
CREATE INDEX "BalanceSnapshot_workspaceId_month_idx" ON "BalanceSnapshot"("workspaceId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "BalanceSnapshot_accountId_month_key" ON "BalanceSnapshot"("accountId", "month");

-- AddForeignKey
ALTER TABLE "Budget" ADD CONSTRAINT "Budget_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Budget" ADD CONSTRAINT "Budget_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Goal" ADD CONSTRAINT "Goal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Goal" ADD CONSTRAINT "Goal_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringEntry" ADD CONSTRAINT "RecurringEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringEntry" ADD CONSTRAINT "RecurringEntry_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringEntry" ADD CONSTRAINT "RecurringEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BalanceSnapshot" ADD CONSTRAINT "BalanceSnapshot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BalanceSnapshot" ADD CONSTRAINT "BalanceSnapshot_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security (ADR 0004). Budgets, goals and recurring entries belong to the workspace;
-- balance snapshots follow their account, so a private account's history stays its owner's.
ALTER TABLE "Budget" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Budget"
  USING ("workspaceId" = app_workspace_id())
  WITH CHECK ("workspaceId" = app_workspace_id());

ALTER TABLE "Goal" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Goal"
  USING ("workspaceId" = app_workspace_id())
  WITH CHECK ("workspaceId" = app_workspace_id());

ALTER TABLE "RecurringEntry" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "RecurringEntry"
  USING ("workspaceId" = app_workspace_id())
  WITH CHECK ("workspaceId" = app_workspace_id());

ALTER TABLE "BalanceSnapshot" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "BalanceSnapshot"
  USING (
    "workspaceId" = app_workspace_id()
    AND EXISTS (SELECT 1 FROM "Account" a WHERE a."id" = "accountId")
  )
  WITH CHECK (
    "workspaceId" = app_workspace_id()
    AND EXISTS (SELECT 1 FROM "Account" a WHERE a."id" = "accountId")
  );
