-- Equipo local de un bloque de torneo por equipos (aditiva) + relleno con las localías ya cargadas
ALTER TABLE "Booking" ADD COLUMN "teamId" TEXT;
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "TournamentTeam"("id") ON DELETE SET NULL ON UPDATE CASCADE;
UPDATE "Booking" b SET "teamId" = e."teamId" FROM "TournamentEntry" e WHERE e."bookingId" = b."id" AND e."teamId" IS NOT NULL;
