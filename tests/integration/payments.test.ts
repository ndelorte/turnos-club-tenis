import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { cancelBooking, createBooking, getBooking, updateBooking } from "@/server/bookings";
import { addParticipant } from "@/server/classes";
import { createClient } from "@/server/clients";
import { createCoach } from "@/server/coaches";
import { clientBalance, registerPayment, registerPayments, voidPayment } from "@/server/payments";
import { createSeries, releaseDate } from "@/server/recurring";
import { listTariffs, saveTariffs } from "@/server/settings";
import { addEntry, createTournament, setTournamentStatus } from "@/server/tournaments";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-15T15:00:00Z"); // jueves 15/10, 12:00 BA
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;
let coachId: string;
let day = 0;

beforeAll(async () => {
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Pagador" })).id;
  coachId = (await createCoach(ctx.recep, { name: "Profe P" })).id;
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

/** turno DIA de $10.000 en un día futuro propio de cada test */
async function newBooking(over: Record<string, unknown> = {}) {
  day++;
  const date = new Date(Date.UTC(2027, 0, 4 + day)); // días hábiles/finde da igual: usamos 10–11 hs
  const iso = date.toISOString().slice(0, 10);
  return createBooking(
    ctx.recep,
    {
      courtId: ctx.courts[0].id,
      date: iso,
      startMin: 600,
      endMin: 660,
      type: "DIA",
      clientId,
      ...over,
    },
    opts,
  );
}

describe("registrar pagos", () => {
  it("estado derivado PENDIENTE -> SENA -> PAGADO y auditoría", async () => {
    const b = await newBooking();
    expect((await getBooking(ctx.recep, b.id)).paymentStatus).toBe("PENDIENTE");
    const p1 = await registerPayment(ctx.recep, {
      amount: 4000,
      method: "EFECTIVO",
      bookingId: b.id,
    });
    expect(p1).toMatchObject({ status: "SENA", paid: 4000, due: b.price });
    expect((await getBooking(ctx.recep, b.id)).paymentStatus).toBe("SENA");
    const p2 = await registerPayment(ctx.recep, {
      amount: b.price - 4000,
      method: "TRANSFERENCIA",
      bookingId: b.id,
    });
    expect(p2.status).toBe("PAGADO");
    expect((await getBooking(ctx.recep, b.id)).paymentStatus).toBe("PAGADO");
    expect(await db.auditLog.count({ where: { action: "PAYMENT_CREATE", entityId: p1.id } })).toBe(
      1,
    );
    const row = await db.payment.findUniqueOrThrow({ where: { id: p1.id } });
    expect(row).toMatchObject({ method: "EFECTIVO", createdById: ctx.recep.id, voided: false });
  });
  it("rechaza sobrepago, montos inválidos y medios inválidos", async () => {
    const b = await newBooking();
    expect(
      (
        await err(
          registerPayment(ctx.recep, { amount: b.price + 1, method: "EFECTIVO", bookingId: b.id }),
        )
      ).message,
    ).toMatch(/supera el saldo/);
    expect(
      (await err(registerPayment(ctx.recep, { amount: 0, method: "EFECTIVO", bookingId: b.id })))
        .code,
    ).toBe("VALIDATION");
    expect(
      (await err(registerPayment(ctx.recep, { amount: -5, method: "EFECTIVO", bookingId: b.id })))
        .code,
    ).toBe("VALIDATION");
    expect(
      (await err(registerPayment(ctx.recep, { amount: 10.5, method: "EFECTIVO", bookingId: b.id })))
        .code,
    ).toBe("VALIDATION");
    expect(
      (await err(registerPayment(ctx.recep, { amount: 100, method: "BITCOIN", bookingId: b.id })))
        .code,
    ).toBe("VALIDATION");
    await registerPayment(ctx.recep, { amount: b.price, method: "MERCADOPAGO", bookingId: b.id });
    expect(
      (await err(registerPayment(ctx.recep, { amount: 1, method: "EFECTIVO", bookingId: b.id })))
        .message,
    ).toMatch(/todo pago/);
    expect(await db.payment.count({ where: { bookingId: b.id } })).toBe(1);
  });
  it("exactamente un destino", async () => {
    const b = await newBooking();
    expect((await err(registerPayment(ctx.recep, { amount: 100, method: "EFECTIVO" }))).code).toBe(
      "VALIDATION",
    );
    expect(
      (
        await err(
          registerPayment(ctx.recep, {
            amount: 100,
            method: "EFECTIVO",
            bookingId: b.id,
            participantId: "x",
          }),
        )
      ).code,
    ).toBe("VALIDATION");
    expect(
      (
        await err(
          registerPayment(ctx.recep, { amount: 100, method: "EFECTIVO", bookingId: "nope" }),
        )
      ).code,
    ).toBe("NOT_FOUND");
    expect(
      (
        await err(
          registerPayment(ctx.recep, { amount: 100, method: "EFECTIVO", participantId: "nope" }),
        )
      ).code,
    ).toBe("NOT_FOUND");
    expect(
      (
        await err(
          registerPayment(ctx.recep, {
            amount: 100,
            method: "EFECTIVO",
            tournamentEntryId: "nope",
          }),
        )
      ).code,
    ).toBe("NOT_FOUND");
  });
  it("no se paga sobre turnos CANCELADO ni LIBERADO", async () => {
    const b = await newBooking();
    await cancelBooking(ctx.recep, { id: b.id });
    expect(
      (await err(registerPayment(ctx.recep, { amount: 100, method: "EFECTIVO", bookingId: b.id })))
        .message,
    ).toMatch(/confirmados/);
    const s = await createSeries(
      ctx.recep,
      {
        type: "FIJO",
        courtId: ctx.courts[1].id,
        weekday: 1,
        startMin: 600,
        endMin: 660,
        validFrom: "2026-10-19",
        validUntil: "2026-10-19",
        clientId,
      },
      opts,
    );
    const occ = await db.booking.findFirstOrThrow({ where: { seriesId: s.seriesId! } });
    await releaseDate(ctx.recep, occ.id);
    expect(
      (
        await err(
          registerPayment(ctx.recep, { amount: 100, method: "EFECTIVO", bookingId: occ.id }),
        )
      ).message,
    ).toMatch(/confirmados/);
  });
  it("CONCURRENCIA: dos cobros completos simultáneos -> sólo uno entra", async () => {
    const b = await newBooking();
    const res = await Promise.all(
      [1, 2, 3, 4].map(() =>
        registerPayment(ctx.recep, { amount: b.price, method: "EFECTIVO", bookingId: b.id }).then(
          () => "ok",
          () => "no",
        ),
      ),
    );
    expect(res.filter((r) => r === "ok")).toHaveLength(1);
    expect(await db.payment.count({ where: { bookingId: b.id } })).toBe(1);
  });
  it("clases grupales: pago por alumno; el turno no se cobra directo", async () => {
    // La clase grupal no tiene tarifa (la maneja el club): el ADMIN carga el precio por alumno.
    const g = await createBooking(
      ctx.admin,
      {
        courtId: ctx.courts[2].id,
        date: "2027-02-01",
        startMin: 600,
        endMin: 660,
        type: "CLASE_GRUPAL",
        coachId,
        capacity: 4,
        price: 5000,
      },
      opts,
    );
    expect(g.price).toBe(5000);
    expect(
      (await err(registerPayment(ctx.recep, { amount: 100, method: "EFECTIVO", bookingId: g.id })))
        .message,
    ).toMatch(/por (alumno|jugador)/);
    const s1 = (await createClient(ctx.recep, { name: "Alumno P1" })).id;
    const s2 = (await createClient(ctx.recep, { name: "Alumno P2" })).id;
    await addParticipant(ctx.recep, { bookingId: g.id, clientId: s1 });
    await addParticipant(ctx.recep, { bookingId: g.id, clientId: s2 });
    let v = await getBooking(ctx.recep, g.id);
    expect(v).toMatchObject({ due: 10000, paid: 0, paymentStatus: "PENDIENTE" });
    const p1 = v.participants.find((p) => p.clientId === s1)!;
    await registerPayment(ctx.recep, { amount: 5000, method: "EFECTIVO", participantId: p1.id });
    v = await getBooking(ctx.recep, g.id);
    expect(v).toMatchObject({ due: 10000, paid: 5000, paymentStatus: "SENA" });
    expect(
      (
        await err(
          registerPayment(ctx.recep, { amount: 1, method: "EFECTIVO", participantId: p1.id }),
        )
      ).message,
    ).toMatch(/todo pago/);
    const p2 = v.participants.find((p) => p.clientId === s2)!;
    await registerPayment(ctx.recep, {
      amount: 5000,
      method: "TRANSFERENCIA",
      participantId: p2.id,
    });
    expect((await getBooking(ctx.recep, g.id)).paymentStatus).toBe("PAGADO");
  });
  it("bloqueos de torneo no se cobran; la inscripción sí, sin exceder el valor", async () => {
    const t = await createTournament(ctx.coord, {
      name: "Copa Pagos",
      kind: "SINGLE",
      startDate: "2027-03-05",
      endDate: "2027-03-05",
      entryFee: 8000,
    });
    await db.booking.create({
      data: {
        courtId: ctx.courts[3].id,
        date: "2027-03-05",
        startMin: 600,
        endMin: 660,
        type: "TORNEO_SINGLE_DOBLE",
        tournamentId: t.id,
        price: 0,
        createdById: ctx.admin.id,
      },
    });
    const blk = await db.booking.findFirstOrThrow({ where: { tournamentId: t.id } });
    expect(
      (
        await err(
          registerPayment(ctx.recep, { amount: 100, method: "EFECTIVO", bookingId: blk.id }),
        )
      ).message,
    ).toMatch(/inscripción/);
    const e = await addEntry(ctx.coord, { tournamentId: t.id, name: "Pareja X" });
    await registerPayment(ctx.recep, { amount: 3000, method: "EFECTIVO", tournamentEntryId: e.id });
    expect(
      (
        await err(
          registerPayment(ctx.recep, { amount: 6000, method: "EFECTIVO", tournamentEntryId: e.id }),
        )
      ).message,
    ).toMatch(/5\.000/);
    const r = await registerPayment(ctx.recep, {
      amount: 5000,
      method: "MERCADOPAGO",
      tournamentEntryId: e.id,
    });
    expect(r.status).toBe("PAGADO");
  });
});

describe("anular pagos", () => {
  it("cualquier rol; idempotente (segundo intento falla sin duplicar); auditado; no se borra", async () => {
    const b = await newBooking();
    const p = await registerPayment(ctx.recep, {
      amount: b.price,
      method: "EFECTIVO",
      bookingId: b.id,
    });
    expect((await getBooking(ctx.recep, b.id)).paymentStatus).toBe("PAGADO");
    await voidPayment(ctx.recep, p.id, "error de carga"); // recepción también puede anular
    const row = await db.payment.findUniqueOrThrow({ where: { id: p.id } });
    expect(row).toMatchObject({ voided: true, voidedById: ctx.recep.id });
    expect(row.voidedAt).not.toBeNull();
    expect((await getBooking(ctx.recep, b.id)).paymentStatus).toBe("PENDIENTE");
    expect((await err(voidPayment(ctx.admin, p.id))).message).toMatch(/ya está anulado/);
    expect(await db.auditLog.count({ where: { action: "PAYMENT_VOID", entityId: p.id } })).toBe(1);
    expect((await err(voidPayment(ctx.admin, "nope"))).code).toBe("NOT_FOUND");
    // tras anular se puede volver a cobrar
    await registerPayment(ctx.recep, { amount: b.price, method: "EFECTIVO", bookingId: b.id });
    expect(await db.payment.count({ where: { bookingId: b.id } })).toBe(2);
  });
});

describe("deuda y saldo a favor de clientes", () => {
  it("suma deuda de turnos pasados, a cobrar futuros y saldo por cancelados", async () => {
    const c = (await createClient(ctx.recep, { name: "Cliente Deuda" })).id;
    const past = await createBooking(
      ctx.admin,
      {
        courtId: ctx.courts[0].id,
        date: "2026-10-13",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId: c,
        confirmPast: true,
      },
      opts,
    );
    const pastPaid = await createBooking(
      ctx.admin,
      {
        courtId: ctx.courts[0].id,
        date: "2026-10-13",
        startMin: 720,
        endMin: 780,
        type: "DIA",
        clientId: c,
        confirmPast: true,
      },
      opts,
    );
    await registerPayment(ctx.admin, { amount: 3000, method: "EFECTIVO", bookingId: pastPaid.id });
    const future = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2026-11-02",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId: c,
      },
      opts,
    );
    const cancelled = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2026-11-03",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId: c,
      },
      opts,
    );
    await registerPayment(ctx.recep, { amount: 2500, method: "EFECTIVO", bookingId: cancelled.id });
    await cancelBooking(ctx.recep, { id: cancelled.id });
    // clase grupal como alumno (futura, sin pagar)
    const g = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[1].id,
        date: "2026-11-04",
        startMin: 600,
        endMin: 660,
        type: "CLASE_GRUPAL",
        coachId,
        capacity: 3,
      },
      opts,
    );
    await addParticipant(ctx.recep, { bookingId: g.id, clientId: c });
    // inscripción de torneo vigente (no comenzó) con seña
    const t = await createTournament(ctx.coord, {
      name: "Torneo Deuda",
      kind: "DOBLE",
      startDate: "2026-12-01",
      endDate: "2026-12-02",
      entryFee: 6000,
    });
    const e = await addEntry(ctx.coord, { tournamentId: t.id, name: "Pareja", clientIds: [c] });
    await registerPayment(ctx.recep, { amount: 1000, method: "EFECTIVO", tournamentEntryId: e.id });

    const soon = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2026-10-16",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId: c,
      },
      opts,
    );

    const bal = await clientBalance(ctx.recep, c, opts);
    // deuda: turnos pasados impagos + saldo de la inscripción (6000 - 1000)
    expect(bal.debt).toBe(past.price + (pastPaid.price - 3000) + 5000);
    // "próximos 7 días": sólo el turno del 16/10; el del 2/11 y la clase del 4/11 no entran
    expect(bal.upcoming).toBe(soon.price);
    expect(future.price).toBeGreaterThan(0);
    expect(bal.credit).toBe(2500);
    expect(bal.items.length).toBe(7);
    // anular el pago de un cancelado quita el saldo a favor
    const pay = await db.payment.findFirstOrThrow({ where: { bookingId: cancelled.id } });
    await voidPayment(ctx.admin, pay.id);
    expect((await clientBalance(ctx.recep, c, opts)).credit).toBe(0);
  });
  it("si el ADMIN baja el precio por debajo de lo pagado, el excedente queda como saldo a favor", async () => {
    const c = (await createClient(ctx.recep, { name: "Cliente Excedente" })).id;
    const b = await createBooking(
      ctx.admin,
      {
        courtId: ctx.courts[1].id,
        date: "2026-10-14",
        startMin: 900,
        endMin: 960,
        type: "DIA",
        clientId: c,
        confirmPast: true,
      },
      opts,
    );
    await registerPayment(ctx.admin, { amount: b.price, method: "EFECTIVO", bookingId: b.id });
    await updateBooking(ctx.admin, { id: b.id, price: 4000 }, opts);
    expect(await clientBalance(ctx.recep, c, opts)).toMatchObject({
      debt: 0,
      credit: b.price - 4000,
    });
  });
  it("no se registran pagos en inscripciones de un torneo cancelado", async () => {
    const t = await createTournament(ctx.coord, {
      name: "Torneo Muerto",
      kind: "SINGLE",
      startDate: "2027-05-01",
      endDate: "2027-05-02",
      entryFee: 3000,
    });
    const e = await addEntry(ctx.coord, { tournamentId: t.id, name: "Jugador" });
    await setTournamentStatus(ctx.coord, t.id, "CANCELADO", opts);
    expect(
      (
        await err(
          registerPayment(ctx.recep, { amount: 100, method: "EFECTIVO", tournamentEntryId: e.id }),
        )
      ).message,
    ).toMatch(/cancelado/);
  });
  it("torneo cancelado: lo pagado de la inscripción pasa a saldo a favor", async () => {
    const c = (await createClient(ctx.recep, { name: "Cliente Torneo" })).id;
    const t = await createTournament(ctx.coord, {
      name: "Torneo Cancel",
      kind: "EQUIPOS",
      startDate: "2026-12-10",
      endDate: "2026-12-11",
      entryFee: 4000,
    });
    const e = await addEntry(ctx.coord, { tournamentId: t.id, name: "Eq", clientIds: [c] });
    await registerPayment(ctx.recep, { amount: 4000, method: "EFECTIVO", tournamentEntryId: e.id });
    await db.tournament.update({ where: { id: t.id }, data: { status: "CANCELADO" } });
    expect(await clientBalance(ctx.recep, c, opts)).toMatchObject({
      debt: 0,
      upcoming: 0,
      credit: 4000,
    });
  });
});

describe("tarifas (ADMIN)", () => {
  const all = {
    sinLuz: 11000,
    conLuz: 15000,
    particularManana: 12500,
    particularTarde: 14500,
    equipos6: 60000,
    equipos4: 40000,
    interparque: 13000,
    torneoSingle: 41000,
    torneoDoble: 29000,
    masterSingle: 51000,
    masterDoble: 39000,
    ligaPartido: 110000,
    ligaInscripcion: 155000,
    torneoDescuentoSingle: 15,
  };
  it("RECEPCION no puede ver ni editar tarifas", async () => {
    expect((await err(listTariffs(ctx.recep))).code).toBe("FORBIDDEN");
    expect((await err(saveTariffs(ctx.recep, all))).code).toBe("FORBIDDEN");
  });
  it("ADMIN guarda las tarifas con auditoría y valida los precios", async () => {
    const before = await listTariffs(ctx.admin);
    await saveTariffs(ctx.admin, all);
    expect(await listTariffs(ctx.admin)).toEqual(all);
    expect(await db.auditLog.count({ where: { action: "TARIFFS_UPDATE" } })).toBe(1);
    expect((await err(saveTariffs(ctx.admin, { ...all, sinLuz: -1 }))).code).toBe("VALIDATION");
    expect((await err(saveTariffs(ctx.admin, { ...all, conLuz: 1.5 }))).code).toBe("VALIDATION");
    expect((await err(saveTariffs(ctx.admin, { ...all, torneoDescuentoSingle: 101 }))).code).toBe(
      "VALIDATION",
    );
    expect((await err(saveTariffs(ctx.admin, { ...all, equipos4: undefined }))).code).toBe(
      "VALIDATION",
    );
    await saveTariffs(ctx.admin, before);
  });
  it("las tarifas nuevas se aplican a los turnos futuros que seguían la tarifa y sin cobros", async () => {
    const before = await listTariffs(ctx.admin);
    const follows = await newBooking();
    const manual = await newBooking({ price: undefined });
    await updateBooking(ctx.admin, { id: manual.id, price: before.sinLuz + 500 });
    const paid = await newBooking();
    await registerPayment(ctx.recep, { bookingId: paid.id, amount: 1000, method: "EFECTIVO" });
    await saveTariffs(ctx.admin, { ...before, sinLuz: before.sinLuz + 2000 }, opts);
    expect((await getBooking(ctx.recep, follows.id)).price).toBe(before.sinLuz + 2000);
    expect((await getBooking(ctx.recep, manual.id)).price).toBe(before.sinLuz + 500);
    expect((await getBooking(ctx.recep, paid.id)).price).toBe(before.sinLuz);
    await saveTariffs(ctx.admin, before, opts);
  });
});

describe("cobro en varios medios a la vez", () => {
  async function turno(day: string, price = 10000) {
    const c = ctx.courts[2].id;
    const b = await createBooking(
      ctx.recep,
      { courtId: c, date: day, startMin: 600, endMin: 660, type: "DIA", clientId },
      { now: new Date("2026-10-01T15:00:00Z") },
    );
    await db.booking.update({ where: { id: b.id }, data: { price } });
    return b.id;
  }
  const part = (amount: number, method: string) => ({ amount, method });

  it("efectivo + Mercado Pago quedan en el mismo alquiler y completan el pago", async () => {
    const id = await turno("2026-11-23");
    const r = await registerPayments(ctx.recep, {
      bookingId: id,
      parts: [part(6000, "EFECTIVO"), part(4000, "MERCADOPAGO")],
    });
    expect(r).toMatchObject({ paid: 10000, due: 10000, status: "PAGADO" });
    const pays = await db.payment.findMany({
      where: { bookingId: id },
      orderBy: { amount: "desc" },
    });
    expect(pays.map((p) => [p.method, p.amount])).toEqual([
      ["EFECTIVO", 6000],
      ["MERCADOPAGO", 4000],
    ]);
  });

  it("se puede completar en etapas: una parte ahora y el resto más tarde, en otro medio", async () => {
    const id = await turno("2026-11-24");
    await registerPayments(ctx.recep, { bookingId: id, parts: [part(2500, "EFECTIVO")] });
    await registerPayment(ctx.recep, { bookingId: id, amount: 2500, method: "MERCADOPAGO" });
    const r = await registerPayments(ctx.recep, {
      bookingId: id,
      parts: [part(3000, "EFECTIVO"), part(2000, "MERCADOPAGO")],
    });
    expect(r).toMatchObject({ paid: 10000, status: "PAGADO" });
  });

  it("todo o nada: si la suma supera el saldo no se registra ninguna parte", async () => {
    const id = await turno("2026-11-25");
    await expect(
      registerPayments(ctx.recep, {
        bookingId: id,
        parts: [part(6000, "EFECTIVO"), part(5000, "MERCADOPAGO")],
      }),
    ).rejects.toThrow(/supera el saldo/);
    expect(await db.payment.count({ where: { bookingId: id } })).toBe(0);
  });

  it("admite hasta 6 montos aunque se repita el medio; no admite partes vacías ni más de 6", async () => {
    const id = await turno("2026-11-26");
    await expect(
      registerPayments(ctx.recep, {
        bookingId: id,
        parts: [1, 2, 3, 4, 5, 6, 7].map((n) => part(n * 100, "EFECTIVO")),
      }),
    ).rejects.toThrow(/Hasta 6/);
    await registerPayments(ctx.recep, {
      bookingId: id,
      parts: [part(1000, "EFECTIVO"), part(1000, "EFECTIVO"), part(1000, "MERCADOPAGO")],
    });
    expect(await db.payment.count({ where: { bookingId: id } })).toBe(3);
    await expect(registerPayments(ctx.recep, { bookingId: id, parts: [] })).rejects.toThrow();
  });
});
