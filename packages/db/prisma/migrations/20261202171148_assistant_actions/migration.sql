-- CreateEnum
CREATE TYPE "AssistantActionKind" AS ENUM ('RECURRING_CREATE', 'RECURRING_UPDATE', 'RECURRING_REMOVE', 'GOAL_CREATE', 'GOAL_UPDATE', 'GOAL_ARCHIVE', 'GOAL_REMOVE', 'BUDGET_SET', 'BUDGET_REMOVE', 'TRANSACTION_CATEGORY', 'CATEGORY_RULE_CREATE');

-- CreateEnum
CREATE TYPE "AssistantActionStatus" AS ENUM ('PROPOSED', 'APPLIED', 'DISCARDED', 'FAILED', 'UNDONE');

-- CreateTable
CREATE TABLE "AssistantAction" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "conversationId" UUID,
    "messageId" UUID,
    "kind" "AssistantActionKind" NOT NULL,
    "status" "AssistantActionStatus" NOT NULL DEFAULT 'PROPOSED',
    "payload" JSONB NOT NULL,
    "before" JSONB,
    "undo" JSONB,
    "preview" JSONB NOT NULL,
    "errorCode" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssistantAction_conversationId_createdAt_idx" ON "AssistantAction"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "AssistantAction_workspaceId_userId_createdAt_idx" ON "AssistantAction"("workspaceId", "userId", "createdAt");

-- AddForeignKey
ALTER TABLE "AssistantAction" ADD CONSTRAINT "AssistantAction_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantAction" ADD CONSTRAINT "AssistantAction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantAction" ADD CONSTRAINT "AssistantAction_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantAction" ADD CONSTRAINT "AssistantAction_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "AiMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Row-level security (ADR 0004): a member sees only the changes they asked the assistant for.
ALTER TABLE "AssistantAction" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AssistantAction"
  USING ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()))
  WITH CHECK ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()));
