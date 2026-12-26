import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { createCoach } from "@/server/coaches";
import { addParticipant, coachWeek, listClasses, removeParticipant } from "@/server/classes";
import { createSeries, editSeriesFrom, extendHorizon } from "@/server/recurring";
import { updateBooking } from "@/server/bookings";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-01T15:00:00Z");
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let coachId: string;
const students: string[] = [];

beforeAll(async () => {
  ctx = await seedTestDb();
  coachId = (await createCoach(ctx.recep, { name: "Profe Clases" })).id;
  for (let i = 0; i < 5; i++)
    students.push((await createClient(ctx.recep, { name: `Alumno ${i}` })).id);
});

async function err(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("se esperaba un error");
}

const group = (over: Record<string, unknown> = {}) =>
  createBooking(
    ctx.recep,
    {
      courtId: ctx.courts[1].id,
      date: "2026-10-13",
      startMin: 600,
      endMin: 660,
      type: "CLASE_GRUPAL",
      coachId,
      capacity: 3,
      ...over,
    },
    opts,
  );

describe("participantes de clases grupales", () => {
  it("inscribe hasta el cupo y rechaza el excedente", async () => {
    const b = await group();
    for (let i = 0; i < 3; i++)
      await addParticipant(ctx.recep, { bookingId: b.id, clientId: students[i] });
    expect(
      (await err(addParticipant(ctx.recep, { bookingId: b.id, clientId: students[3] }))).message,
    ).toMatch(/cupo/);
    expect(await db.bookingParticipant.count({ where: { bookingId: b.id } })).toBe(3);
  });
  it("no permite duplicar al mismo alumno", async () => {
    const b = await group({ date: "2026-10-14" });
    await addParticipant(ctx.recep, { bookingId: b.id, clientId: students[0] });
    expect(
      (await err(addParticipant(ctx.recep, { bookingId: b.id, clientId: students[0] }))).message,
    ).toMatch(/ya está inscripto/);
  });
  it("CONCURRENCIA: altas simultáneas no exceden el cupo", async () => {
    const b = await group({ date: "2026-10-15", capacity: 2 });
    const res = await Promise.all(
      students.map((s) =>
        addParticipant(ctx.recep, { bookingId: b.id, clientId: s }).then(
          () => "ok",
          () => "no",
        ),
      ),
    );
    expect(res.filter((r) => r === "ok")).toHaveLength(2);
    expect(await db.bookingParticipant.count({ where: { bookingId: b.id } })).toBe(2);
  });
  it("sólo grupales; validaciones", async () => {
    const part = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[2].id,
        date: "2026-10-13",
        startMin: 600,
        endMin: 660,
        type: "CLASE_PARTICULAR",
        coachId,
        clientId: students[0],
      },
      opts,
    );
    expect(
      (await err(addParticipant(ctx.recep, { bookingId: part.id, clientId: students[1] }))).code,
    ).toBe("VALIDATION");
    const b = await group({ date: "2026-10-16" });
    expect(
      (await err(addParticipant(ctx.recep, { bookingId: "nope", clientId: students[1] }))).code,
    ).toBe("NOT_FOUND");
    expect((await err(addParticipant(ctx.recep, { bookingId: b.id, clientId: "nope" }))).code).toBe(
      "NOT_FOUND",
    );
  });
  it("quitar alumno: ok sin pagos, bloqueado con pagos activos", async () => {
    const b = await group({ date: "2026-10-19" });
    await addParticipant(ctx.recep, { bookingId: b.id, clientId: students[0] });
    await addParticipant(ctx.recep, { bookingId: b.id, clientId: students[1] });
    const p = await db.bookingParticipant.findFirstOrThrow({
      where: { bookingId: b.id, clientId: students[1] },
    });
    const pay = await db.payment.create({
      data: { amount: 1000, method: "EFECTIVO", participantId: p.id, createdById: ctx.admin.id },
    });
    expect(
      (await err(removeParticipant(ctx.recep, { bookingId: b.id, clientId: students[1] }))).message,
    ).toMatch(/pagos/);
    await removeParticipant(ctx.recep, { bookingId: b.id, clientId: students[0] });
    expect(
      (await err(removeParticipant(ctx.recep, { bookingId: b.id, clientId: students[0] }))).message,
    ).toMatch(/no está inscripto/);
    // con el pago anulado se puede quitar y el pago no se borra
    await db.payment.update({ where: { id: pay.id }, data: { voided: true } });
    await removeParticipant(ctx.recep, { bookingId: b.id, clientId: students[1] });
    const kept = await db.payment.findUniqueOrThrow({ where: { id: pay.id } });
    expect(kept.voided).toBe(true);
    expect(kept.bookingId).toBe(b.id);
  });
  it("serie grupal: inscribir en esta y las siguientes respeta cupo por fecha", async () => {
    const s = await createSeries(
      ctx.recep,
      {
        type: "CLASE_GRUPAL",
        courtId: ctx.courts[3].id,
        weekday: 2,
        startMin: 600,
        endMin: 660,
        validFrom: "2026-10-06",
        validUntil: "2026-10-27",
        coachId,
        capacity: 1,
      },
      opts,
    );
    const rows = await db.booking.findMany({
      where: { seriesId: s.seriesId! },
      orderBy: { date: "asc" },
    });
    expect(rows).toHaveLength(4);
    // alumno 4 ya ocupa el cupo de la tercera fecha
    await addParticipant(ctx.recep, { bookingId: rows[2].id, clientId: students[4] });
    const r = await addParticipant(ctx.recep, {
      bookingId: rows[1].id,
      clientId: students[0],
      scope: "SERIES_FUTURE",
    });
    expect(r.added).toBe(2);
    expect(r.skipped).toEqual([{ date: rows[2].date, reason: "CUPO_LLENO" }]);
    const rm = await removeParticipant(ctx.recep, {
      bookingId: rows[1].id,
      clientId: students[0],
      scope: "SERIES_FUTURE",
    });
    expect(rm.removed).toBe(2);
    expect(rm.skipped).toEqual([{ date: rows[2].date, reason: "NO_INSCRIPTO" }]);
  });
});

describe("listados de clases", () => {
  it("listClasses y coachWeek filtran por rango y profesor", async () => {
    const other = (await createCoach(ctx.recep, { name: "Otro" })).id;
    await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2026-10-20",
        startMin: 840,
        endMin: 900,
        type: "CLASE_PARTICULAR",
        coachId: other,
        clientId: students[0],
      },
      opts,
    );
    const all = await listClasses(ctx.recep, { from: "2026-10-13", to: "2026-10-31" });
    expect(all.length).toBeGreaterThan(3);
    expect(all.every((c) => c.type.startsWith("CLASE_"))).toBe(true);
    const mine = await listClasses(ctx.recep, {
      from: "2026-10-13",
      to: "2026-10-31",
      coachId: other,
    });
    expect(mine).toHaveLength(1);
    const week = await coachWeek(ctx.recep, other, "2026-10-22"); // semana lun 19 – dom 25
    expect(week.map((c) => c.date)).toEqual(["2026-10-20"]);
    expect((await coachWeek(ctx.recep, other, "2026-10-30")).length).toBe(0);
    const def = await listClasses(ctx.recep, {}, opts);
    expect(def.every((c) => c.date >= "2026-10-01" && c.date <= "2026-10-14")).toBe(true);
  });
});

describe("roster de series grupales", () => {
  let n = 200;
  async function groupSeries(capacity = 3, over: Record<string, unknown> = {}) {
    const court = await db.court.create({ data: { number: n++, name: `Cancha roster ${n}` } });
    const r = await createSeries(
      ctx.recep,
      {
        type: "CLASE_GRUPAL",
        courtId: court.id,
        weekday: 2,
        startMin: 600,
        endMin: 660,
        validFrom: "2026-10-06",
        coachId,
        capacity,
        ...over,
      },
      opts,
    );
    const rows = () =>
      db.booking.findMany({ where: { seriesId: r.seriesId! }, orderBy: { date: "asc" } });
    return { id: r.seriesId!, rows, courtId: court.id };
  }
  const enrolled = (bookingId: string) => db.bookingParticipant.count({ where: { bookingId } });

  it("la baja quita al alumno de clases canceladas por edición aunque tenga pagos anulados", async () => {
    const s = await groupSeries(); // martes desde 2026-10-06, cobro por clase
    const c = students[0];
    const [first] = await s.rows();
    await addParticipant(ctx.recep, { bookingId: first.id, clientId: c, scope: "SERIES_FUTURE" });
    // pago anulado en una clase de noviembre
    const novTue = (await s.rows()).find((r) => r.date >= "2026-11-10")!; // posterior a la baja
    const part = await db.bookingParticipant.findFirstOrThrow({
      where: { bookingId: novTue.id, clientId: c },
    });
    const voided = await db.payment.create({
      data: {
        amount: 100,
        method: "EFECTIVO",
        participantId: part.id,
        createdById: ctx.admin.id,
        voided: true,
      },
    });
    // se mueve a miércoles desde noviembre (los martes quedan cancelados por el sistema), se da de
    // baja al alumno y se vuelve a martes
    await editSeriesFrom(ctx.admin, { seriesId: s.id, fromDate: "2026-11-01", weekday: 3 }, opts);
    const wed = await db.booking.findFirstOrThrow({
      where: { seriesId: s.id, status: "CONFIRMADO", date: { gte: "2026-11-01" } },
      orderBy: { date: "asc" },
    });
    await removeParticipant(ctx.recep, { bookingId: wed.id, clientId: c, scope: "SERIES_FUTURE" });
    await editSeriesFrom(ctx.admin, { seriesId: s.id, fromDate: "2026-11-01", weekday: 2 }, opts);
    expect(await enrolled(novTue.id)).toBe(0);
    // el pago anulado no se pierde: queda en el turno
    expect((await db.payment.findUniqueOrThrow({ where: { id: voided.id } })).bookingId).toBe(
      novTue.id,
    );
  });
  it("las ocurrencias creadas después por extendHorizon heredan a los alumnos", async () => {
    const s = await groupSeries();
    const first = (await s.rows())[0];
    await addParticipant(ctx.recep, {
      bookingId: first.id,
      clientId: students[0],
      scope: "SERIES_FUTURE",
    });
    expect(await db.seriesParticipant.count({ where: { seriesId: s.id } })).toBe(1);
    const before = (await s.rows()).length;
    await extendHorizon({ now: new Date("2026-11-12T15:00:00Z"), seriesId: s.id });
    const rows = await s.rows();
    expect(rows.length).toBeGreaterThan(before);
    for (const r of rows.slice(before)) expect(await enrolled(r.id)).toBe(1);
    // idempotente: no duplica
    await extendHorizon({ now: new Date("2026-11-12T15:00:00Z"), seriesId: s.id });
    for (const r of rows) expect(await enrolled(r.id)).toBe(1);
  });

  it("quitar con SERIES_FUTURE saca al alumno del roster", async () => {
    const s = await groupSeries();
    const first = (await s.rows())[0];
    await addParticipant(ctx.recep, {
      bookingId: first.id,
      clientId: students[1],
      scope: "SERIES_FUTURE",
    });
    await removeParticipant(ctx.recep, {
      bookingId: first.id,
      clientId: students[1],
      scope: "SERIES_FUTURE",
    });
    expect(await db.seriesParticipant.count({ where: { seriesId: s.id } })).toBe(0);
    const before = (await s.rows()).length;
    await extendHorizon({ now: new Date("2026-11-12T15:00:00Z"), seriesId: s.id });
    const rows = await s.rows();
    for (const r of rows.slice(before)) expect(await enrolled(r.id)).toBe(0);
  });

  it("al editar la serie (cambio de día) las nuevas ocurrencias y las revividas conservan al roster sin duplicar", async () => {
    const s = await groupSeries(3, { validUntil: "2026-11-03" });
    const first = (await s.rows())[0];
    await addParticipant(ctx.recep, {
      bookingId: first.id,
      clientId: students[2],
      scope: "SERIES_FUTURE",
    });
    await editSeriesFrom(ctx.recep, { seriesId: s.id, fromDate: "2026-10-13", weekday: 3 }, opts);
    let confirmed = (await s.rows()).filter(
      (r) => r.status === "CONFIRMADO" && r.date >= "2026-10-13",
    );
    expect(confirmed.length).toBeGreaterThan(0);
    for (const r of confirmed) expect(await enrolled(r.id)).toBe(1);
    // vuelta al martes: revive filas que aún conservan al alumno -> sin duplicar
    await editSeriesFrom(ctx.recep, { seriesId: s.id, fromDate: "2026-10-13", weekday: 2 }, opts);
    confirmed = (await s.rows()).filter((r) => r.status === "CONFIRMADO" && r.date >= "2026-10-13");
    expect(confirmed.map((r) => r.date)).toEqual([
      "2026-10-13",
      "2026-10-20",
      "2026-10-27",
      "2026-11-03",
    ]);
    for (const r of confirmed) expect(await enrolled(r.id)).toBe(1);
  });

  it("si el roster excede el cupo llena hasta el cupo y deja registro", async () => {
    const s = await groupSeries(1);
    const first = (await s.rows())[0];
    await addParticipant(ctx.recep, {
      bookingId: first.id,
      clientId: students[0],
      scope: "SERIES_FUTURE",
    });
    // segundo alumno al roster directamente (cupo ya lleno en las existentes)
    const r2 = await addParticipant(ctx.recep, {
      bookingId: first.id,
      clientId: students[1],
      scope: "SERIES_FUTURE",
    });
    expect(r2.added).toBe(0);
    expect(await db.seriesParticipant.count({ where: { seriesId: s.id } })).toBe(2);
    const before = (await s.rows()).length;
    await extendHorizon({ now: new Date("2026-11-12T15:00:00Z"), seriesId: s.id });
    const rows = await s.rows();
    for (const r of rows.slice(before)) {
      expect(await enrolled(r.id)).toBe(1);
      const p = await db.bookingParticipant.findFirstOrThrow({ where: { bookingId: r.id } });
      expect(p.clientId).toBe(students[0]); // el primero del roster
    }
    const log = await db.auditLog.findFirstOrThrow({
      where: { action: "SERIES_MATERIALIZE_SKIP", entityId: s.id },
    });
    expect(JSON.parse(log.data!).reason).toBe("ROSTER_OVER_CAPACITY");
  });

  it("no permite reducir el cupo por debajo de los alumnos inscriptos", async () => {
    const s = await groupSeries(4, { validUntil: "2026-10-20" });
    const [a] = await s.rows();
    for (let i = 0; i < 3; i++)
      await addParticipant(ctx.recep, { bookingId: a.id, clientId: students[i] });
    const e1 = await err(updateBooking(ctx.recep, { id: a.id, capacity: 2 }, opts));
    expect(e1.message).toMatch(/reducir el cupo/);
    await updateBooking(ctx.recep, { id: a.id, capacity: 3 }, opts);
    const e2 = await err(
      editSeriesFrom(ctx.recep, { seriesId: s.id, fromDate: "2026-10-06", capacity: 2 }, opts),
    );
    expect(e2.message).toMatch(/reducir el cupo a 2/);
    const ok = await editSeriesFrom(
      ctx.recep,
      { seriesId: s.id, fromDate: "2026-10-06", capacity: 3 },
      opts,
    );
    expect(ok.applied).toBe(true);
  });
});
