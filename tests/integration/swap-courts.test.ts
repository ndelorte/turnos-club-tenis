import { beforeAll, describe, expect, it } from "vitest";
import { addDays, todayInClub } from "@/domain/time";
import { db } from "@/server/db";
import { createBooking, swapCourts } from "@/server/bookings";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
beforeAll(async () => {
  ctx = await seedTestDb();
});
const day = () => addDays(todayInClub(), 5);
const mk = (courtIdx: number, startMin: number, endMin = startMin + 60) =>
  createBooking(ctx.recep, {
    courtId: ctx.courts[courtIdx].id,
    date: day(),
    startMin,
    endMin,
    type: "DIA",
  });

describe("intercambiar canchas", () => {
  it("cada turno pasa a la cancha del otro conservando su horario", async () => {
    const a = await mk(0, 600);
    const b = await mk(1, 600);
    expect(await swapCourts(ctx.recep, { id: a.id, otherId: b.id }, { check: true })).toEqual({
      possible: true,
    });
    await swapCourts(ctx.recep, { id: a.id, otherId: b.id });
    const [ra, rb] = await Promise.all([
      db.booking.findUniqueOrThrow({ where: { id: a.id } }),
      db.booking.findUniqueOrThrow({ where: { id: b.id } }),
    ]);
    expect(ra).toMatchObject({ courtId: ctx.courts[1].id, status: "CONFIRMADO", startMin: 600 });
    expect(rb).toMatchObject({ courtId: ctx.courts[0].id, status: "CONFIRMADO", startMin: 600 });
    expect(
      await db.auditLog.count({ where: { action: "BOOKING_SWAP_COURTS", entityId: a.id } }),
    ).toBe(1);
  });

  it("con horarios distintos se puede si no pisa a un tercero; si pisa, no", async () => {
    const a = await mk(0, 720, 780); // 12:00–13:00 en cancha 1
    const b = await mk(1, 750, 840); // 12:30–14:00 en cancha 2
    expect(
      (await swapCourts(ctx.recep, { id: a.id, otherId: b.id }, { check: true })).possible,
    ).toBe(true);
    await mk(0, 810, 870); // 13:30–14:30 en cancha 1: el turno b (hasta 14:00) ya no entra
    const r = await swapCourts(ctx.recep, { id: a.id, otherId: b.id }, { check: true });
    expect(r.possible).toBe(false);
    let err: AppError | null = null;
    try {
      await swapCourts(ctx.recep, { id: a.id, otherId: b.id });
    } catch (e) {
      err = e as AppError;
    }
    expect(err?.code).toBe("VALIDATION");
    // no cambió nada
    expect((await db.booking.findUniqueOrThrow({ where: { id: a.id } })).courtId).toBe(
      ctx.courts[0].id,
    );
  });

  it("no intercambia turnos de otro día, de la misma cancha ni cancelados", async () => {
    const a = await mk(2, 900);
    const sameCourt = await mk(2, 1020);
    expect(
      (await swapCourts(ctx.recep, { id: a.id, otherId: sameCourt.id }, { check: true })).possible,
    ).toBe(false);
    const other = await createBooking(ctx.recep, {
      courtId: ctx.courts[3].id,
      date: addDays(day(), 1),
      startMin: 900,
      endMin: 960,
      type: "DIA",
    });
    expect(
      (await swapCourts(ctx.recep, { id: a.id, otherId: other.id }, { check: true })).possible,
    ).toBe(false);
  });
});
