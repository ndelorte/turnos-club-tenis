-- Profesor sin costo de cancha (aditiva)
ALTER TABLE "Coach" ADD COLUMN "freeCourt" BOOLEAN NOT NULL DEFAULT false;
