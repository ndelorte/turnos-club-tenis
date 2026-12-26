-- RedefineTables: BuffetSale gana clientId/paid/paidAt/paidMethod/paidById y `method` pasa a ser opcional
-- (una venta "a cuenta" no tiene medio hasta que se cobra).
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_BuffetSale" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "item" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPrice" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "method" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT NOT NULL,
    "voided" BOOLEAN NOT NULL DEFAULT false,
    "voidedById" TEXT,
    "voidedAt" DATETIME,
    "clientId" TEXT,
    "paid" BOOLEAN NOT NULL DEFAULT true,
    "paidAt" DATETIME,
    "paidMethod" TEXT,
    "paidById" TEXT,
    CONSTRAINT "BuffetSale_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BuffetSale_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
-- Backfill: las ventas existentes se cobraron al venderlas (paidAt = createdAt, paidMethod = method).
INSERT INTO "new_BuffetSale" ("id", "item", "quantity", "unitPrice", "total", "method", "createdAt", "createdById", "voided", "voidedById", "voidedAt", "clientId", "paid", "paidAt", "paidMethod", "paidById")
SELECT "id", "item", "quantity", "unitPrice", "total", "method", "createdAt", "createdById", "voided", "voidedById", "voidedAt", NULL, true, "createdAt", "method", "createdById" FROM "BuffetSale";
DROP TABLE "BuffetSale";
ALTER TABLE "new_BuffetSale" RENAME TO "BuffetSale";
CREATE INDEX "BuffetSale_createdAt_idx" ON "BuffetSale"("createdAt");
CREATE INDEX "BuffetSale_paidAt_idx" ON "BuffetSale"("paidAt");
CREATE INDEX "BuffetSale_clientId_paid_idx" ON "BuffetSale"("clientId", "paid");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
