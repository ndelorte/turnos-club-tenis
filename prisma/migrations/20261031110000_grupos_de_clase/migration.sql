-- Grupos de clase (aditiva): agrupa las series de una clase grupal (días × canchas).
CREATE TABLE "ClassGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClassGroup_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "RecurringSeries" ADD COLUMN "groupId" TEXT;
ALTER TABLE "RecurringSeries" ADD COLUMN "isHead" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "RecurringSeries_groupId_idx" ON "RecurringSeries"("groupId");

ALTER TABLE "RecurringSeries" ADD CONSTRAINT "RecurringSeries_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ClassGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
