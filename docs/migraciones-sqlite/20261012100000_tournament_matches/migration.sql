-- AlterTable
ALTER TABLE "Booking" ADD COLUMN "players" TEXT;

-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN "format" TEXT;

-- Backfill: los torneos por equipos existentes pasan a formato EQUIPOS (el resto queda sin formato).
UPDATE "Tournament" SET "format" = 'EQUIPOS' WHERE "kind" = 'EQUIPOS';
