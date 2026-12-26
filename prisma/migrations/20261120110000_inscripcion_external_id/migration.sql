-- Inscripciones importadas de la web del club (torneo Master): id externo para no duplicar (aditiva)
ALTER TABLE "TournamentEntry" ADD COLUMN "externalId" TEXT;

CREATE UNIQUE INDEX "TournamentEntry_tournamentId_externalId_key" ON "TournamentEntry"("tournamentId", "externalId");
