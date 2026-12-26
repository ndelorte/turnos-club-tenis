import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { cancelBooking, createBooking } from "@/server/bookings";
import { createSale, settleBuffetSales, voidSale } from "@/server/buffet";
import { getCashSummary } from "@/server/cash";
import { addParticipant } from "@/server/classes";
import { createClient, listClientsWithDebt } from "@/server/clients";
import { createCoach } from "@/server/coaches";
import { clientBalance, debtSummary, registerPayment } from "@/server/payments";
import { createSeries } from "@/server/recurring";
import { revenueReport } from "@/server/reports";
import { addEntry, createTournament } from "@/server/tournaments";
import { todayInClub, addDays } from "@/domain/time";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-15T15:00:00Z"); // jueves 15/10, 12:00 BA
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;

beforeAll(async () => {
  ctx = await seedTestDb();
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

const newClient = async (name: string) => (await createClient(ctx.recep, { name })).id;
const fiado = (clientId: string | null, over: Record<string, unknown> = {}) =>
  createSale(ctx.recep, {
    item: "Alfajor",
    quantity: 3,
    unitPrice: 1500,
    onAccount: true,
    clientId,
    ...over,
  });
const cashToday = () => {
  const d = todayInClub();
  return getCashSummary(ctx.admin, { from: d, to: d });
};

describe("buffet a cuenta (fiado)", () => {
  it("una venta a cuenta exige cliente, no tiene medio y no entra en caja", async () => {
    const c = await newClient("Fiado Uno");
    expect((await err(fiado(null))).code).toBe("VALIDATION");
    expect((await err(fiado("no-existe"))).code).toBe("VALIDATION");
    const before = await cashToday();
    const s = await fiado(c, { method: "EFECTIVO" }); // el medio se ignora: todavía no se cobró
    expect(s).toMatchObject({
      paid: false,
      method: null,
      paidAt: null,
      paidMethod: null,
      clientId: c,
      total: 4500,
    });
    const after = await cashToday();
    expect(after.buffet.total).toBe(before.buffet.total);
    expect(after.total).toBe(before.total);
    expect(after.movements.some((m) => m.id === s.id)).toBe(false);
    // es deuda del cliente, tipo BUFFET:<artículo>
    const bal = await clientBalance(ctx.recep, c, opts);
    expect(bal.debt).toBe(4500);
    expect(bal.breakdown).toEqual({ TURNOS: 0, CLASES: 0, TORNEOS: 0, BUFFET: 4500 });
    expect(bal.items).toMatchObject([{ type: "BUFFET:Alfajor", due: 4500, paid: 0, owed: 4500 }]);
    // una venta normal exige medio
    expect((await err(createSale(ctx.recep, { item: "x", quantity: 1, unitPrice: 10 }))).code).toBe(
      "VALIDATION",
    );
  });

  it("al cobrarla entra en caja el día del cobro, en Buffet y con el medio de cobro; deja de ser deuda", async () => {
    const c = await newClient("Fiado Dos");
    const s = await fiado(c);
    const before = await cashToday();
    // vendida hace 3 días: la caja de ese día NO la cuenta; la de hoy sí
    const old = addDays(todayInClub(), -3);
    await db.buffetSale.update({
      where: { id: s.id },
      data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
    });
    // recepción puede cobrar
    const r = await settleBuffetSales(ctx.recep, { saleIds: [s.id], method: "TRANSFERENCIA" });
    expect(r).toMatchObject({ count: 1, total: 4500, cashClosed: false });
    const row = await db.buffetSale.findUniqueOrThrow({ where: { id: s.id } });
    expect(row).toMatchObject({
      paid: true,
      paidMethod: "TRANSFERENCIA",
      paidById: ctx.recep.id,
      method: null,
    });
    expect(row.paidAt).toBeInstanceOf(Date);
    expect(
      await db.auditLog.count({ where: { action: "BUFFET_SALE_SETTLE", entityId: s.id } }),
    ).toBe(1);

    const after = await cashToday();
    expect(after.buffet.total).toBe(before.buffet.total + 4500);
    expect(after.buffet.byMethod.TRANSFERENCIA).toBe(
      (before.buffet.byMethod.TRANSFERENCIA ?? 0) + 4500,
    );
    const mv = after.movements.find((m) => m.id === s.id)!;
    expect(mv).toMatchObject({ kind: "BUFFET", amount: 4500, method: "TRANSFERENCIA" });
    expect(mv.concept).toMatch(/a cuenta de Fiado Dos/);
    const oldCash = await getCashSummary(ctx.admin, { from: old, to: old });
    expect(oldCash.movements.some((m) => m.id === s.id)).toBe(false);
    // reporte de recaudación y totales de buffet: por fecha de cobro
    const t = todayInClub();
    const rev = await revenueReport(ctx.admin, { from: old, to: t });
    expect(rev.rows.find((x) => x.period === t)!.buffet).toBeGreaterThanOrEqual(4500);
    expect(rev.rows.find((x) => x.period === old)?.buffet ?? 0).toBe(0);
    expect((await clientBalance(ctx.recep, c, opts)).debt).toBe(0);
    // no se cobra dos veces
    expect(
      (await err(settleBuffetSales(ctx.recep, { saleIds: [s.id], method: "EFECTIVO" }))).code,
    ).toBe("VALIDATION");
    expect(
      (await err(settleBuffetSales(ctx.recep, { clientId: c, method: "EFECTIVO" }))).code,
    ).toBe("VALIDATION");
  });

  it("cobrar por cliente cobra todo lo pendiente; el medio debe estar habilitado; ventas ajenas/anuladas no", async () => {
    const c = await newClient("Fiado Tres");
    const other = await newClient("Fiado Otro");
    const a = await fiado(c);
    const b = await fiado(c, { item: "Agua", quantity: 1, unitPrice: 1000 });
    const o = await fiado(other);
    await db.setting.update({
      where: { key: "payment_methods_enabled" },
      data: { value: "EFECTIVO" },
    });
    expect(
      (await err(settleBuffetSales(ctx.recep, { clientId: c, method: "TRANSFERENCIA" }))).code,
    ).toBe("VALIDATION");
    await db.setting.update({
      where: { key: "payment_methods_enabled" },
      data: { value: "EFECTIVO,TRANSFERENCIA,MERCADOPAGO" },
    });
    expect((await err(settleBuffetSales(ctx.recep, { method: "EFECTIVO" }))).code).toBe(
      "VALIDATION",
    );
    expect(
      (await err(settleBuffetSales(ctx.recep, { saleIds: ["nope"], method: "EFECTIVO" }))).code,
    ).toBe("NOT_FOUND");
    expect(
      (await err(settleBuffetSales(null as never, { clientId: c, method: "EFECTIVO" }))).code,
    ).toBe("UNAUTHENTICATED");
    expect(await settleBuffetSales(ctx.recep, { clientId: c, method: "EFECTIVO" })).toEqual({
      count: 2,
      total: a.total + b.total,
      cashClosed: false,
    });
    expect((await clientBalance(ctx.recep, c, opts)).debt).toBe(0);
    expect((await clientBalance(ctx.recep, other, opts)).debt).toBe(o.total);
  });

  it("anular una venta pendiente (cualquier rol); nunca es deuda ni se puede cobrar; no entra en caja", async () => {
    const c = await newClient("Fiado Cuatro");
    const s = await fiado(c);
    expect((await clientBalance(ctx.recep, c, opts)).debt).toBe(4500);
    const before = await cashToday();
    await voidSale(ctx.recep, s.id, "se equivocó");
    expect((await clientBalance(ctx.recep, c, opts)).debt).toBe(0);
    expect(
      (await err(settleBuffetSales(ctx.recep, { saleIds: [s.id], method: "EFECTIVO" }))).code,
    ).toBe("VALIDATION");
    expect(
      (await err(settleBuffetSales(ctx.recep, { clientId: c, method: "EFECTIVO" }))).code,
    ).toBe("VALIDATION");
    const after = await cashToday();
    expect(after.total).toBe(before.total);
    expect(after.voidedCount).toBe(before.voidedCount); // pendiente anulada: nunca fue plata
  });

  it("la caja sigue siendo la suma exacta de pagos + buffet cobrado no anulado", async () => {
    const c = await newClient("Fiado Cinco");
    await fiado(c);
    const paidOne = await fiado(c, { item: "Gaseosa", quantity: 1, unitPrice: 2000 });
    await settleBuffetSales(ctx.recep, { saleIds: [paidOne.id], method: "MERCADOPAGO" });
    await createSale(ctx.recep, {
      item: "Contado",
      quantity: 2,
      unitPrice: 700,
      method: "EFECTIVO",
    });
    const cash = await cashToday();
    const live = cash.movements.filter((m) => !m.voided);
    expect(live.reduce((a, m) => a + m.amount, 0)).toBe(cash.total);
    expect(cash.courts.total + cash.buffet.total).toBe(cash.total);
    expect(Object.values(cash.byMethod).reduce((a, v) => a + v, 0)).toBe(cash.total);
    expect(Object.values(cash.buffet.byMethod).reduce((a, v) => a + v, 0)).toBe(cash.buffet.total);
    expect(cash.byMethod[""]).toBeUndefined();
  });
});

describe("debtSummary", () => {
  it("coincide con clientBalance para un cliente con todos los tipos de deuda", async () => {
    const coachId = (await createCoach(ctx.recep, { name: "Profe Deuda" })).id;
    const c = await newClient("Deudor Total");
    const other = await newClient("Sin Deuda");
    // turno pasado impago
    await createBooking(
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
    // turno cancelado con pago: saldo a favor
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
    // clase grupal por clase (pasada, impaga)
    const g = await createBooking(
      ctx.admin,
      {
        courtId: ctx.courts[1].id,
        date: "2026-10-14",
        startMin: 600,
        endMin: 660,
        type: "CLASE_GRUPAL",
        coachId,
        capacity: 3,
        price: 5000,
        confirmPast: true,
      },
      opts,
    );
    await addParticipant(ctx.admin, { bookingId: g.id, clientId: c });
    // cuota mensual del mes en curso
    const sr = await createSeries(
      ctx.admin,
      {
        type: "CLASE_GRUPAL",
        courtId: ctx.courts[2].id,
        weekday: 3,
        startMin: 1170,
        endMin: 1260,
        validFrom: "2026-10-21",
        coachId,
        capacity: 5,
        billing: "MENSUAL",
        monthlyPrice: 60000,
      },
      opts,
    );
    const first = await db.booking.findFirstOrThrow({
      where: { seriesId: sr.seriesId! },
      orderBy: { date: "asc" },
    });
    await addParticipant(ctx.recep, { bookingId: first.id, clientId: c, scope: "SERIES_FUTURE" });
    // inscripción de torneo (compartida con otro cliente) con seña
    const t = await createTournament(ctx.coord, {
      name: "Copa Deuda",
      kind: "DOBLE",
      startDate: "2026-12-01",
      endDate: "2026-12-02",
      entryFee: 8000,
    });
    const e = await addEntry(ctx.coord, { tournamentId: t.id, clientIds: [c, other] });
    await registerPayment(ctx.recep, { amount: 3000, method: "EFECTIVO", tournamentEntryId: e.id });
    // fiado
    await fiado(c);

    const bal = await clientBalance(ctx.recep, c, opts);
    expect(bal.breakdown.TURNOS).toBeGreaterThan(0);
    expect(bal.breakdown.CLASES).toBeGreaterThanOrEqual(60000 + 5000);
    expect(bal.breakdown.TORNEOS).toBe(5000);
    expect(bal.breakdown.BUFFET).toBe(4500);
    expect(bal.credit).toBe(2500);
    const sum = Object.values(bal.breakdown).reduce((a, v) => a + v, 0);
    expect(sum).toBe(bal.debt);
    expect(bal.items.reduce((a, i) => a + i.owed, 0)).toBe(bal.debt);

    const ids = [c, other];
    const batch = await debtSummary(ctx.recep, ids, opts);
    for (const id of ids) {
      const b = await clientBalance(ctx.recep, id, opts);
      expect(batch[id]).toEqual({ debt: b.debt, credit: b.credit });
    }
    // sin ids: todos los clientes con movimientos, mismos números
    const everyone = await debtSummary(ctx.recep, undefined, opts);
    expect(everyone[c]).toEqual({ debt: bal.debt, credit: bal.credit });
    expect(everyone[other]).toEqual({ debt: 5000, credit: 0 });
    for (const [id, v] of Object.entries(everyone)) {
      const b = await clientBalance(ctx.recep, id, opts);
      expect(v).toEqual({ debt: b.debt, credit: b.credit });
    }
    expect(await debtSummary(ctx.recep, [], opts)).toEqual({});
    expect((await err(debtSummary(null as never, ids))).code).toBe("UNAUTHENTICATED");
  });

  it("listado de clientes con deuda: columna y filtro «solo deudores» ordenado por deuda desc", async () => {
    const a = await newClient("Zeta Moroso Chico");
    const b = await newClient("Alfa Moroso Grande");
    const clean = await newClient("Zeta Al Dia");
    await fiado(a, { quantity: 1, unitPrice: 1000 });
    await fiado(b, { quantity: 1, unitPrice: 9000 });
    const all = await listClientsWithDebt(ctx.recep, { q: "Moroso" }, opts);
    expect(all.map((c) => [c.name, c.debt])).toEqual([
      ["Alfa Moroso Grande", 9000],
      ["Zeta Moroso Chico", 1000],
    ]);
    const only = await listClientsWithDebt(ctx.recep, { onlyDebtors: true }, opts);
    const idx = (id: string) => only.findIndex((c) => c.id === id);
    expect(idx(b)).toBeGreaterThanOrEqual(0);
    expect(idx(b)).toBeLessThan(idx(a));
    expect(idx(clean)).toBe(-1);
    expect(only.every((c) => c.debt > 0)).toBe(true);
    expect(only.map((c) => c.debt)).toEqual([...only.map((c) => c.debt)].sort((x, y) => y - x));
    const zeta = await listClientsWithDebt(ctx.recep, { q: "Zeta", onlyDebtors: true }, opts);
    expect(zeta.map((c) => c.id)).toEqual([a]);
    const withClean = await listClientsWithDebt(ctx.recep, { q: "Al Dia" }, opts);
    expect(withClean[0]).toMatchObject({ id: clean, debt: 0 });
  });
});
