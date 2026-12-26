import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import {
  cancelBooking,
  createBooking,
  getBooking,
  listDay,
  updateBooking,
} from "@/server/bookings";
import { createSale } from "@/server/buffet";
import { getCashSummary } from "@/server/cash";
import { addParticipant } from "@/server/classes";
import { createClient } from "@/server/clients";
import { createCoach } from "@/server/coaches";
import { clientBalance, registerPayment, seriesMonths, voidPayment } from "@/server/payments";
import { createSeries, editSeriesFrom, releaseDate } from "@/server/recurring";
import { getEnabledMethods, saveSettings } from "@/server/settings";
import { createTournament } from "@/server/tournaments";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-15T15:00:00Z"); // jueves 15/10
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let coachId: string;
const students: string[] = [];
let courtSeq = 300;

beforeAll(async () => {
  ctx = await seedTestDb();
  coachId = (await createCoach(ctx.recep, { name: "Profe Andrea" })).id;
  for (let i = 0; i < 3; i++)
    students.push((await createClient(ctx.recep, { name: `Entrenado ${i}` })).id);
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

const newCourt = async () =>
  (await db.court.create({ data: { number: courtSeq++, name: `C${courtSeq}` } })).id;

describe("medios de pago habilitados", () => {
  it("por defecto sólo EFECTIVO y MERCADOPAGO; ADMIN habilita TRANSFERENCIA", async () => {
    await db.setting.update({
      where: { key: "payment_methods_enabled" },
      data: { value: "EFECTIVO,MERCADOPAGO" },
    });
    expect(await getEnabledMethods()).toEqual(["EFECTIVO", "MERCADOPAGO"]);
    const court = await newCourt();
    const c = (await createClient(ctx.recep, { name: "Medios" })).id;
    const b = await createBooking(
      ctx.recep,
      { courtId: court, date: "2026-12-01", startMin: 600, endMin: 660, type: "DIA", clientId: c },
      opts,
    );
    expect(
      (
        await err(
          registerPayment(ctx.recep, { amount: 100, method: "TRANSFERENCIA", bookingId: b.id }),
        )
      ).message,
    ).toMatch(/no está habilitado/);
    expect(
      (
        await err(
          createSale(ctx.recep, {
            item: "x",
            quantity: 1,
            unitPrice: 100,
            method: "TRANSFERENCIA",
          }),
        )
      ).message,
    ).toMatch(/no está habilitado/);
    expect(await db.payment.count({ where: { bookingId: b.id } })).toBe(0);
    await registerPayment(ctx.recep, { amount: 100, method: "MERCADOPAGO", bookingId: b.id });

    expect((await err(saveSettings(ctx.recep, { payment_methods_enabled: "EFECTIVO" }))).code).toBe(
      "FORBIDDEN",
    );
    expect(
      (await err(saveSettings(ctx.admin, { payment_methods_enabled: "EFECTIVO,CHEQUE" }))).code,
    ).toBe("VALIDATION");
    await saveSettings(ctx.admin, {
      payment_methods_enabled: "EFECTIVO,TRANSFERENCIA,MERCADOPAGO",
    });
    await registerPayment(ctx.recep, { amount: 200, method: "TRANSFERENCIA", bookingId: b.id });
    // si se deshabilita después, lo histórico sigue en la caja
    await saveSettings(ctx.admin, { payment_methods_enabled: "EFECTIVO,MERCADOPAGO" });
    const day = new Date().toISOString().slice(0, 10);
    const cash = await getCashSummary(ctx.admin, { from: "2020-01-01", to: "2099-12-31" });
    expect(cash.byMethod.TRANSFERENCIA).toBe(200);
    expect(day).toBeTruthy();
    await saveSettings(ctx.admin, {
      payment_methods_enabled: "EFECTIVO,TRANSFERENCIA,MERCADOPAGO",
    }); // restaurar para el resto
  });
});

describe("clases particulares como bloque del profesor", () => {
  it("se muestran con el profesor y sin alumno; paidMethods en la vista", async () => {
    const court = await newCourt();
    const b = await createBooking(
      ctx.recep,
      {
        courtId: court,
        date: "2026-12-02",
        startMin: 600,
        endMin: 660,
        type: "CLASE_PARTICULAR",
        coachId,
      },
      opts,
    );
    await registerPayment(ctx.recep, { amount: 3000, method: "EFECTIVO", bookingId: b.id });
    await registerPayment(ctx.recep, { amount: 2000, method: "MERCADOPAGO", bookingId: b.id });
    const v = await getBooking(ctx.recep, b.id);
    expect(v).toMatchObject({ clientName: "Profe Andrea", coachName: "Profe Andrea" });
    expect(v.paidMethods.sort()).toEqual(["EFECTIVO", "MERCADOPAGO"]);
  });
});

describe("listDay con cancelados y liberados", () => {
  it("withInactive incluye CANCELADO/LIBERADO marcados; por defecto sólo confirmados", async () => {
    const court = await newCourt();
    const c = students[0];
    const a = await createBooking(
      ctx.recep,
      { courtId: court, date: "2026-12-03", startMin: 600, endMin: 660, type: "DIA", clientId: c },
      opts,
    );
    const x = await createBooking(
      ctx.recep,
      { courtId: court, date: "2026-12-03", startMin: 720, endMin: 780, type: "DIA", clientId: c },
      opts,
    );
    await cancelBooking(ctx.recep, { id: x.id, reason: "no vino" });
    const s = await createSeries(
      ctx.recep,
      {
        type: "FIJO",
        courtId: court,
        weekday: 4,
        startMin: 840,
        endMin: 900,
        validFrom: "2026-12-03",
        validUntil: "2026-12-03",
        clientId: c,
      },
      opts,
    );
    const occ = await db.booking.findFirstOrThrow({ where: { seriesId: s.seriesId! } });
    await releaseDate(ctx.recep, occ.id);
    expect(
      (await listDay(ctx.recep, "2026-12-03")).filter((b) => b.courtId === court).map((b) => b.id),
    ).toEqual([a.id]);
    const all = (await listDay(ctx.recep, "2026-12-03", { withInactive: true })).filter(
      (b) => b.courtId === court,
    );
    expect(
      all
        .map((b) => [b.status])
        .flat()
        .sort(),
    ).toEqual(["CANCELADO", "CONFIRMADO", "LIBERADO"]);
    expect(all.find((b) => b.status === "CANCELADO")?.cancelReason).toBe("no vino");
  });
});

describe("torneos: color y etiqueta por bloque", () => {
  it("color validado, etiqueta en los bloques y edición individual", async () => {
    expect(
      (
        await err(
          createTournament(ctx.coord, {
            name: "T",
            kind: "SINGLE",
            startDate: "2026-12-10",
            endDate: "2026-12-11",
            color: "rojo",
          }),
        )
      ).code,
    ).toBe("VALIDATION");
    const t = await createTournament(ctx.coord, {
      name: "Interparque",
      kind: "EQUIPOS",
      startDate: "2026-12-10",
      endDate: "2026-12-11",
      color: "#E06666",
    });
    expect(t.color).toBe("#E06666");
    const court = await newCourt();
    for (const date of ["2026-12-10", "2026-12-11"])
      await db.booking.create({
        data: {
          courtId: court,
          date,
          startMin: 540,
          endMin: 660,
          type: "TORNEO_EQUIPOS",
          tournamentId: t.id,
          price: 0,
          label: "damas +40A",
          createdById: ctx.admin.id,
        },
      });
    const day = (await listDay(ctx.recep, "2026-12-10")).find((b) => b.courtId === court)!;
    expect(day).toMatchObject({
      tournamentName: "Interparque",
      tournamentColor: "#E06666",
      label: "damas +40A",
    });
    await updateBooking(ctx.recep, { id: day.id, label: "final", notes: "cancha central" }, opts);
    const edited = await getBooking(ctx.recep, day.id);
    expect(edited).toMatchObject({ label: "final", notes: "cancha central" });
    const other = (await listDay(ctx.recep, "2026-12-11")).find((b) => b.courtId === court)!;
    expect(other.label).toBe("damas +40A"); // los demás bloques no cambian
  });
});

describe("entrenamiento con cuota mensual por alumno", () => {
  async function monthlySeries(over: Record<string, unknown> = {}) {
    const court = await newCourt();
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
        monthlyPrice: 60000,
        ...over,
      },
      opts,
    );
    const rows = await db.booking.findMany({
      where: { seriesId: r.seriesId! },
      orderBy: { date: "asc" },
    });
    return { id: r.seriesId!, rows, court };
  }

  it("sólo CLASE_GRUPAL puede ser MENSUAL; el precio por clase queda en 0; RECEPCION usa el precio por defecto", async () => {
    const court = await newCourt();
    expect(
      (
        await err(
          createSeries(
            ctx.recep,
            {
              type: "FIJO",
              courtId: court,
              weekday: 3,
              startMin: 600,
              endMin: 660,
              validFrom: "2026-10-21",
              clientId: students[0],
              billing: "MENSUAL",
            },
            opts,
          ),
        )
      ).message,
    ).toMatch(/clases grupales/);
    await saveSettings(ctx.admin, { precio_entrenamiento_mensual_default: "45000" });
    const r = await createSeries(
      ctx.recep,
      {
        type: "CLASE_GRUPAL",
        courtId: court,
        weekday: 3,
        startMin: 1170,
        endMin: 1260,
        validFrom: "2026-10-21",
        validUntil: "2026-10-28",
        coachId,
        capacity: 4,
        billing: "MENSUAL",
        monthlyPrice: 1,
      },
      opts,
    );
    const s = await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } });
    expect(s).toMatchObject({ billing: "MENSUAL", monthlyPrice: 45000, price: 0 }); // RECEPCION no fija la cuota
    expect(
      (await db.booking.findMany({ where: { seriesId: s.id } })).every((b) => b.price === 0),
    ).toBe(true);
    const adm = await monthlySeries({ monthlyPrice: 70000, validUntil: "2026-10-21" });
    expect(
      (await db.recurringSeries.findUniqueOrThrow({ where: { id: adm.id } })).monthlyPrice,
    ).toBe(70000);
    expect(
      (await err(saveSettings(ctx.admin, { precio_entrenamiento_mensual_default: "abc" }))).code,
    ).toBe("VALIDATION");
  });

  it("cobrar el mes por alumno: estado derivado por ocurrencia, sobrepago, roster y período", async () => {
    const s = await monthlySeries({ validUntil: "2026-11-25" });
    const [first] = s.rows;
    await addParticipant(ctx.recep, {
      bookingId: first.id,
      clientId: students[0],
      scope: "SERIES_FUTURE",
    });
    await addParticipant(ctx.recep, {
      bookingId: first.id,
      clientId: students[1],
      scope: "SERIES_FUTURE",
    });

    let v = await getBooking(ctx.recep, first.id);
    expect(v).toMatchObject({
      billing: "MENSUAL",
      period: "2026-10",
      due: 120000,
      paid: 0,
      paymentStatus: "PENDIENTE",
    });
    expect(v.participants.map((p) => p.due)).toEqual([60000, 60000]);

    const pay = (clientId: string, amount: number, period = "2026-10", method = "EFECTIVO") =>
      registerPayment(ctx.recep, { seriesId: s.id, clientId, period, amount, method });
    expect(await pay(students[0], 30000)).toMatchObject({
      status: "SENA",
      paid: 30000,
      due: 60000,
    });
    v = await getBooking(ctx.recep, first.id);
    expect(v).toMatchObject({ paid: 30000, paymentStatus: "SENA", paidMethods: ["EFECTIVO"] });
    expect(v.participants.find((p) => p.clientId === students[0])).toMatchObject({
      paid: 30000,
      due: 60000,
    });
    await pay(students[0], 30000, "2026-10", "MERCADOPAGO");
    // la misma cuota vale para TODAS las clases del mes
    const lastOct = s.rows.filter((r) => r.date.startsWith("2026-10")).at(-1)!;
    expect(
      (await getBooking(ctx.recep, lastOct.id)).participants.find(
        (p) => p.clientId === students[0],
      )!.paid,
    ).toBe(60000);
    // pero no para el mes siguiente
    const nov = s.rows.find((r) => r.date.startsWith("2026-11"))!;
    expect(
      (await getBooking(ctx.recep, nov.id)).participants.find((p) => p.clientId === students[0])!
        .paid,
    ).toBe(0);

    expect((await err(pay(students[0], 1))).message).toMatch(/todo pago/);
    expect((await err(pay(students[1], 60001))).message).toMatch(/supera el saldo/);
    expect((await err(pay(students[2], 100))).message).toMatch(/no participó de la serie/);
    expect((await err(pay(students[1], 100, "2026-09"))).message).toMatch(/vigencia/);
    expect((await err(pay(students[1], 100, "2027-01"))).message).toMatch(/vigencia/);
    expect(
      (
        await err(
          registerPayment(ctx.recep, {
            seriesId: s.id,
            clientId: students[1],
            period: "2026-13",
            amount: 1,
            method: "EFECTIVO",
          }),
        )
      ).code,
    ).toBe("VALIDATION");
    expect(
      (
        await err(
          registerPayment(ctx.recep, {
            seriesId: s.id,
            amount: 1,
            method: "EFECTIVO",
            period: "2026-10",
          }),
        )
      ).code,
    ).toBe("VALIDATION");
    expect(
      (
        await err(
          registerPayment(ctx.recep, {
            seriesId: s.id,
            clientId: students[1],
            amount: 1,
            method: "EFECTIVO",
            bookingId: first.id,
            period: "2026-10",
          }),
        )
      ).code,
    ).toBe("VALIDATION");
    expect(
      (
        await err(
          registerPayment(ctx.recep, {
            clientId: students[1],
            amount: 1,
            method: "EFECTIVO",
            bookingId: first.id,
          }),
        )
      ).code,
    ).toBe("VALIDATION");
    const p1 = await db.bookingParticipant.findFirstOrThrow({
      where: { bookingId: first.id, clientId: students[1] },
    });
    expect(
      (
        await err(
          registerPayment(ctx.recep, { participantId: p1.id, amount: 100, method: "EFECTIVO" }),
        )
      ).message,
    ).toMatch(/por mes/);

    const months = await seriesMonths(ctx.recep, s.id, opts);
    const m0 = months.find((m) => m.clientId === students[0])!;
    expect(m0.months.find((m) => m.period === "2026-10")).toMatchObject({
      paid: 60000,
      status: "PAGADO",
    });
    expect(
      months.find((m) => m.clientId === students[1])!.months.find((m) => m.period === "2026-10"),
    ).toMatchObject({ paid: 0, status: "PENDIENTE" });
  });

  it("clientBalance: una cuota por mes iniciado (no por clase), crédito si baja la cuota, y caja exacta", async () => {
    const s = await monthlySeries({ validUntil: "2026-12-30" });
    const c = (await createClient(ctx.recep, { name: "Alumno Balance" })).id;
    const [first] = s.rows;
    await addParticipant(ctx.recep, { bookingId: first.id, clientId: c, scope: "SERIES_FUTURE" });
    const dec = { now: new Date("2026-12-15T15:00:00Z") };
    // octubre (2 clases) + noviembre (4) + diciembre (3 hasta el 30): 3 cuotas, no 9 clases
    let bal = await clientBalance(ctx.recep, c, dec);
    expect(bal.debt).toBe(3 * 60000);
    expect(bal.items.filter((i) => i.type.startsWith("MENSUAL:")).map((i) => i.type)).toEqual([
      "MENSUAL:2026-12",
      "MENSUAL:2026-11",
      "MENSUAL:2026-10",
    ]);
    expect(bal.upcoming).toBe(0);

    const pay = await registerPayment(ctx.recep, {
      seriesId: s.id,
      clientId: c,
      period: "2026-10",
      amount: 60000,
      method: "EFECTIVO",
    });
    await registerPayment(ctx.recep, {
      seriesId: s.id,
      clientId: c,
      period: "2026-11",
      amount: 20000,
      method: "MERCADOPAGO",
    });
    bal = await clientBalance(ctx.recep, c, dec);
    expect(bal.debt).toBe(60000 + 40000 + 60000 - 60000); // oct pago, nov debe 40k, dic debe 60k
    expect(bal.debt).toBe(100000);
    expect(bal.credit).toBe(0);

    // al bajar la cuota (ADMIN) lo ya pagado de más pasa a saldo a favor
    await editSeriesFrom(
      ctx.admin,
      { seriesId: s.id, fromDate: "2026-10-21", monthlyPrice: 50000 },
      opts,
    );
    bal = await clientBalance(ctx.recep, c, dec);
    expect(bal.credit).toBe(10000);
    // RECEPCION no cambia la cuota: el valor enviado se ignora
    await editSeriesFrom(
      ctx.recep,
      { seriesId: s.id, fromDate: "2026-10-21", monthlyPrice: 1 },
      opts,
    );
    expect((await db.recurringSeries.findUniqueOrThrow({ where: { id: s.id } })).monthlyPrice).toBe(
      50000,
    );

    // caja: cada cuota se cuenta UNA vez, bajo Canchas; el buffet queda aparte
    await db.payment.updateMany({
      where: { seriesId: s.id },
      data: { paidAt: new Date("2026-12-15T15:00:00Z") },
    });
    await createSale(ctx.recep, { item: "agua", quantity: 1, unitPrice: 1000, method: "EFECTIVO" });
    await db.buffetSale.updateMany({
      where: { item: "agua" },
      data: {
        createdAt: new Date("2026-12-15T16:00:00Z"),
        paidAt: new Date("2026-12-15T16:00:00Z"),
      },
    });
    const cash = await getCashSummary(ctx.admin, { from: "2026-12-15", to: "2026-12-15" });
    expect(cash.courts.total).toBe(80000);
    expect(cash.courts.byMethod).toEqual({ EFECTIVO: 60000, MERCADOPAGO: 20000 });
    expect(cash.buffet.total).toBe(1000);
    expect(cash.total).toBe(81000);
    expect(
      cash.movements.some((m) => m.concept.startsWith("Entrenamiento 2026-10 · Alumno Balance")),
    ).toBe(true);
    // anular saca la cuota de la caja
    await voidPayment(ctx.admin, pay.id);
    expect((await getCashSummary(ctx.admin, { from: "2026-12-15", to: "2026-12-15" })).total).toBe(
      21000,
    );
  });

  it("los adelantos de meses futuros se ven en la ficha sin generar deuda ni saldo", async () => {
    const s = await monthlySeries(); // sin fin
    const c = (await createClient(ctx.recep, { name: "Alumno Adelanto" })).id;
    await addParticipant(ctx.recep, {
      bookingId: s.rows[0].id,
      clientId: c,
      scope: "SERIES_FUTURE",
    });
    const dec = { now: new Date("2026-12-15T15:00:00Z") };
    await registerPayment(ctx.recep, {
      seriesId: s.id,
      clientId: c,
      period: "2027-01",
      amount: 25000,
      method: "EFECTIVO",
    });
    const bal = await clientBalance(ctx.recep, c, dec);
    expect(bal.items.find((i) => i.type === "MENSUAL:2027-01")).toMatchObject({
      due: 60000,
      paid: 25000,
    });
    expect(bal.debt).toBe(3 * 60000); // oct, nov, dic: el adelanto de enero no suma ni resta
    expect(bal.credit).toBe(0);
  });
});
