import { beforeAll, describe, expect, it } from "vitest";
import { db, writeTx } from "@/server/db";
import {
  cancelBooking,
  createBooking,
  getBooking,
  listDay,
  suggestBookingPrice,
  updateBooking,
} from "@/server/bookings";
import { createClient, listClients, searchClients, updateClient } from "@/server/clients";
import { createCoach, listCoaches, updateCoach } from "@/server/coaches";
import { AppError } from "@/server/errors";
import { addDays, weekdayOf } from "@/domain/time";
import { seedTestDb } from "../helpers/fixtures";
import { rawInSchema } from "../helpers/raw";

const NOW = new Date("2026-10-01T15:00:00Z"); // 12:00 en Buenos Aires
const SAT = "2026-10-10"; // sábado
const opts = { now: NOW };

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;
let coachId: string;

beforeAll(async () => {
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Ana Pérez", phone: "11 1234-5678" })).id;
  coachId = (await createCoach(ctx.recep, { name: "Profe Juan" })).id;
});

/** Cada llamada abre un día hábil nuevo (aislamiento entre tests) y devuelve una cancha. */
let curDate = "2026-11-02";
const court = () => {
  do curDate = addDays(curDate, 1);
  while ([0, 6].includes(weekdayOf(curDate)));
  return ctx.courts[0].id;
};

async function err(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("se esperaba un error");
}

const base = (over: Record<string, unknown> = {}) => ({
  courtId: ctx.courts[0].id,
  date: curDate,
  startMin: 600,
  endMin: 660,
  type: "DIA",
  clientId,
  ...over,
});

describe("alta de turnos: reglas de horario", () => {
  it("crea un turno válido con precio sugerido, snapshot y auditoría", async () => {
    const b = await createBooking(ctx.recep, base({ courtId: court() }), opts);
    expect(b.status).toBe("CONFIRMADO");
    expect(b.price).toBe(10000); // lunes valle, no socio
    expect(b.priceWarning).toBeNull();
    expect(await db.auditLog.count({ where: { action: "BOOKING_CREATE", entityId: b.id } })).toBe(
      1,
    );
  });
  it("con luz usa la tarifa con luz y queda guardado en el turno", async () => {
    const b = await createBooking(
      ctx.recep,
      base({ courtId: court(), startMin: 720, endMin: 780, lights: true }),
      opts,
    );
    expect(b.price).toBe(14000);
    expect(b.lights).toBe(true);
  });
  it("cambiar la tarifa después no altera el precio del turno (snapshot)", async () => {
    const b = await createBooking(
      ctx.recep,
      base({ courtId: court(), startMin: 840, endMin: 900 }),
      opts,
    );
    await db.setting.update({ where: { key: "precio_sin_luz" }, data: { value: "99999" } });
    expect((await getBooking(ctx.recep, b.id)).price).toBe(10000);
    await db.setting.update({ where: { key: "precio_sin_luz" }, data: { value: "10000" } });
  });
  it("duración inválida: 30 min, 1:15", async () => {
    const c = court();
    expect(
      (await err(createBooking(ctx.recep, base({ courtId: c, endMin: 630 }), opts))).code,
    ).toBe("VALIDATION");
    expect(
      (await err(createBooking(ctx.recep, base({ courtId: c, endMin: 675 }), opts))).message,
    ).toMatch(/30 minutos|en punto/);
    expect(
      (await err(createBooking(ctx.recep, base({ courtId: c, startMin: 605, endMin: 665 }), opts)))
        .code,
    ).toBe("VALIDATION");
  });
  it("fuera de horario: antes de 08:00 y después de 23:00 / 20:00 finde", async () => {
    const c = court();
    expect(
      (await err(createBooking(ctx.recep, base({ courtId: c, startMin: 450, endMin: 540 }), opts)))
        .message,
    ).toMatch(/horario/);
    expect(
      (
        await err(
          createBooking(ctx.recep, base({ courtId: c, startMin: 1350, endMin: 1410 }), opts),
        )
      ).message,
    ).toMatch(/horario/);
    expect(
      (
        await err(
          createBooking(
            ctx.recep,
            base({ courtId: c, date: SAT, startMin: 1170, endMin: 1230 }),
            opts,
          ),
        )
      ).message,
    ).toMatch(/horario/);
    await db.booking.count();
  });
  it("bordes válidos: 08:00 y último turno 22:00–23:00", async () => {
    const c = court();
    await createBooking(ctx.recep, base({ courtId: c, startMin: 480, endMin: 540 }), opts);
    await createBooking(ctx.recep, base({ courtId: c, startMin: 1320, endMin: 1380 }), opts);
  });
  it("día cerrado", async () => {
    await db.openingHours.update({ where: { weekday: 3 }, data: { closed: true } });
    const e = await err(createBooking(ctx.recep, base({ date: "2026-10-14" }), opts));
    expect(e.message).toMatch(/cerrado/);
    await db.openingHours.update({ where: { weekday: 3 }, data: { closed: false } });
  });
  it("en el pasado cualquier rol necesita confirmación y puede crearlo", async () => {
    const c = court();
    const past = base({ courtId: c, date: "2026-09-30" });
    for (const actor of [ctx.recep, ctx.admin]) {
      const e = await err(createBooking(actor, past, opts));
      expect(e.details).toMatchObject({ needsPastConfirmation: true });
    }
    const ok = await createBooking(ctx.recep, { ...past, confirmPast: true }, opts);
    expect(ok.status).toBe("CONFIRMADO");
  });
  it("un turno pasado se puede mover y cambiar de precio (RECEPCION)", async () => {
    const c = court();
    const past = base({ courtId: c, date: "2026-09-29", confirmPast: true });
    const b = await createBooking(ctx.recep, past, opts);
    const moved = await updateBooking(ctx.recep, { id: b.id, startMin: 660, endMin: 780 }, opts);
    expect(moved.startMin).toBe(660);
    const priced = await updateBooking(ctx.recep, { id: b.id, price: 4321 }, opts);
    expect(priced.price).toBe(4321);
  });
  it("cancha inexistente / inactiva / cliente inexistente", async () => {
    expect((await err(createBooking(ctx.recep, base({ courtId: "nope" }), opts))).code).toBe(
      "NOT_FOUND",
    );
    expect((await err(createBooking(ctx.recep, base({ clientId: "nope" }), opts))).code).toBe(
      "NOT_FOUND",
    );
    const c = ctx.courts[3];
    await db.court.update({ where: { id: c.id }, data: { active: false } });
    expect((await err(createBooking(ctx.recep, base({ courtId: c.id }), opts))).message).toMatch(
      /inactiva/,
    );
    await db.court.update({ where: { id: c.id }, data: { active: true } });
  });
  it("el cliente es opcional; la clase particular requiere profesor pero no alumno", async () => {
    const sinCliente = await createBooking(
      ctx.recep,
      base({ courtId: court(), clientId: null }),
      opts,
    );
    expect(sinCliente.clientId).toBeNull();
    expect(
      (await err(createBooking(ctx.recep, base({ type: "CLASE_PARTICULAR", coachId: null }), opts)))
        .message,
    ).toMatch(/profesor/);
    // el alumno es opcional: la cancha queda a cargo del profesor (su ficha de cliente, con «Profe»)
    const noStudent = await createBooking(
      ctx.recep,
      base({ courtId: court(), type: "CLASE_PARTICULAR", coachId, clientId: null }),
      opts,
    );
    const coachClient = await db.client.findFirst({ where: { name: "Profe Juan" } });
    expect(coachClient?.isCoach).toBe(true);
    expect(noStudent.clientId).toBe(coachClient!.id);
    expect((await db.coach.findUnique({ where: { id: coachId } }))?.clientId).toBe(coachClient!.id);
    expect(noStudent.price).toBe(12000);
    // con alumno: la cancha sigue a cargo del profesor y el alumno queda como etiqueta
    const alumno = await createBooking(
      ctx.recep,
      base({ courtId: court(), type: "CLASE_PARTICULAR", coachId, startMin: 1080, endMin: 1140 }),
      opts,
    );
    expect(alumno.clientId).toBe(coachClient!.id);
    expect(alumno.label).toBe(
      (await db.client.findUnique({ where: { id: base().clientId as string } }))!.name,
    );
    const ok = await createBooking(
      ctx.recep,
      base({ courtId: court(), type: "CLASE_PARTICULAR", coachId, startMin: 900, endMin: 960 }),
      opts,
    );
    expect(ok.price).toBe(12000);
  });
  it("clase grupal requiere profesor y cupo; no tiene precio (la maneja el club)", async () => {
    expect(
      (
        await err(
          createBooking(ctx.recep, base({ type: "CLASE_GRUPAL", clientId: null, coachId }), opts),
        )
      ).message,
    ).toMatch(/cupo/);
    const g = await createBooking(
      ctx.recep,
      base({
        courtId: court(),
        type: "CLASE_GRUPAL",
        clientId: null,
        coachId,
        capacity: 6,
        startMin: 1000 - 40 + 40,
        endMin: 1060 - 40 + 40 + 0,
      }),
      opts,
    ).catch((e) => e);
    // 1000 no está en grilla -> error de grilla
    expect(g).toBeInstanceOf(AppError);
    const ok = await createBooking(
      ctx.recep,
      base({
        courtId: court(),
        type: "CLASE_GRUPAL",
        clientId: null,
        coachId,
        capacity: 6,
        startMin: 1020,
        endMin: 1080,
      }),
      opts,
    );
    expect(ok.price).toBe(0);
    expect(ok.capacity).toBe(6);
  });
  it("datos inválidos de Zod", async () => {
    expect((await err(createBooking(ctx.recep, base({ date: "2026-02-31" }), opts))).code).toBe(
      "VALIDATION",
    );
    expect((await err(createBooking(ctx.recep, base({ type: "FIJO" }), opts))).code).toBe(
      "VALIDATION",
    );
    expect((await err(createBooking(ctx.recep, { foo: 1 }, opts))).code).toBe("VALIDATION");
  });
});

describe("conflictos", () => {
  it("rechaza solapados (parcial, contenido, idéntico) y lista los conflictos", async () => {
    const c = court();
    const first = await createBooking(
      ctx.recep,
      base({ courtId: c, startMin: 600, endMin: 720 }),
      opts,
    );
    for (const [s, e] of [
      [600, 660],
      [660, 780],
      [570, 630],
      [630, 690],
      [540, 840],
    ]) {
      const er = await err(
        createBooking(ctx.recep, base({ courtId: c, startMin: s, endMin: e }), opts),
      );
      expect(er.code).toBe("CONFLICT");
      expect((er.details as { conflicts: { id: string }[] }).conflicts[0].id).toBe(first.id);
    }
  });
  it("contiguos y otra cancha/otro día no conflictúan", async () => {
    const c = court();
    await createBooking(ctx.recep, base({ courtId: c, startMin: 600, endMin: 660 }), opts);
    await createBooking(ctx.recep, base({ courtId: c, startMin: 660, endMin: 720 }), opts);
    await createBooking(ctx.recep, base({ courtId: c, startMin: 540, endMin: 600 }), opts);
    await createBooking(
      ctx.recep,
      base({ courtId: c, date: "2026-10-13", startMin: 600, endMin: 660 }),
      opts,
    );
  });
  it("cancelar libera y permite reservar de nuevo", async () => {
    const c = court();
    const b = await createBooking(
      ctx.recep,
      base({ courtId: c, startMin: 1080, endMin: 1140 }),
      opts,
    );
    await cancelBooking(ctx.recep, { id: b.id, reason: "No vino" });
    const again = await createBooking(
      ctx.recep,
      base({ courtId: c, startMin: 1080, endMin: 1140 }),
      opts,
    );
    expect(again.id).not.toBe(b.id);
  });
  it("CONCURRENCIA: 10 altas solapadas simultáneas -> solo una se crea", async () => {
    const c = court();
    const attempts = Array.from({ length: 10 }, (_, i) =>
      createBooking(
        ctx.recep,
        base({ courtId: c, date: "2026-10-20", startMin: 600 + (i % 2) * 30, endMin: 720 }),
        opts,
      ).then(
        () => "ok",
        (e: AppError) => e.code,
      ),
    );
    const results = await Promise.all(attempts);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "CONFLICT")).toHaveLength(9);
    expect(
      await db.booking.count({ where: { courtId: c, date: "2026-10-20", status: "CONFIRMADO" } }),
    ).toBe(1);
  });
  it("CONCURRENCIA: altas no solapadas simultáneas se crean todas", async () => {
    const c = court();
    const res = await Promise.all(
      [480, 540, 600, 660, 720, 780].map((s) =>
        createBooking(
          ctx.recep,
          base({ courtId: c, date: "2026-10-21", startMin: s, endMin: s + 60 }),
          opts,
        ),
      ),
    );
    expect(res).toHaveLength(6);
  });
  it("la restricción de la DB frena un INSERT crudo que saltea el servicio", async () => {
    const c = court();
    await createBooking(
      ctx.recep,
      base({ courtId: c, date: "2026-10-22", startMin: 600, endMin: 660 }),
      opts,
    );
    const raw = rawInSchema(
      `INSERT INTO "Booking" ("id","courtId","date","startMin","endMin","type","status","price","createdById","createdAt","updatedAt") VALUES ('raw1','${c}','2026-10-22',630,720,'DIA','CONFIRMADO',0,'${ctx.admin.id}',NOW(),NOW())`,
    );
    await expect(raw).rejects.toThrow(/23P01|Booking_no_overlap/);
  });
  it("writeTx traduce la restricción a CONFLICT (nunca 'error inesperado')", async () => {
    const c = court();
    await createBooking(
      ctx.recep,
      base({ courtId: c, date: "2026-10-23", startMin: 600, endMin: 660 }),
      opts,
    );
    const e = await err(
      writeTx(async (tx) => {
        await tx.booking.create({
          data: {
            courtId: c,
            date: "2026-10-23",
            startMin: 600,
            endMin: 720,
            type: "DIA",
            price: 0,
            createdById: ctx.admin.id,
          },
        });
      }),
    );
    expect(e.code).toBe("CONFLICT");
  });
  it("la restricción permite estados no confirmados y contiguos", async () => {
    const c = court();
    await createBooking(
      ctx.recep,
      base({ courtId: c, date: "2026-10-24", startMin: 600, endMin: 660 }),
      opts,
    );
    await db.booking.create({
      data: {
        courtId: c,
        date: "2026-10-24",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        status: "CANCELADO",
        price: 0,
        createdById: ctx.admin.id,
      },
    });
  });
});

describe("precio: cualquier rol lo modifica (queda auditado)", () => {
  it("RECEPCION y ADMIN fijan el precio al crear; la auditoría guarda el sugerido", async () => {
    const c = court();
    const byRecep = await createBooking(ctx.recep, base({ courtId: c, price: 1 }), opts);
    expect(byRecep.price).toBe(1);
    const c2 = court();
    const ok = await createBooking(ctx.admin, base({ courtId: c2, price: 7777 }), opts);
    expect(ok.price).toBe(7777);
    for (const b of [byRecep, ok]) {
      const log = await db.auditLog.findFirstOrThrow({
        where: { entityId: b.id, action: "BOOKING_CREATE" },
      });
      expect(JSON.parse(log.data!).suggestedPrice).toBe(10000);
    }
  });
  it("enviando el mismo precio sugerido no se marca como cambiado", async () => {
    const b = await createBooking(
      ctx.recep,
      base({ courtId: court(), price: 10000, startMin: 540, endMin: 600 }),
      opts,
    );
    expect(b.price).toBe(10000);
  });
  it("updateBooking price: cualquier rol, con AuditLog", async () => {
    const b = await createBooking(
      ctx.recep,
      base({ courtId: court(), date: "2026-10-25", startMin: 480, endMin: 540 }),
      opts,
    );
    await updateBooking(ctx.recep, { id: b.id, price: 5000 }, opts);
    expect((await getBooking(ctx.admin, b.id)).price).toBe(5000);
    expect(
      await db.auditLog.count({ where: { entityId: b.id, action: "BOOKING_PRICE_EDIT" } }),
    ).toBe(1);
  });
  it("sin tarifa -> precio 0 con advertencia", async () => {
    const c = court();
    await db.setting.update({ where: { key: "precio_sin_luz" }, data: { value: "0" } });
    const b = await createBooking(
      ctx.recep,
      base({ courtId: c, date: SAT, startMin: 600, endMin: 660 }),
      { now: new Date("2026-10-01T15:00:00Z") },
    );
    expect(b.price).toBe(0);
    expect(b.priceWarning).toBe("SIN_TARIFA");
    const s = await suggestBookingPrice(ctx.recep, {
      type: "DIA",
      startMin: 600,
      endMin: 660,
    });
    expect(s.warning).toBe("SIN_TARIFA");
    await db.setting.update({ where: { key: "precio_sin_luz" }, data: { value: "10000" } });
  });
});

describe("edición, cancelación y lectura", () => {
  it("reprogramar valida horario y conflictos, y excluye al propio turno", async () => {
    const c = court();
    const a = await createBooking(
      ctx.recep,
      base({ courtId: c, date: "2026-10-26", startMin: 600, endMin: 660 }),
      opts,
    );
    const b = await createBooking(
      ctx.recep,
      base({ courtId: c, date: "2026-10-26", startMin: 720, endMin: 780 }),
      opts,
    );
    // extender a sin pisar b
    await updateBooking(ctx.recep, { id: a.id, endMin: 720 }, opts);
    // pisar b
    expect((await err(updateBooking(ctx.recep, { id: a.id, endMin: 750 }, opts))).code).toBe(
      "CONFLICT",
    );
    // fuera de horario
    expect(
      (await err(updateBooking(ctx.recep, { id: b.id, startMin: 1350, endMin: 1410 }, opts)))
        .message,
    ).toMatch(/horario/);
    // duración inválida
    expect((await err(updateBooking(ctx.recep, { id: b.id, endMin: 740 }, opts))).code).toBe(
      "VALIDATION",
    );
    // sólo notas no revalida
    await updateBooking(ctx.recep, { id: b.id, notes: "trae pelotas" }, opts);
    expect((await getBooking(ctx.recep, b.id)).notes).toBe("trae pelotas");
    // inexistente / cancelado
    expect((await err(updateBooking(ctx.recep, { id: "nope", notes: "x" }, opts))).code).toBe(
      "NOT_FOUND",
    );
    await cancelBooking(ctx.recep, { id: b.id });
    expect((await err(updateBooking(ctx.recep, { id: b.id, notes: "x" }, opts))).code).toBe(
      "VALIDATION",
    );
  });
  it("cancelar con pagos: por defecto quedan; sólo ADMIN puede anularlos", async () => {
    const c = court();
    const b = await createBooking(
      ctx.recep,
      base({ courtId: c, date: "2026-10-27", startMin: 600, endMin: 660 }),
      opts,
    );
    await db.payment.create({
      data: { amount: 4000, method: "EFECTIVO", bookingId: b.id, createdById: ctx.recep.id },
    });
    expect((await err(cancelBooking(ctx.recep, { id: b.id, voidPayments: true }))).code).toBe(
      "FORBIDDEN",
    );
    const r = await cancelBooking(ctx.recep, { id: b.id, reason: "Lluvia" });
    expect(r).toMatchObject({ paid: 4000, voided: 0, creditLeft: 4000 });
    expect((await db.payment.findMany({ where: { bookingId: b.id } }))[0].voided).toBe(false);
    expect((await err(cancelBooking(ctx.recep, { id: b.id }))).code).toBe("VALIDATION");

    const b2 = await createBooking(
      ctx.recep,
      base({ courtId: c, date: "2026-10-27", startMin: 600, endMin: 660 }),
      opts,
    );
    const p = await db.payment.create({
      data: { amount: 3000, method: "TRANSFERENCIA", bookingId: b2.id, createdById: ctx.recep.id },
    });
    const r2 = await cancelBooking(ctx.admin, { id: b2.id, voidPayments: true });
    expect(r2).toMatchObject({ paid: 3000, voided: 3000, creditLeft: 0 });
    const after = await db.payment.findUniqueOrThrow({ where: { id: p.id } });
    expect(after.voided).toBe(true);
    expect(after.voidedById).toBe(ctx.admin.id);
    expect(await db.auditLog.count({ where: { entityId: p.id, action: "PAYMENT_VOID" } })).toBe(1);
    expect(await db.payment.count({ where: { bookingId: b2.id } })).toBe(1); // no se borra
  });
  it("listDay devuelve sólo confirmados con estado de pago", async () => {
    const c = court();
    const d = "2026-10-28";
    const a = await createBooking(
      ctx.recep,
      base({ courtId: c, date: d, startMin: 600, endMin: 660 }),
      opts,
    );
    const x = await createBooking(
      ctx.recep,
      base({ courtId: c, date: d, startMin: 720, endMin: 780 }),
      opts,
    );
    await db.payment.create({
      data: { amount: 2000, method: "EFECTIVO", bookingId: a.id, createdById: ctx.recep.id },
    });
    await cancelBooking(ctx.recep, { id: x.id });
    const day = await listDay(ctx.recep, d);
    expect(day).toHaveLength(1);
    expect(day[0]).toMatchObject({
      id: a.id,
      paymentStatus: "SENA",
      paid: 2000,
      due: 10000,
      clientName: "Ana Pérez",
    });
    expect((await err(listDay(ctx.recep, "xx"))).code).toBe("VALIDATION");
    expect((await err(getBooking(ctx.recep, "nope"))).code).toBe("NOT_FOUND");
  });
});

describe("clientes y profesores", () => {
  it("alta rápida, búsqueda por nombre/teléfono, edición", async () => {
    const c = await createClient(ctx.recep, { name: "  Zoe Gómez ", phone: "" });
    expect(c.name).toBe("Zoe Gómez");
    expect(c.phone).toBeNull();
    expect((await searchClients(ctx.recep, "zoe")).map((x) => x.id)).toContain(c.id);
    expect((await searchClients(ctx.recep, "1234-5678")).map((x) => x.name)).toContain("Ana Pérez");
    expect((await searchClients(ctx.recep, "")).length).toBeGreaterThan(0);
    await updateClient(ctx.recep, { id: c.id, isMember: true, notes: "VIP" });
    expect((await listClients(ctx.recep, "Zoe"))[0]).toMatchObject({
      isMember: true,
      notes: "VIP",
    });
    expect((await err(createClient(ctx.recep, { name: " " }))).code).toBe("VALIDATION");
    expect((await err(updateClient(ctx.recep, { id: "nope", name: "x" }))).code).toBe("NOT_FOUND");
  });
  it("profesores: alta, baja lógica, listado", async () => {
    const c = await createCoach(ctx.recep, { name: "Profe Temporal", phone: "11 5555-5555" });
    await updateCoach(ctx.recep, { id: c.id, active: false });
    expect((await listCoaches(ctx.recep)).map((x) => x.id)).not.toContain(c.id);
    expect((await listCoaches(ctx.recep, { includeInactive: true })).map((x) => x.id)).toContain(
      c.id,
    );
    expect((await err(updateCoach(ctx.recep, { id: "nope", name: "x" }))).code).toBe("NOT_FOUND");
    expect((await err(createCoach(ctx.recep, { name: "" }))).code).toBe("VALIDATION");
  });
  it("exige sesión", async () => {
    expect((await err(createClient(null as never, { name: "x" }))).code).toBe("UNAUTHENTICATED");
    expect((await err(createBooking(null as never, {}))).code).toBe("UNAUTHENTICATED");
  });
});

describe("editar turno: reglas de cliente/profesor", () => {
  it("deja quitar el cliente a un turno del día pero no el profesor a una clase", async () => {
    court();
    const dia = await createBooking(ctx.recep, base(), opts);
    expect(
      (await updateBooking(ctx.recep, { id: dia.id, clientId: null }, opts)).clientId,
    ).toBeNull();
    const clase = await createBooking(
      ctx.recep,
      base({ startMin: 720, endMin: 780, type: "CLASE_PARTICULAR", coachId, clientId: null }),
      opts,
    );
    expect(
      (await err(updateBooking(ctx.recep, { id: clase.id, coachId: null }, opts))).message,
    ).toMatch(/profesor/);
  });
  it("un cliente o profesor inexistente da NOT_FOUND, no 'cancha ocupada'", async () => {
    court();
    const b = await createBooking(ctx.recep, base(), opts);
    expect((await err(updateBooking(ctx.recep, { id: b.id, clientId: "nope" }, opts))).code).toBe(
      "NOT_FOUND",
    );
    expect((await err(updateBooking(ctx.recep, { id: b.id, coachId: "nope" }, opts))).code).toBe(
      "NOT_FOUND",
    );
  });
});

describe("revisión fase 3", () => {
  it("un P2003 real (FK) no se disfraza de conflicto de cancha", async () => {
    let caught: unknown;
    try {
      await writeTx(async (tx) => {
        await tx.booking.create({
          data: {
            courtId: "no-existe",
            date: "2026-12-01",
            startMin: 600,
            endMin: 660,
            type: "DIA",
            price: 0,
            createdById: ctx.admin.id,
          },
        });
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).not.toBeInstanceOf(AppError);
    expect((caught as { code?: string }).code).toBe("P2003");
  });
  it("updateBooking: no se puede cambiar la fecha de una ocurrencia de serie", async () => {
    const c = court();
    const series = await db.recurringSeries.create({
      data: {
        type: "FIJO",
        courtId: c,
        weekday: 1,
        startMin: 600,
        endMin: 660,
        validFrom: "2026-12-07",
        price: 0,
        materializedUntil: "2026-12-07",
      },
    });
    const occ = await db.booking.create({
      data: {
        courtId: c,
        date: "2026-12-07",
        startMin: 600,
        endMin: 660,
        type: "FIJO",
        price: 0,
        seriesId: series.id,
        createdById: ctx.admin.id,
      },
    });
    const e = await err(updateBooking(ctx.recep, { id: occ.id, date: "2026-12-08" }, opts));
    expect(e.message).toMatch(/liberá esta fecha/);
    // misma fecha, otra hora: ok
    await updateBooking(ctx.recep, { id: occ.id, startMin: 660, endMin: 720 }, opts);
  });
  it("updateBooking devuelve el precio sugerido para el nuevo horario", async () => {
    const c = court();
    const b = await createBooking(
      ctx.recep,
      base({ courtId: c, startMin: 600, endMin: 660 }),
      opts,
    );
    const r = await updateBooking(
      ctx.recep,
      { id: b.id, startMin: 1200, endMin: 1260, lights: true },
      opts,
    );
    expect(r.price).toBe(10000); // snapshot intacto
    expect(r.suggestedPrice).toBe(14000); // con luz
    expect(r.priceWarning).toBeNull();
    const n = await updateBooking(ctx.recep, { id: b.id, notes: "x" }, opts);
    expect(n.suggestedPrice).toBeNull();
  });
});
