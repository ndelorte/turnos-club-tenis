import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createBooking } from "@/server/bookings";
import {
  createCatalogItem,
  createSale,
  createTicket,
  deleteCatalogItem,
  listCatalog,
  listSales,
  settleBuffetSales,
  suggestItems,
  updateCatalogItem,
  voidSale,
} from "@/server/buffet";
import { getCashSummary } from "@/server/cash";
import { createClient } from "@/server/clients";
import { createCoach } from "@/server/coaches";
import { addParticipant } from "@/server/classes";
import { clientBalance, registerPayment, voidPayment } from "@/server/payments";
import { todayInClub } from "@/domain/time";
import { addEntry, createTournament } from "@/server/tournaments";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-15T15:00:00Z"); // 12:00 BA del 15/10
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;

beforeAll(async () => {
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Caja Cliente" })).id;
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

describe("buffet", () => {
  it("una venta con varios artículos: un renglón por artículo con el mismo ticket, todo o nada", async () => {
    const before = await db.buffetSale.count();
    const t = await createTicket(ctx.recep, {
      items: [
        { item: "Gatorade", quantity: 2, unitPrice: 2500 },
        { item: "Budín", quantity: 1, unitPrice: 1200 },
        { item: "Overgrip", quantity: 1, unitPrice: 9000 },
      ],
      method: "TRANSFERENCIA",
    });
    expect(t.total).toBe(2 * 2500 + 1200 + 9000);
    expect(t.sales).toHaveLength(3);
    const ticket = t.sales[0].ticketId;
    expect(ticket).toBeTruthy();
    expect(t.sales.every((x) => x.ticketId === ticket && x.paidMethod === "TRANSFERENCIA")).toBe(
      true,
    );
    expect(
      await db.auditLog.count({
        where: { action: "BUFFET_SALE_CREATE", entityId: { in: t.sales.map((x) => x.id) } },
      }),
    ).toBe(3);
    // Un renglón inválido: no se registra ninguno.
    await expect(
      createTicket(ctx.recep, {
        items: [
          { item: "Agua", quantity: 1, unitPrice: 1000 },
          { item: "Café", quantity: 1, unitPrice: 0 },
        ],
        method: "EFECTIVO",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await db.buffetSale.count()).toBe(before + 3);
    // Anular un artículo deja el resto de la venta.
    await voidSale(ctx.recep, t.sales[1].id);
    const rows = await db.buffetSale.findMany({ where: { ticketId: ticket } });
    expect(rows.filter((x) => !x.voided)).toHaveLength(2);
  });

  it("varios artículos a cuenta de un cliente: quedan como deuda y se cobran juntos", async () => {
    const debtorId = (await createClient(ctx.recep, { name: "Fiado Varios" })).id;
    const t = await createTicket(ctx.recep, {
      items: [
        { item: "Agua", quantity: 2, unitPrice: 1000 },
        { item: "Barrita", quantity: 1, unitPrice: 800 },
      ],
      onAccount: true,
      clientId: debtorId,
    });
    expect(t.sales.every((x) => !x.paid && x.clientId === debtorId)).toBe(true);
    expect((await clientBalance(ctx.admin, debtorId)).breakdown.BUFFET).toBe(2800);
    await settleBuffetSales(ctx.recep, { clientId: debtorId, method: "EFECTIVO" });
    expect((await clientBalance(ctx.admin, debtorId)).breakdown.BUFFET).toBe(0);
  });

  it("el total lo calcula el servidor y queda auditado", async () => {
    const s = await createSale(ctx.recep, {
      item: " Agua mineral ",
      quantity: 3,
      unitPrice: 1500,
      method: "EFECTIVO",
    });
    expect(s).toMatchObject({
      item: "Agua mineral",
      total: 4500,
      voided: false,
      createdById: ctx.recep.id,
    });
    expect(
      await db.auditLog.count({ where: { action: "BUFFET_SALE_CREATE", entityId: s.id } }),
    ).toBe(1);
    // un "total" enviado por el cliente se ignora
    const forged = await createSale(ctx.recep, {
      item: "Gatorade",
      quantity: 2,
      unitPrice: 2000,
      method: "MERCADOPAGO",
      total: 1,
    });
    expect(forged.total).toBe(4000);
  });
  it("validaciones", async () => {
    const ok = { item: "x", quantity: 1, unitPrice: 100, method: "EFECTIVO" };
    for (const bad of [
      { item: " " },
      { quantity: 0 },
      { quantity: 1.5 },
      { quantity: 2000 },
      { unitPrice: 0 },
      { unitPrice: -5 },
      { unitPrice: 10.5 },
      { method: "CHEQUE" },
    ]) {
      expect((await err(createSale(ctx.recep, { ...ok, ...bad }))).code).toBe("VALIDATION");
    }
    expect((await err(createSale(null as never, ok))).code).toBe("UNAUTHENTICATED");
  });
  it("anular: sólo ADMIN, idempotente, auditado y sin borrar", async () => {
    const s = await createSale(ctx.recep, {
      item: "Barrita",
      quantity: 1,
      unitPrice: 900,
      method: "EFECTIVO",
    });
    await voidSale(ctx.recep, s.id, "error");
    const row = await db.buffetSale.findUniqueOrThrow({ where: { id: s.id } });
    expect(row).toMatchObject({ voided: true, voidedById: ctx.recep.id });
    expect((await err(voidSale(ctx.admin, s.id))).message).toMatch(/ya está anulada/);
    expect((await err(voidSale(ctx.admin, "nope"))).code).toBe("NOT_FOUND");
    expect(await db.auditLog.count({ where: { action: "BUFFET_SALE_VOID", entityId: s.id } })).toBe(
      1,
    );
  });
  it("RECEPCION sólo ve sus ventas de hoy y sin totales; ADMIN ve todo con totales sin anuladas", async () => {
    const other = await db.user.create({
      data: { username: "otra", name: "Otra", role: "RECEPCION", passwordHash: "x" },
    });
    const otherActor = { id: other.id, username: "otra", name: "Otra", role: "RECEPCION" as const };
    // ventas en el día "de hoy" del reloj inyectado: se fuerza createdAt
    const mk = async (
      actor: typeof ctx.recep,
      item: string,
      total: number,
      method: string,
      at: string,
    ) =>
      db.buffetSale.create({
        data: {
          item,
          quantity: 1,
          unitPrice: total,
          total,
          method,
          createdById: actor.id,
          createdAt: new Date(at),
          paidAt: new Date(at),
          paidMethod: method,
        },
      });
    await mk(ctx.recep, "S1", 1000, "EFECTIVO", "2026-10-15T14:00:00Z");
    await mk(otherActor, "S2", 2000, "TRANSFERENCIA", "2026-10-15T16:00:00Z");
    const voided = await mk(ctx.recep, "S3", 500, "EFECTIVO", "2026-10-15T17:00:00Z");
    await db.buffetSale.update({ where: { id: voided.id }, data: { voided: true } });
    await mk(ctx.recep, "ayer", 700, "EFECTIVO", "2026-10-14T20:00:00Z");

    const mine = await listSales(ctx.recep, "2026-10-14", opts); // la fecha se ignora para RECEPCION
    expect(mine.date).toBe("2026-10-15");
    expect(mine.total).toBeNull();
    expect(mine.sales.map((s) => s.item).sort()).toEqual(["S1", "S3"]);

    const all = await listSales(ctx.admin, "2026-10-15", opts);
    expect(all.sales.map((s) => s.item).sort()).toEqual(["S1", "S2", "S3"]);
    expect(all.total).toBe(3000);
    expect(all.byMethod).toEqual({ EFECTIVO: 1000, TRANSFERENCIA: 2000 });
    expect((await listSales(ctx.admin, "2026-10-14", opts)).total).toBe(700);
  });
  it("autocompleta artículos usados con su último precio", async () => {
    await createSale(ctx.recep, {
      item: "Pelotas Head",
      quantity: 1,
      unitPrice: 5000,
      method: "EFECTIVO",
    });
    await createSale(ctx.recep, {
      item: "pelotas head",
      quantity: 1,
      unitPrice: 5500,
      method: "EFECTIVO",
    });
    const r = await suggestItems(ctx.recep, "PELOTAS");
    expect(r).toHaveLength(1);
    expect(r[0].unitPrice).toBe(5500);
    // un segundo artículo propio de este test, para no depender de lo que dejan otros
    await createSale(ctx.recep, {
      item: "Pelotas Wilson",
      quantity: 1,
      unitPrice: 4800,
      method: "EFECTIVO",
    });
    expect((await suggestItems(ctx.recep)).length).toBeGreaterThan(1);
  });
});

describe("caja", () => {
  it("sólo ADMIN", async () => {
    expect(
      (await err(getCashSummary(ctx.recep, { from: "2026-10-15", to: "2026-10-15" }))).code,
    ).toBe("FORBIDDEN");
    expect(
      (await err(getCashSummary(ctx.admin, { from: "2026-10-16", to: "2026-10-15" }))).code,
    ).toBe("VALIDATION");
    expect((await err(getCashSummary(ctx.admin, { from: "x", to: "y" }))).code).toBe("VALIDATION");
  });

  it("total = suma exacta de pagos + buffet no anulados, separando Canchas/Buffet y por medio", async () => {
    // Datos aislados en una ventana de fechas propia (2027-06-01..03, hora del club)
    const at = (d: string, hhmm: string) => new Date(`${d}T${hhmm}:00-03:00`);
    const coachId = (await createCoach(ctx.recep, { name: "Profe Caja" })).id;
    const b1 = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2027-06-02",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId,
      },
      opts,
    );
    const g = await createBooking(
      ctx.admin,
      {
        courtId: ctx.courts[1].id,
        date: "2027-06-02",
        startMin: 600,
        endMin: 660,
        type: "CLASE_GRUPAL",
        coachId,
        capacity: 3,
        price: 5000,
      },
      opts,
    );
    await addParticipant(ctx.recep, { bookingId: g.id, clientId });
    const part = await db.bookingParticipant.findFirstOrThrow({ where: { bookingId: g.id } });
    const t = await createTournament(ctx.coord, {
      name: "Copa Caja",
      kind: "EQUIPOS",
      startDate: "2027-06-10",
      endDate: "2027-06-11",
      entryFee: 7000,
    });
    const e = await addEntry(ctx.coord, { tournamentId: t.id, name: "Eq Caja" });

    const pay = async (input: object, when: Date) => {
      const r = await registerPayment(ctx.recep, input);
      await db.payment.update({ where: { id: r.id }, data: { paidAt: when } });
      return r.id;
    };
    const p1 = await pay(
      { amount: 6000, method: "EFECTIVO", bookingId: b1.id },
      at("2027-06-02", "10:00"),
    );
    await pay(
      { amount: 4000, method: "TRANSFERENCIA", bookingId: b1.id },
      at("2027-06-02", "23:59"),
    );
    await pay(
      { amount: 5000, method: "MERCADOPAGO", participantId: part.id },
      at("2027-06-03", "09:00"),
    );
    await pay(
      { amount: 7000, method: "EFECTIVO", tournamentEntryId: e.id },
      at("2027-06-03", "12:00"),
    );
    // fuera de rango (justo antes de medianoche del día anterior y justo después)
    const b2 = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[2].id,
        date: "2027-06-05",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId,
      },
      opts,
    );
    await pay({ amount: 1111, method: "EFECTIVO", bookingId: b2.id }, at("2027-05-31", "23:59"));
    await pay({ amount: 2222, method: "EFECTIVO", bookingId: b2.id }, at("2027-06-04", "00:00"));
    // un pago anulado dentro del rango no suma
    const voidedId = await pay(
      { amount: 3333, method: "EFECTIVO", bookingId: b2.id },
      at("2027-06-02", "15:00"),
    );
    await voidPayment(ctx.admin, voidedId);

    const sale = async (item: string, total: number, method: string, when: Date, voided = false) =>
      db.buffetSale.create({
        data: {
          item,
          quantity: 1,
          unitPrice: total,
          total,
          method,
          createdById: ctx.recep.id,
          createdAt: when,
          paidAt: when,
          paidMethod: method,
          voided,
        },
      });
    await sale("a", 1500, "EFECTIVO", at("2027-06-01", "00:00"));
    await sale("b", 2500, "MERCADOPAGO", at("2027-06-03", "23:59"));
    await sale("c", 999, "EFECTIVO", at("2027-06-02", "11:00"), true);
    await sale("fuera", 888, "EFECTIVO", at("2027-06-04", "00:00"));

    const c = await getCashSummary(ctx.admin, { from: "2027-06-01", to: "2027-06-03" });
    expect(c.courts.total).toBe(6000 + 4000 + 5000 + 7000);
    expect(c.courts.byMethod).toEqual({ EFECTIVO: 13000, TRANSFERENCIA: 4000, MERCADOPAGO: 5000 });
    expect(c.buffet.total).toBe(4000);
    expect(c.buffet.byMethod).toEqual({ EFECTIVO: 1500, MERCADOPAGO: 2500 });
    expect(c.total).toBe(22000 + 4000);
    expect(c.byMethod).toEqual({ EFECTIVO: 14500, TRANSFERENCIA: 4000, MERCADOPAGO: 7500 });
    expect(c.byMethod.EFECTIVO + c.byMethod.TRANSFERENCIA + c.byMethod.MERCADOPAGO).toBe(c.total);
    expect(c.voidedCount).toBe(2);
    // lista de movimientos: incluye las anuladas marcadas, todas las del rango
    expect(c.movements.filter((m) => !m.voided).reduce((a, m) => a + m.amount, 0)).toBe(c.total);
    expect(
      c.movements
        .filter((m) => m.voided)
        .map((m) => m.amount)
        .sort((a, b) => a - b),
    ).toEqual([999, 3333]);
    expect(c.movements).toHaveLength(5 + 3);
    expect(c.movements.some((m) => m.concept.startsWith("Inscripción Copa Caja"))).toBe(true);
    expect(p1).toBeTruthy();
    // anular un pago lo saca de la caja (el dinero no se pierde: sigue en la lista)
    await voidPayment(ctx.admin, p1);
    const c2 = await getCashSummary(ctx.admin, { from: "2027-06-01", to: "2027-06-03" });
    expect(c2.total).toBe(c.total - 6000);
    expect(c2.movements.find((m) => m.id === p1)?.voided).toBe(true);
    // pago a las 23:59 locales (02:59 UTC del día siguiente) cae en el día local correcto
    const d2 = await getCashSummary(ctx.admin, { from: "2027-06-02", to: "2027-06-02" });
    expect(d2.courts.byMethod).toEqual({ TRANSFERENCIA: 4000 }); // p1 (efectivo 10:00) fue anulado arriba
    const d3 = await getCashSummary(ctx.admin, { from: "2027-06-03", to: "2027-06-03" });
    expect(d3.courts.byMethod).toEqual({ MERCADOPAGO: 5000, EFECTIVO: 7000 });
    // un día de buffet solo
    const day = await getCashSummary(ctx.admin, { from: "2027-06-03", to: "2027-06-03" });
    expect(day.buffet.total).toBe(2500);
    expect(day.courts.total).toBe(12000);
  });

  it("el concepto de un turno se lee en lenguaje del club (tipo · día/mes · cliente)", async () => {
    const c = await createClient(ctx.recep, { name: "Lucía Concepto" });
    const b = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[2].id,
        date: "2027-07-13",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId: c.id,
      },
      opts,
    );
    await registerPayment(ctx.recep, { bookingId: b.id, amount: 1000, method: "EFECTIVO" }, opts);
    const day = await getCashSummary(ctx.admin, { from: "2020-01-01", to: "2035-12-31" });
    const mv = day.movements.find((m) => m.concept.includes("Lucía Concepto"));
    expect(mv?.concept).toBe("Turno del día · 13/07 · Lucía Concepto");
  });
});

describe("catálogo del buffet: edición de precios", () => {
  it("sólo ADMIN cambia el precio, queda auditado y no toca ventas ya hechas", async () => {
    const sale = await createSale(ctx.recep, {
      item: "Gatorade",
      quantity: 1,
      unitPrice: 2000,
      method: "EFECTIVO",
    });
    const item = await db.buffetItem.findFirstOrThrow({ where: { key: "gatorade" } });
    expect((await err(updateCatalogItem(ctx.recep, { id: item.id, unitPrice: 2500 }))).code).toBe(
      "FORBIDDEN",
    );
    await updateCatalogItem(ctx.admin, { id: item.id, unitPrice: 2500 });
    expect((await db.buffetItem.findUniqueOrThrow({ where: { id: item.id } })).unitPrice).toBe(
      2500,
    );
    expect((await db.buffetSale.findUniqueOrThrow({ where: { id: sale.id } })).unitPrice).toBe(
      2000,
    );
    expect(
      await db.auditLog.count({ where: { action: "BUFFET_ITEM_UPDATE", entityId: item.id } }),
    ).toBe(1);
    expect((await err(updateCatalogItem(ctx.admin, { id: item.id, unitPrice: 0 }))).code).toBe(
      "VALIDATION",
    );
  });
});

describe("catálogo del buffet: alta con categoría", () => {
  it("sólo ADMIN agrega artículos; la categoría agrupa y se puede cambiar; sin duplicados", async () => {
    const input = { name: "Alfajor Triple", unitPrice: 1800, category: "Galletitas" };
    expect((await err(createCatalogItem(ctx.recep, input))).code).toBe("FORBIDDEN");
    await createCatalogItem(ctx.admin, input);
    const item = (await listCatalog(ctx.admin)).find((i) => i.name === "Alfajor Triple")!;
    expect(item).toMatchObject({ unitPrice: 1800, category: "Galletitas", active: true });
    // mismo nombre (sin importar mayúsculas) = duplicado
    expect(
      (await err(createCatalogItem(ctx.admin, { ...input, name: "ALFAJOR triple" }))).code,
    ).toBe("VALIDATION");
    expect((await err(createCatalogItem(ctx.admin, { ...input, unitPrice: 0 }))).code).toBe(
      "VALIDATION",
    );
    // aparece en las sugerencias de la venta, con su categoría
    expect((await suggestItems(ctx.recep, "alfaj")).map((x) => [x.item, x.category])).toEqual([
      ["Alfajor Triple", "Galletitas"],
    ]);
    // cambiar la categoría sin tocar el precio; null la quita
    await updateCatalogItem(ctx.admin, { id: item.id, unitPrice: 1800, category: "Kiosco" });
    expect((await db.buffetItem.findUniqueOrThrow({ where: { id: item.id } })).category).toBe(
      "Kiosco",
    );
    await updateCatalogItem(ctx.admin, { id: item.id, unitPrice: 1800 }); // sin la clave: no cambia
    expect((await db.buffetItem.findUniqueOrThrow({ where: { id: item.id } })).category).toBe(
      "Kiosco",
    );
    await updateCatalogItem(ctx.admin, { id: item.id, unitPrice: 1800, category: null });
    expect((await db.buffetItem.findUniqueOrThrow({ where: { id: item.id } })).category).toBeNull();
  });

  it("una venta cobrada puede llevar cliente y figura en las ventas del día", async () => {
    const c = (await createClient(ctx.recep, { name: "Cliente Con Venta" })).id;
    await createSale(ctx.recep, {
      item: "Agua",
      quantity: 1,
      unitPrice: 1000,
      method: "EFECTIVO",
      clientId: c,
    });
    const day = await listSales(ctx.admin, todayInClub());
    const mine = day.sales.find((x) => x.clientId === c)!;
    expect(mine).toMatchObject({ clientName: "Cliente Con Venta", paid: true });
    // cobrada: no genera deuda
    expect((await clientBalance(ctx.recep, c)).debt).toBe(0);
  });
});

describe("catálogo del buffet: renombrar y eliminar", () => {
  it("sólo ADMIN renombra (sin pisar otro) y elimina sin tocar ventas; auditado", async () => {
    const sale = await createSale(ctx.recep, {
      item: "Chocolatada",
      quantity: 1,
      unitPrice: 1500,
      method: "EFECTIVO",
    });
    await createCatalogItem(ctx.admin, { name: "Pepsi", unitPrice: 1200, category: null });
    const item = await db.buffetItem.findFirstOrThrow({ where: { key: "chocolatada" } });
    expect(
      (await err(updateCatalogItem(ctx.recep, { id: item.id, name: "Toddy", unitPrice: 1500 })))
        .code,
    ).toBe("FORBIDDEN");
    expect(
      (await err(updateCatalogItem(ctx.admin, { id: item.id, name: "PEPSI", unitPrice: 1500 })))
        .code,
    ).toBe("VALIDATION");
    await updateCatalogItem(ctx.admin, { id: item.id, name: "Toddy", unitPrice: 1500 });
    expect(await db.buffetItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({
      name: "Toddy",
      key: "toddy",
    });

    expect((await err(deleteCatalogItem(ctx.recep, item.id))).code).toBe("FORBIDDEN");
    await deleteCatalogItem(ctx.admin, item.id);
    expect(await db.buffetItem.findUnique({ where: { id: item.id } })).toBeNull();
    expect((await db.buffetSale.findUniqueOrThrow({ where: { id: sale.id } })).item).toBe(
      "Chocolatada",
    );
    expect(
      await db.auditLog.count({ where: { action: "BUFFET_ITEM_DELETE", entityId: item.id } }),
    ).toBe(1);
    expect((await err(deleteCatalogItem(ctx.admin, item.id))).code).toBe("NOT_FOUND");
  });
});

describe("cobro de un turno de un día pasado", () => {
  it("entra en la caja del día del turno, no en la del día en que se cobra", async () => {
    // 14/10 18:00–19:30, cobrado el 15/10 a las 12:00 BA
    const b = await createBooking(
      ctx.admin,
      {
        courtId: ctx.courts[3].id,
        date: "2026-10-14",
        startMin: 1080,
        endMin: 1170,
        type: "DIA",
        clientId,
        price: 9100,
        confirmPast: true,
      },
      opts,
    );
    const p = await registerPayment(
      ctx.recep,
      { amount: 9100, method: "EFECTIVO", bookingId: b.id },
      opts,
    );
    const row = await db.payment.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.paidAt.toISOString()).toBe("2026-10-14T22:30:00.000Z"); // 19:30 BA del 14/10
    const ayer = await getCashSummary(ctx.admin, { from: "2026-10-14", to: "2026-10-14" });
    expect(ayer.movements.some((m) => m.id === p.id)).toBe(true);
    const hoy = await getCashSummary(ctx.admin, { from: "2026-10-15", to: "2026-10-15" });
    expect(hoy.movements.some((m) => m.id === p.id)).toBe(false);

    // una seña de un turno futuro sigue entrando hoy
    const f = await createBooking(
      ctx.admin,
      {
        courtId: ctx.courts[3].id,
        date: "2026-10-20",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId,
        price: 5000,
      },
      opts,
    );
    const s = await registerPayment(
      ctx.recep,
      { amount: 2000, method: "EFECTIVO", bookingId: f.id },
      opts,
    );
    expect((await db.payment.findUniqueOrThrow({ where: { id: s.id } })).paidAt).toEqual(NOW);
  });
});
