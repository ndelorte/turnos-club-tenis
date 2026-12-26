-- CreateTable
CREATE TABLE "CashClose" (
    "date" TEXT NOT NULL PRIMARY KEY,
    "realEfectivo" INTEGER,
    "realTransferencia" INTEGER,
    "realMercadoPago" INTEGER,
    "notes" TEXT,
    "updatedById" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CashClose_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
