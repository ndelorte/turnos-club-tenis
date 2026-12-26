-- Hora en que se prendió la luz de las canchas cada día (aditiva)
CREATE TABLE "DayLights" (
    "date" TEXT NOT NULL,
    "onMin" INTEGER NOT NULL,
    "updatedById" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DayLights_pkey" PRIMARY KEY ("date")
);
ALTER TABLE "DayLights" ADD CONSTRAINT "DayLights_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
