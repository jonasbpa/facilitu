-- CreateEnum
CREATE TYPE "ImageKind" AS ENUM ('USER_AVATAR', 'WORKSPACE_AVATAR', 'WORKSPACE_COVER');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "avatarImageId" UUID;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "avatarImageId" UUID,
ADD COLUMN     "coverImageId" UUID;

-- CreateTable
CREATE TABLE "Image" (
    "id" UUID NOT NULL,
    "kind" "ImageKind" NOT NULL,
    "contentType" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Image_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_avatarImageId_key" ON "User"("avatarImageId");

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_avatarImageId_key" ON "Workspace"("avatarImageId");

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_coverImageId_key" ON "Workspace"("coverImageId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_avatarImageId_fkey" FOREIGN KEY ("avatarImageId") REFERENCES "Image"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_avatarImageId_fkey" FOREIGN KEY ("avatarImageId") REFERENCES "Image"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_coverImageId_fkey" FOREIGN KEY ("coverImageId") REFERENCES "Image"("id") ON DELETE SET NULL ON UPDATE CASCADE;
