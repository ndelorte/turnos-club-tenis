-- Alertas de lugar libre por usuario (aditiva) + avisos dirigidos a un usuario puntual
ALTER TABLE "Notification" ALTER COLUMN "role" DROP NOT NULL;
ALTER TABLE "Notification" ADD COLUMN "userId" TEXT;
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "SlotAlert" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "weekdays" INTEGER[],
    "startMin" INTEGER NOT NULL,
    "endMin" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SlotAlert_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SlotAlert_userId_idx" ON "SlotAlert"("userId");
ALTER TABLE "SlotAlert" ADD CONSTRAINT "SlotAlert_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
