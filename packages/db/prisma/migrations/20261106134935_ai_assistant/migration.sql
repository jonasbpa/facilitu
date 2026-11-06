-- CreateEnum
CREATE TYPE "AiProvider" AS ENUM ('OPENAI', 'ANTHROPIC', 'DEEPSEEK');

-- CreateEnum
CREATE TYPE "AiMessageRole" AS ENUM ('USER', 'ASSISTANT');

-- AlterEnum
ALTER TYPE "CategorySource" ADD VALUE 'LLM';

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "llmCategorizedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AiSettings" (
    "workspaceId" UUID NOT NULL,
    "provider" "AiProvider",
    "categorizationEnabled" BOOLEAN NOT NULL DEFAULT false,
    "categorizationErrorCode" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiSettings_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "AiCredential" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "provider" "AiProvider" NOT NULL,
    "sealedKey" TEXT NOT NULL,
    "keyHint" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiConversation" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiMessage" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "AiMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "errorCode" TEXT,
    "provider" "AiProvider",
    "model" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AiCredential_workspaceId_provider_key" ON "AiCredential"("workspaceId", "provider");

-- CreateIndex
CREATE INDEX "AiConversation_workspaceId_userId_updatedAt_idx" ON "AiConversation"("workspaceId", "userId", "updatedAt");

-- CreateIndex
CREATE INDEX "AiMessage_conversationId_createdAt_idx" ON "AiMessage"("conversationId", "createdAt");

-- AddForeignKey
ALTER TABLE "AiSettings" ADD CONSTRAINT "AiSettings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiCredential" ADD CONSTRAINT "AiCredential_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiConversation" ADD CONSTRAINT "AiConversation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiConversation" ADD CONSTRAINT "AiConversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiMessage" ADD CONSTRAINT "AiMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security (ADR 0004): settings and keys belong to the household; a member reads only
-- their own conversations, and system jobs (app_user_id() NULL) never need them but stay uniform.
ALTER TABLE "AiSettings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AiSettings"
  USING ("workspaceId" = app_workspace_id())
  WITH CHECK ("workspaceId" = app_workspace_id());

ALTER TABLE "AiCredential" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AiCredential"
  USING ("workspaceId" = app_workspace_id())
  WITH CHECK ("workspaceId" = app_workspace_id());

ALTER TABLE "AiConversation" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AiConversation"
  USING ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()))
  WITH CHECK ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()));

ALTER TABLE "AiMessage" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AiMessage"
  USING ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()))
  WITH CHECK ("workspaceId" = app_workspace_id() AND (app_user_id() IS NULL OR "userId" = app_user_id()));
