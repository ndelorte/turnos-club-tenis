import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addDays, todayInClub } from "@/domain/time";
import { db } from "@/server/db";
import { createBooking, getBooking, updateBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { createSeries } from "@/server/recurring";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let courtId: string;
beforeAll(async () => {
  // Reloj fijo: las fechas de 2030 siempre quedan en el futuro.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-15T15:00:00Z") });
  ctx = await seedTestDb();
  courtId = (await db.court.findFirstOrThrow({ orderBy: { number: "asc" } })).id;
});
afterAll(() => {
  vi.useRealTimers();
});
const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("se esperaba un error");
};
const base = (day: string, startMin: number) => ({
  courtId,
  date: day,
  startMin,
  endMin: startMin + 60,
  type: "DIA" as const,
});

describe("nombre temporal en turnos del día / cliente obligatorio en fijos", () => {
  it("un turno del día sin cliente puede llevar nombre temporal, que se ve en la reserva", async () => {
    const b = await createBooking(ctx.recep, {
      ...base("2030-03-04", 600),
      tempName: " Juan (amigo) ",
    });
    const v = await getBooking(ctx.recep, b.id);
    expect(v).toMatchObject({ clientId: null, label: "Juan (amigo)" });
  });

  it("si hay cliente registrado, el nombre temporal no se guarda; y no vale en otros tipos", async () => {
    const c = (await createClient(ctx.recep, { name: "Cliente Registrado T" })).id;
    const b = await createBooking(ctx.recep, {
      ...base("2030-03-04", 720),
      clientId: c,
      tempName: "Otro",
    });
    expect((await getBooking(ctx.recep, b.id)).label).toBeNull();
    const coach = await db.coach.create({ data: { name: "Profe Temp" } });
    expect(
      (
        await err(
          createBooking(ctx.recep, {
            ...base("2030-03-04", 840),
            type: "CLASE_PARTICULAR",
            coachId: coach.id,
            tempName: "X",
          }),
        )
      ).code,
    ).toBe("VALIDATION");
  });

  it("el conflicto nombra lo que ocupa la cancha en el idioma del club, no con códigos", async () => {
    await createBooking(ctx.recep, { ...base("2030-03-06", 600), tempName: "Juan (amigo)" });
    const e = await err(createBooking(ctx.recep, { ...base("2030-03-06", 630) }));
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toBe(
      "La cancha ya está ocupada de 10:00 a 11:00 (Turno del día · Juan (amigo)).",
    );
    await createBooking(ctx.recep, { ...base("2030-03-06", 720), type: "INTERPARQUE" });
    const e2 = await err(createBooking(ctx.recep, { ...base("2030-03-06", 750) }));
    expect(e2.message).toContain("(Interparque)");
  });

  it("al asignar un cliente registrado se borra el nombre temporal", async () => {
    const b = await createBooking(ctx.recep, {
      ...base("2030-03-05", 600),
      tempName: "Provisorio",
    });
    const c = (await createClient(ctx.recep, { name: "Cliente Definitivo T" })).id;
    await updateBooking(ctx.recep, { id: b.id, clientId: c });
    expect(await getBooking(ctx.recep, b.id)).toMatchObject({ clientId: c, label: null });
  });

  it("un turno fijo (serie semanal) exige cliente registrado", async () => {
    const serie = {
      type: "FIJO" as const,
      courtId,
      weekday: new Date(`${addDays(todayInClub(), 7)}T12:00:00Z`).getUTCDay(),
      startMin: 600,
      endMin: 660,
      validFrom: addDays(todayInClub(), 7),
      validUntil: addDays(todayInClub(), 28),
    };
    expect((await err(createSeries(ctx.recep, serie))).code).toBe("VALIDATION");
    const c = (await createClient(ctx.recep, { name: "Cliente Fijo T" })).id;
    const r = await createSeries(ctx.recep, { ...serie, clientId: c });
    expect(r.applied).toBe(true);
  });
});
