-- Veces por semana de cada alumno de un entrenamiento mensual y su cuota (aditiva)
CREATE TABLE "StudentPlanChange" (
    "id" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "effectiveFrom" TEXT NOT NULL,
    "timesPerWeek" INTEGER,
    "monthlyPrice" INTEGER,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StudentPlanChange_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StudentPlanChange_seriesId_clientId_effectiveFrom_key" ON "StudentPlanChange"("seriesId", "clientId", "effectiveFrom");
CREATE INDEX "StudentPlanChange_clientId_idx" ON "StudentPlanChange"("clientId");
ALTER TABLE "StudentPlanChange" ADD CONSTRAINT "StudentPlanChange_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "RecurringSeries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
