-- Torneo Master: mismo formato MENSUAL con otros precios de inscripción (aditiva)
ALTER TABLE "Tournament" ADD COLUMN "master" BOOLEAN NOT NULL DEFAULT false;
