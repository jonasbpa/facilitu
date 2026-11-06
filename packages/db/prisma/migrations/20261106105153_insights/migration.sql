-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('BUDGET_WARNING', 'BUDGET_EXCEEDED', 'DUPLICATE_CHARGE', 'PRICE_INCREASE', 'FEE_CHARGED', 'BILL_DUE', 'CONSENT_EXPIRING');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "monthlyReportEmail" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notifyByEmail" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "Notification" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "dedupeKey" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "emailedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonthlyReport" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonthlyReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_workspaceId_userId_dedupeKey_key" ON "Notification"("workspaceId", "userId", "dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyReport_workspaceId_userId_month_key" ON "MonthlyReport"("workspaceId", "userId", "month");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonthlyReport" ADD CONSTRAINT "MonthlyReport_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonthlyReport" ADD CONSTRAINT "MonthlyReport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security (ADR 0004): a member reads only their own notifications and report log;
-- system jobs (app_user_id() NULL) write them for every member.
ALTER TABLE "Notification" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Notification"
  USING ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()))
  WITH CHECK ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()));

ALTER TABLE "MonthlyReport" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "MonthlyReport"
  USING ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()))
  WITH CHECK ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()));
