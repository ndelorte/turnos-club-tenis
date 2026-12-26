-- AlterTable
ALTER TABLE "Client" ADD COLUMN "isCoach" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Coach" ADD COLUMN "clientId" TEXT;
