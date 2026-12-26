-- CreateTable
CREATE TABLE "SeriesPriceChange" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seriesId" TEXT NOT NULL,
    "effectiveFrom" TEXT NOT NULL,
    "monthlyPrice" INTEGER NOT NULL,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SeriesPriceChange_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "RecurringSeries" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "SeriesPriceChange_seriesId_effectiveFrom_key" ON "SeriesPriceChange"("seriesId", "effectiveFrom");

-- Backfill: cada serie MENSUAL existente recibe su primera fila (vigente desde el mes de inicio).
INSERT INTO "SeriesPriceChange" ("id", "seriesId", "effectiveFrom", "monthlyPrice", "createdById", "createdAt")
SELECT 'bf_' || "id", "id", substr("validFrom", 1, 7), COALESCE("monthlyPrice", 0), "createdById", CURRENT_TIMESTAMP
FROM "RecurringSeries"
WHERE "billing" = 'MENSUAL';
