-- Defensa en profundidad contra solapamientos (además del chequeo transaccional en src/server/bookings.ts).
-- Dos turnos CONFIRMADO de la misma cancha y fecha no pueden pisarse. Contiguos (a.end = b.start) sí se permiten.
-- En Postgres esto se reemplaza por una EXCLUDE constraint (ver README).

CREATE TRIGGER "Booking_no_overlap_insert"
BEFORE INSERT ON "Booking"
WHEN NEW."status" = 'CONFIRMADO'
BEGIN
  SELECT RAISE(ABORT, 'BOOKING_OVERLAP')
  WHERE EXISTS (
    SELECT 1 FROM "Booking" b
    WHERE b."courtId" = NEW."courtId"
      AND b."date" = NEW."date"
      AND b."status" = 'CONFIRMADO'
      AND b."startMin" < NEW."endMin"
      AND NEW."startMin" < b."endMin"
  );
END;

CREATE TRIGGER "Booking_no_overlap_update"
BEFORE UPDATE ON "Booking"
WHEN NEW."status" = 'CONFIRMADO'
BEGIN
  SELECT RAISE(ABORT, 'BOOKING_OVERLAP')
  WHERE EXISTS (
    SELECT 1 FROM "Booking" b
    WHERE b."id" <> NEW."id"
      AND b."courtId" = NEW."courtId"
      AND b."date" = NEW."date"
      AND b."status" = 'CONFIRMADO'
      AND b."startMin" < NEW."endMin"
      AND NEW."startMin" < b."endMin"
  );
END;
