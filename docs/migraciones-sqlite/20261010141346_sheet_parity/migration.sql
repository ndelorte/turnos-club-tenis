-- AlterTable
ALTER TABLE "Booking" ADD COLUMN "label" TEXT;

-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN "color" TEXT;

-- CreateTable
CREATE TABLE "BuffetItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unitPrice" INTEGER NOT NULL,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" DATETIME NOT NULL
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Payment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "amount" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "bookingId" TEXT,
    "participantId" TEXT,
    "tournamentEntryId" TEXT,
    "seriesId" TEXT,
    "clientId" TEXT,
    "period" TEXT,
    "paidAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT NOT NULL,
    "notes" TEXT,
    "voided" BOOLEAN NOT NULL DEFAULT false,
    "voidedById" TEXT,
    "voidedAt" DATETIME,
    CONSTRAINT "Payment_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Payment_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "BookingParticipant" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Payment_tournamentEntryId_fkey" FOREIGN KEY ("tournamentEntryId") REFERENCES "TournamentEntry" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Payment_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "RecurringSeries" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Payment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Payment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Payment" ("amount", "bookingId", "createdById", "id", "method", "notes", "paidAt", "participantId", "tournamentEntryId", "voided", "voidedAt", "voidedById") SELECT "amount", "bookingId", "createdById", "id", "method", "notes", "paidAt", "participantId", "tournamentEntryId", "voided", "voidedAt", "voidedById" FROM "Payment";
DROP TABLE "Payment";
ALTER TABLE "new_Payment" RENAME TO "Payment";
CREATE INDEX "Payment_paidAt_idx" ON "Payment"("paidAt");
CREATE INDEX "Payment_seriesId_clientId_period_idx" ON "Payment"("seriesId", "clientId", "period");
CREATE TABLE "new_RecurringSeries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "courtId" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "startMin" INTEGER NOT NULL,
    "endMin" INTEGER NOT NULL,
    "validFrom" TEXT NOT NULL,
    "validUntil" TEXT,
    "clientId" TEXT,
    "coachId" TEXT,
    "capacity" INTEGER,
    "price" INTEGER NOT NULL,
    "notes" TEXT,
    "billing" TEXT NOT NULL DEFAULT 'POR_CLASE',
    "monthlyPrice" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "materializedUntil" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RecurringSeries_courtId_fkey" FOREIGN KEY ("courtId") REFERENCES "Court" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RecurringSeries_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "RecurringSeries_coachId_fkey" FOREIGN KEY ("coachId") REFERENCES "Coach" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_RecurringSeries" ("active", "capacity", "clientId", "coachId", "courtId", "createdAt", "createdById", "endMin", "id", "materializedUntil", "notes", "price", "startMin", "type", "validFrom", "validUntil", "weekday") SELECT "active", "capacity", "clientId", "coachId", "courtId", "createdAt", "createdById", "endMin", "id", "materializedUntil", "notes", "price", "startMin", "type", "validFrom", "validUntil", "weekday" FROM "RecurringSeries";
DROP TABLE "RecurringSeries";
ALTER TABLE "new_RecurringSeries" RENAME TO "RecurringSeries";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "BuffetItem_key_key" ON "BuffetItem"("key");
