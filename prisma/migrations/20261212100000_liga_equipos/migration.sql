-- Liga por equipos (ej. Liga de Verano): cada equipo paga una inscripción única y los dos equipos
-- pagan cada partido. Aditiva.
ALTER TABLE "Tournament" ADD COLUMN "liga" BOOLEAN NOT NULL DEFAULT false;

-- Equipo visitante del partido (el local sigue en "teamId").
ALTER TABLE "Booking" ADD COLUMN "awayTeamId" TEXT;
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_awayTeamId_fkey" FOREIGN KEY ("awayTeamId") REFERENCES "TournamentTeam"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Equipos importados de la web del club: id externo para no duplicar.
ALTER TABLE "TournamentTeam" ADD COLUMN "externalId" TEXT;
CREATE UNIQUE INDEX "TournamentTeam_tournamentId_externalId_key" ON "TournamentTeam"("tournamentId", "externalId");
