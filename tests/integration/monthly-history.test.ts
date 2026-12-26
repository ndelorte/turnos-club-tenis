import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { getBooking } from "@/server/bookings";
import { addParticipant, removeParticipant } from "@/server/classes";
import { createClient } from "@/server/clients";
import { createCoach } from "@/server/coaches";
import { clientBalance, registerPayment, seriesMonths } from "@/server/payments";
import { createSeries, editSeriesFrom, releaseDate } from "@/server/recurring";
import { saveSettings } from "@/server/settings";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-15T15:00:00Z");
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let coachId: string;
let courtSeq = 600;

beforeAll(async () => {
  ctx = await seedTestDb();
  coachId = (await createCoach(ctx.recep, { name: "Profe H" })).id;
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

async function monthly(price = 50000, over: Record<string, unknown> = {}) {
  const court = (await db.court.create({ data: { number: courtSeq++, name: `H${courtSeq}` } })).id;
  const r = await createSeries(
    ctx.admin,
    {
      type: "CLASE_GRUPAL",
      courtId: court,
      weekday: 3,
      startMin: 1170,
      endMin: 1260,
      validFrom: "2026-10-21",
      coachId,
      capacity: 5,
      billing: "MENSUAL",
      monthlyPrice: price,
      ...over,
    },
    opts,
  );
  const rows = await db.booking.findMany({
    where: { seriesId: r.seriesId! },
    orderBy: { date: "asc" },
  });
  return { id: r.seriesId!, rows };
}
const student = async (n: string) => (await createClient(ctx.recep, { name: n })).id;
const pay = (sid: string, c: string, period: string, amount: number, o = opts) =>
  registerPayment(ctx.recep, { seriesId: sid, clientId: c, period, amount, method: "EFECTIVO" }, o);

describe("A. historial de la cuota mensual", () => {
  it("crear una serie MENSUAL inserta la primera fila del historial", async () => {
    const s = await monthly(50000);
    const rows = await db.seriesPriceChange.findMany({ where: { seriesId: s.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      effectiveFrom: "2026-10",
      monthlyPrice: 50000,
      createdById: ctx.admin.id,
    });
  });

  it("subir la cuota a mitad de año no altera meses anteriores", async () => {
    const s = await monthly(50000);
    const c = await student("Hist 1");
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: c,
      scope: "SERIES_FUTURE",
    });
    await pay(s.id, c, "2026-10", 50000);
    // en noviembre (now = 15/11) el admin sube la cuota desde el mes actual
    const nov = { now: new Date("2026-11-15T15:00:00Z") };
    await editSeriesFrom(
      ctx.admin,
      { seriesId: s.id, fromDate: "2026-11-16", monthlyPrice: 70000 },
      nov,
    );
    const hist = await db.seriesPriceChange.findMany({
      where: { seriesId: s.id },
      orderBy: { effectiveFrom: "asc" },
    });
    expect(hist.map((h) => [h.effectiveFrom, h.monthlyPrice])).toEqual([
      ["2026-10", 50000],
      ["2026-11", 70000],
    ]);
    expect((await db.recurringSeries.findUniqueOrThrow({ where: { id: s.id } })).monthlyPrice).toBe(
      70000,
    );

    const months = (await seriesMonths(ctx.recep, s.id, nov)).find((m) => m.clientId === c)!.months;
    expect(months.find((m) => m.period === "2026-10")).toMatchObject({
      due: 50000,
      paid: 50000,
      status: "PAGADO",
    });
    expect(months.find((m) => m.period === "2026-11")).toMatchObject({
      due: 70000,
      paid: 0,
      status: "PENDIENTE",
    });
    // la ficha: octubre sigue saldado, noviembre debe la cuota nueva
    expect((await clientBalance(ctx.recep, c, nov)).debt).toBe(70000);
    // la vista de una clase de octubre sigue mostrando la cuota vieja y está pagada
    const oct = s.rows.find((r) => r.date.startsWith("2026-10"))!;
    expect(await getBooking(ctx.recep, oct.id)).toMatchObject({
      monthlyPrice: 50000,
      paymentStatus: "PAGADO",
    });
    const novRow = s.rows.find((r) => r.date.startsWith("2026-11"))!;
    expect(await getBooking(ctx.recep, novRow.id)).toMatchObject({
      monthlyPrice: 70000,
      paymentStatus: "PENDIENTE",
    });
  });

  it("el tope de pago se valida contra la cuota de ESE mes", async () => {
    const s = await monthly(50000);
    const c = await student("Hist 2");
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: c,
      scope: "SERIES_FUTURE",
    });
    const nov = { now: new Date("2026-11-15T15:00:00Z") };
    await editSeriesFrom(
      ctx.admin,
      { seriesId: s.id, fromDate: "2026-11-16", monthlyPrice: 70000 },
      nov,
    );
    expect((await err(pay(s.id, c, "2026-10", 50001, nov))).message).toMatch(/supera el saldo/);
    await pay(s.id, c, "2026-10", 50000, nov);
    expect((await err(pay(s.id, c, "2026-11", 70001, nov))).message).toMatch(/supera el saldo/);
    expect((await pay(s.id, c, "2026-11", 70000, nov)).status).toBe("PAGADO");
  });

  it("cuota futura (mes elegido) y reglas de meses pasados con pagos", async () => {
    const s = await monthly(50000);
    const c = await student("Hist 3");
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: c,
      scope: "SERIES_FUTURE",
    });
    // futuro: rige desde enero
    await editSeriesFrom(
      ctx.admin,
      { seriesId: s.id, fromDate: "2026-10-21", monthlyPrice: 80000, monthlyPriceFrom: "2027-01" },
      opts,
    );
    const m = (await seriesMonths(ctx.recep, s.id, opts)).find((x) => x.clientId === c)!.months;
    expect(m.every((x) => x.due === 50000)).toBe(true);
    expect((await db.recurringSeries.findUniqueOrThrow({ where: { id: s.id } })).monthlyPrice).toBe(
      50000,
    );
    expect(
      (await db.seriesPriceChange.findMany({ where: { seriesId: s.id } }))
        .map((h) => h.effectiveFrom)
        .sort(),
    ).toEqual(["2026-10", "2027-01"]);
    // mes pasado con pagos: rechazado; sin pagos: permitido
    await pay(s.id, c, "2026-10", 10000);
    const dec = { now: new Date("2026-12-15T15:00:00Z") };
    expect(
      (
        await err(
          editSeriesFrom(
            ctx.admin,
            {
              seriesId: s.id,
              fromDate: "2026-12-16",
              monthlyPrice: 1,
              monthlyPriceFrom: "2026-10",
            },
            dec,
          ),
        )
      ).message,
    ).toMatch(/ya tiene pagos/);
    await editSeriesFrom(
      ctx.admin,
      { seriesId: s.id, fromDate: "2026-12-16", monthlyPrice: 55000, monthlyPriceFrom: "2026-11" },
      dec,
    );
    const hist = await db.seriesPriceChange.findMany({
      where: { seriesId: s.id },
      orderBy: { effectiveFrom: "asc" },
    });
    expect(hist.map((h) => [h.effectiveFrom, h.monthlyPrice])).toEqual([
      ["2026-10", 50000],
      ["2026-11", 55000],
      ["2027-01", 80000],
    ]);
    expect(
      (
        await err(
          editSeriesFrom(
            ctx.admin,
            {
              seriesId: s.id,
              fromDate: "2026-12-16",
              monthlyPrice: 1,
              monthlyPriceFrom: "2026-13",
            },
            dec,
          ),
        )
      ).code,
    ).toBe("VALIDATION");
    // el mismo valor no agrega filas; RECEPCION lo ignora
    await editSeriesFrom(
      ctx.admin,
      { seriesId: s.id, fromDate: "2026-12-16", monthlyPrice: 55000 },
      dec,
    );
    await editSeriesFrom(
      ctx.recep,
      { seriesId: s.id, fromDate: "2026-12-16", monthlyPrice: 1 },
      dec,
    );
    expect(await db.seriesPriceChange.count({ where: { seriesId: s.id } })).toBe(3);
  });
});

describe("E. cuota mensual siempre pagable", () => {
  it("caso 1: alumno sacado del roster sigue pudiendo pagar los meses en que participó", async () => {
    const s = await monthly(60000);
    const c = await student("Baja roster");
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: c,
      scope: "SERIES_FUTURE",
    });
    const dec = { now: new Date("2026-12-15T15:00:00Z") };
    const dec1 = s.rows.find((r) => r.date >= "2026-12-01")!;
    await removeParticipant(ctx.recep, { bookingId: dec1.id, clientId: c, scope: "SERIES_FUTURE" });
    const bal = await clientBalance(ctx.recep, c, dec);
    // octubre y noviembre se deben (participó); diciembre ya no (salió antes de sus clases)
    expect(
      bal.items
        .filter((i) => i.type.startsWith("MENSUAL:") && i.due > 0)
        .map((i) => i.type)
        .sort(),
    ).toEqual(["MENSUAL:2026-10", "MENSUAL:2026-11"]);
    expect(bal.debt).toBe(120000);
    await pay(s.id, c, "2026-10", 60000, dec);
    await pay(s.id, c, "2026-11", 60000, dec);
    expect((await clientBalance(ctx.recep, c, dec)).debt).toBe(0);
    expect((await err(pay(s.id, c, "2026-12", 1, dec))).message).toMatch(/no participó/);
  });

  it("caso 2: no se puede inscribir en UNA clase de una serie mensual (evita deuda imposible)", async () => {
    const s = await monthly(60000);
    const c = await student("Una sola");
    expect(
      (await err(addParticipant(ctx.recep, { bookingId: s.rows[0].id, clientId: c }))).message,
    ).toMatch(/se cobra por mes/);
    expect(await db.bookingParticipant.count({ where: { clientId: c } })).toBe(0);
  });

  it("deuda y cobro usan el mismo criterio: participó en el mes, o roster (mes actual y futuros)", async () => {
    const s = await monthly(60000);
    const c = await student("Roster puro");
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: c,
      scope: "SERIES_FUTURE",
    });
    // alumno en el roster pero sin participaciones (se las borramos a mano): el mes actual se cobra
    await db.bookingParticipant.deleteMany({ where: { clientId: c } });
    const now = { now: new Date("2026-11-10T15:00:00Z") };
    const bal = await clientBalance(ctx.recep, c, now);
    expect(bal.debt).toBe(60000); // sólo noviembre (mes actual); octubre ya pasó sin participar
    await pay(s.id, c, "2026-11", 60000, now);
    expect((await err(pay(s.id, c, "2026-10", 1, now))).message).toMatch(/no participó/);
    expect((await clientBalance(ctx.recep, c, now)).debt).toBe(0);
  });

  it("si no hay cupo en ninguna clase, el alumno no queda en el roster ni debe cuotas", async () => {
    const s = await monthly(60000, { capacity: 1 });
    const a = await student("Ocupa el cupo");
    const b = await student("Sin lugar");
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: a,
      scope: "SERIES_FUTURE",
    });
    const e = await err(
      addParticipant(ctx.recep, { bookingId: s.rows[0].id, clientId: b, scope: "SERIES_FUTURE" }),
    );
    expect(e.message).toMatch(/completas/);
    expect(await db.seriesParticipant.count({ where: { seriesId: s.id, clientId: b } })).toBe(0);
    expect((await clientBalance(ctx.recep, b, opts)).debt).toBe(0);
  });

  it("el cuadro de cuotas usa el mismo criterio y lista a los ex alumnos con deuda", async () => {
    const s = await monthly(60000);
    const ex = await student("Ex alumno");
    const nuevo = await student("Alumno nuevo");
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: ex,
      scope: "SERIES_FUTURE",
    });
    const dec1 = s.rows.find((r) => r.date >= "2026-12-01")!;
    await removeParticipant(ctx.recep, {
      bookingId: dec1.id,
      clientId: ex,
      scope: "SERIES_FUTURE",
    });
    await addParticipant(ctx.recep, {
      bookingId: dec1.id,
      clientId: nuevo,
      scope: "SERIES_FUTURE",
    });

    const dec = { now: new Date("2026-12-15T15:00:00Z") };
    const grid = await seriesMonths(ctx.recep, s.id, dec);
    const exRow = grid.find((g) => g.clientId === ex)!;
    expect(exRow.onRoster).toBe(false);
    const dueOf = (row: (typeof grid)[number], m: string) =>
      row.months.find((x) => x.period === m)!.due;
    expect(dueOf(exRow, "2026-10")).toBe(60000);
    expect(dueOf(exRow, "2026-11")).toBe(60000);
    expect(dueOf(exRow, "2026-12")).toBe(0);
    // el alumno nuevo no debe los meses anteriores a inscribirse
    const nuevoRow = grid.find((g) => g.clientId === nuevo)!;
    expect(nuevoRow.onRoster).toBe(true);
    expect(dueOf(nuevoRow, "2026-11")).toBe(0);
    expect(dueOf(nuevoRow, "2026-12")).toBe(60000);
    // lo que el cuadro muestra como adeudado se puede cobrar
    await pay(s.id, ex, "2026-10", 60000, dec);
    await pay(s.id, nuevo, "2026-12", 60000, dec);
  });

  it("un alumno dado de baja no reaparece al revivir clases de una edición de serie", async () => {
    const s = await monthly(60000); // miércoles desde 2026-10-21
    const c = await student("Baja y revive");
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: c,
      scope: "SERIES_FUTURE",
    });
    // se mueve a jueves desde noviembre: los miércoles quedan cancelados por el sistema (con el alumno)
    await editSeriesFrom(ctx.admin, { seriesId: s.id, fromDate: "2026-11-01", weekday: 4 }, opts);
    const thu = await db.booking.findFirstOrThrow({
      where: { seriesId: s.id, status: "CONFIRMADO", date: { gte: "2026-11-01" } },
      orderBy: { date: "asc" },
    });
    await removeParticipant(ctx.recep, { bookingId: thu.id, clientId: c, scope: "SERIES_FUTURE" });
    // vuelve a miércoles: se reviven las filas canceladas, sin el alumno
    await editSeriesFrom(ctx.admin, { seriesId: s.id, fromDate: "2026-11-01", weekday: 3 }, opts);
    // desde la fecha de baja (jueves ${thu.date}) no figura en ninguna clase revivida
    expect(
      await db.bookingParticipant.count({
        where: { clientId: c, booking: { status: "CONFIRMADO", date: { gte: thu.date } } },
      }),
    ).toBe(0);
    const dec = { now: new Date("2026-12-15T15:00:00Z") };
    // octubre y noviembre (el miércoles 4/11, anterior a la baja); diciembre no
    expect((await clientBalance(ctx.recep, c, dec)).debt).toBe(120000);
  });

  it("una clase liberada (no dictada) no genera la cuota del mes", async () => {
    const s = await monthly(60000, { validUntil: "2026-10-28" }); // 21 y 28 de octubre
    const c = await student("Solo liberadas");
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: c,
      scope: "SERIES_FUTURE",
    });
    for (const r of s.rows) await releaseDate(ctx.recep, r.id);
    await removeParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: c,
      scope: "ONE",
    }).catch(() => undefined);
    await db.seriesParticipant.deleteMany({ where: { seriesId: s.id, clientId: c } });
    const nov = { now: new Date("2026-11-15T15:00:00Z") };
    expect((await clientBalance(ctx.recep, c, nov)).debt).toBe(0);
    expect((await err(pay(s.id, c, "2026-10", 1, nov))).message).toMatch(/no participó/);
  });
});

describe("planes de entrenamiento", () => {
  it("la cuota sale del plan elegido en Config (también para RECEPCION) y queda guardado", async () => {
    await saveSettings(ctx.admin, { plan_2dias: "42000" });
    const court = (await db.court.create({ data: { number: courtSeq++, name: `P${courtSeq}` } }))
      .id;
    const r = await createSeries(
      ctx.recep,
      {
        type: "CLASE_GRUPAL",
        courtId: court,
        weekday: 3,
        startMin: 1170,
        endMin: 1260,
        validFrom: "2026-10-21",
        coachId,
        capacity: 5,
        billing: "MENSUAL",
        plan: "2dias",
      },
      opts,
    );
    const s = await db.recurringSeries.findUnique({ where: { id: r.seriesId! } });
    expect(s).toMatchObject({ monthlyPrice: 42000, plan: "2dias" });
    expect((await err(saveSettings(ctx.admin, { plan_menores: "x" }))).code).toBe("VALIDATION");
  });
});
