-- AlterTable
ALTER TABLE "Booking" ADD COLUMN "lights" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "RecurringSeries" ADD COLUMN "lights" BOOLEAN NOT NULL DEFAULT false;

-- Tarifas simples: pasan de PriceRule a Setting, tomando lo que ya había (valle = sin luz, pico = con luz).
INSERT OR IGNORE INTO "Setting" ("key", "value") VALUES
  ('precio_sin_luz', COALESCE((SELECT CAST("pricePerHour" AS TEXT) FROM "PriceRule" WHERE "bookingType" = 'DIA' AND "dayType" = 'WEEKDAY' ORDER BY "startMin" ASC LIMIT 1), '10000')),
  ('precio_con_luz', COALESCE((SELECT CAST("pricePerHour" AS TEXT) FROM "PriceRule" WHERE "bookingType" = 'DIA' AND "dayType" = 'WEEKDAY' ORDER BY "startMin" DESC LIMIT 1), '14000')),
  ('precio_particular_manana', COALESCE((SELECT CAST("pricePerHour" AS TEXT) FROM "PriceRule" WHERE "bookingType" = 'CLASE_PARTICULAR' AND "dayType" = 'WEEKDAY' ORDER BY "startMin" ASC LIMIT 1), '12000')),
  ('precio_particular_tarde', COALESCE((SELECT CAST("pricePerHour" AS TEXT) FROM "PriceRule" WHERE "bookingType" = 'CLASE_PARTICULAR' AND "dayType" = 'WEEKDAY' ORDER BY "startMin" DESC LIMIT 1), '12000')),
  ('precio_equipos_6', '0'),
  ('precio_equipos_4', '0');

-- DropTable
DROP TABLE "PriceRule";
