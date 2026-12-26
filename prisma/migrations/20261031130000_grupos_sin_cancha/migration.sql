-- Grupos de clase que no reservan canchas (aditiva)
ALTER TABLE "ClassGroup" ADD COLUMN "schedule" TEXT;
ALTER TABLE "RecurringSeries" ADD COLUMN "offGrid" BOOLEAN NOT NULL DEFAULT false;
