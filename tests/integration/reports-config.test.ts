import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createBooking, listRange } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { occupancyCsv, occupancyReport, revenueCsv, revenueReport } from "@/server/reports";
import { registerPayment } from "@/server/payments";
import { createSeries } from "@/server/recurring";
import { createSale } from "@/server/buffet";
import {
  getSettings,
  listCourts,
  saveCourt,
  saveOpeningHours,
  saveSettings,
  getOpeningHours,
} from "@/server/settings";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-01T15:00:00Z");
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;

beforeAll(async () => {
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Rep Cliente" })).id;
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

describe("reporte de ocupación", () => {
  it("calcula % por cancha, franja, tipo y día sobre bloques de 30'", async () => {
    // Lunes 2027-03-01 (08–23 = 30 bloques por cancha) y martes 02 (idem). 4 canchas.
    await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2027-03-01",
        startMin: 600,
        endMin: 720,
        type: "DIA",
        clientId,
      },
      opts,
    ); // 4 bloques
    await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[1].id,
        date: "2027-03-01",
        startMin: 1080,
        endMin: 1140,
        type: "DIA",
        clientId,
      },
      opts,
    ); // 2 bloques
    const coach = await db.coach.create({ data: { name: "RC" } });
    await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2027-03-02",
        startMin: 600,
        endMin: 660,
        type: "CLASE_PARTICULAR",
        coachId: coach.id,
        clientId,
      },
      opts,
    ); // 2 bloques
    const cancelled = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[2].id,
        date: "2027-03-02",
        startMin: 600,
        endMin: 900,
        type: "DIA",
        clientId,
      },
      opts,
    );
    await db.booking.update({ where: { id: cancelled.id }, data: { status: "CANCELADO" } });

    const r = await occupancyReport(ctx.admin, { from: "2027-03-01", to: "2027-03-02" });
    expect(r.availableBlocks).toBe(2 * 4 * 30);
    expect(r.occupiedBlocks).toBe(8);
    expect(r.pct).toBe(3.3);
    const c0 = r.byCourt.find((c) => c.key === ctx.courts[0].id)!;
    expect(c0).toMatchObject({ occupiedBlocks: 6, availableBlocks: 60, pct: 10 });
    expect(r.byCourt.find((c) => c.key === ctx.courts[2].id)!.occupiedBlocks).toBe(0); // cancelado no cuenta
    const h10 = r.byHour.find((h) => h.key === "10")!;
    expect(h10).toMatchObject({ occupiedBlocks: 4, availableBlocks: 2 * 4 * 2 }); // 10–11: 2 bloques × 4 canchas × 2 días
    expect(r.byType.map((t) => [t.type, t.occupiedBlocks])).toEqual([
      ["DIA", 6],
      ["CLASE_PARTICULAR", 2],
    ]);
    expect(r.byWeekday.find((d) => d.label === "Lunes")).toMatchObject({
      occupiedBlocks: 6,
      availableBlocks: 120,
    });
    expect(r.byWeekday.find((d) => d.label === "Domingo")).toMatchObject({
      occupiedBlocks: 0,
      availableBlocks: 0,
      pct: 0,
    });
    expect(occupancyCsv(r)).toContain("Por cancha");
    expect(occupancyCsv(r)).toContain("Cancha 1,6,60,10");
  });
  it("una cancha desactivada con turnos en el rango no supera el 100 %", async () => {
    await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[2].id,
        date: "2027-03-03",
        startMin: 600,
        endMin: 720,
        type: "DIA",
        clientId,
      },
      opts,
    );
    await db.court.update({ where: { id: ctx.courts[2].id }, data: { active: false } });
    try {
      const r = await occupancyReport(ctx.admin, { from: "2027-03-03", to: "2027-03-03" });
      const c2 = r.byCourt.find((c) => c.key === ctx.courts[2].id)!;
      expect(c2).toMatchObject({ occupiedBlocks: 4, availableBlocks: 30 });
      expect(r.availableBlocks).toBe(4 * 30);
      expect(r.pct).toBeLessThanOrEqual(100);
    } finally {
      await db.court.update({ where: { id: ctx.courts[2].id }, data: { active: true } });
    }
  });
  it("cuenta fines de semana con su horario y días cerrados no cuentan", async () => {
    const r = await occupancyReport(ctx.admin, { from: "2027-03-06", to: "2027-03-07" }); // sáb y dom (08–20 = 24 bloques)
    expect(r.availableBlocks).toBe(2 * 4 * 24);
    await db.openingHours.update({ where: { weekday: 0 }, data: { closed: true } });
    expect(
      (await occupancyReport(ctx.admin, { from: "2027-03-06", to: "2027-03-07" })).availableBlocks,
    ).toBe(4 * 24);
    await db.openingHours.update({ where: { weekday: 0 }, data: { closed: false } });
  });
  it("incluye fijos aún no materializados en el rango consultado", async () => {
    const s = await createSeries(
      ctx.recep,
      {
        type: "FIJO",
        courtId: ctx.courts[3].id,
        weekday: 3,
        startMin: 600,
        endMin: 660,
        validFrom: "2026-10-07",
        clientId,
      },
      opts,
    );
    expect(s.applied).toBe(true);
    // El reporte usa el reloj del sistema: se fija para que el rango siga siendo futuro.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const r = await occupancyReport(ctx.admin, {
      from: "2028-01-03",
      to: "2028-01-09",
    }).finally(() => vi.useRealTimers());
    expect(r.occupiedBlocks).toBe(2); // el miércoles 5/1/2028
  });
  it("sólo ADMIN y rango válido", async () => {
    expect(
      (await err(occupancyReport(ctx.recep, { from: "2027-03-01", to: "2027-03-02" }))).code,
    ).toBe("FORBIDDEN");
    expect(
      (await err(revenueReport(ctx.recep, { from: "2027-03-01", to: "2027-03-02" }))).code,
    ).toBe("FORBIDDEN");
    expect(
      (await err(occupancyReport(ctx.admin, { from: "2027-03-05", to: "2027-03-02" }))).code,
    ).toBe("VALIDATION");
    expect(
      (await err(occupancyReport(ctx.admin, { from: "2020-01-01", to: "2027-03-02" }))).message,
    ).toMatch(/largo/);
    expect((await err(revenueReport(ctx.admin, { from: "x", to: "2027-03-02" }))).code).toBe(
      "VALIDATION",
    );
  });
});

describe("reporte de recaudación", () => {
  it("agrupa por día y por mes en hora del club, sin anulados", async () => {
    const b = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[1].id,
        date: "2027-08-02",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId,
      },
      opts,
    );
    const at = (iso: string) => new Date(iso);
    const pay = async (amount: number, when: Date) => {
      const r = await registerPayment(ctx.recep, { amount, method: "EFECTIVO", bookingId: b.id });
      await db.payment.update({ where: { id: r.id }, data: { paidAt: when } });
      return r.id;
    };
    await pay(3000, at("2027-07-31T23:30:00-03:00")); // 31/7 local (02:30Z del 1/8)
    await pay(2000, at("2027-08-01T00:10:00-03:00")); // 1/8 local
    await pay(1000, at("2027-08-01T10:00:00-03:00"));
    await createSale(ctx.recep, { item: "x", quantity: 2, unitPrice: 500, method: "EFECTIVO" });
    await db.buffetSale.updateMany({
      where: { item: "x" },
      data: { createdAt: at("2027-08-01T20:00:00-03:00"), paidAt: at("2027-08-01T20:00:00-03:00") },
    });
    const voidedSale = await db.buffetSale.create({
      data: {
        item: "v",
        quantity: 1,
        unitPrice: 9999,
        total: 9999,
        method: "EFECTIVO",
        createdById: ctx.recep.id,
        createdAt: at("2027-08-01T12:00:00-03:00"),
        paidAt: at("2027-08-01T12:00:00-03:00"),
        paidMethod: "EFECTIVO",
        voided: true,
      },
    });
    expect(voidedSale.voided).toBe(true);

    const day = await revenueReport(ctx.admin, { from: "2027-07-31", to: "2027-08-01" });
    expect(day.rows).toEqual([
      { period: "2027-07-31", courts: 3000, buffet: 0, total: 3000, expenses: 0, net: 3000 },
      { period: "2027-08-01", courts: 3000, buffet: 1000, total: 4000, expenses: 0, net: 4000 },
    ]);
    expect(day).toMatchObject({ courts: 6000, buffet: 1000, total: 7000 });
    const month = await revenueReport(ctx.admin, {
      from: "2027-07-31",
      to: "2027-08-01",
      groupBy: "month",
    });
    expect(month.rows.map((r) => [r.period, r.total])).toEqual([
      ["2027-07", 3000],
      ["2027-08", 4000],
    ]);
    const csv = revenueCsv(day);
    expect(csv).toContain("2027-08-01,3000,1000,4000,0,4000");
    expect(csv).toContain("TOTAL,6000,1000,7000,0,7000");
  });
});

describe("configuración (ADMIN)", () => {
  it("RECEPCION recibe 403 en todas las acciones de config", async () => {
    expect((await err(listCourts(ctx.recep))).code).toBe("FORBIDDEN");
    expect((await err(saveCourt(ctx.recep, { name: "X" }))).code).toBe("FORBIDDEN");
    expect((await err(saveOpeningHours(ctx.recep, []))).code).toBe("FORBIDDEN");
    expect((await err(saveSettings(ctx.recep, { club_name: "X" }))).code).toBe("FORBIDDEN");
  });
  it("canchas: alta, renombrar, desactivar informa turnos futuros", async () => {
    const created = await saveCourt(ctx.admin, { name: "Cancha 5 (nueva)" });
    expect(created.court.number).toBeGreaterThan(4);
    await createBooking(
      ctx.recep,
      {
        courtId: created.court.id,
        date: "2027-09-06",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId,
      },
      opts,
    );
    const off = await saveCourt(
      ctx.admin,
      { id: created.court.id, name: "Cancha 5", active: false },
      opts,
    );
    expect(off.futureBookings).toBe(1);
    expect(off.court).toMatchObject({ name: "Cancha 5", active: false });
    expect(
      (
        await err(
          createBooking(
            ctx.recep,
            {
              courtId: created.court.id,
              date: "2027-09-07",
              startMin: 600,
              endMin: 660,
              type: "DIA",
              clientId,
            },
            opts,
          ),
        )
      ).message,
    ).toMatch(/inactiva/);
    expect((await err(saveCourt(ctx.admin, { id: "nope", name: "x" }))).code).toBe("NOT_FOUND");
    expect((await err(saveCourt(ctx.admin, { name: " " }))).code).toBe("VALIDATION");
    expect((await listCourts(ctx.admin)).length).toBeGreaterThanOrEqual(5);
  });
  it("horarios: validaciones y efecto sobre las altas", async () => {
    const cur = await getOpeningHours();
    const mk = (over: Partial<(typeof cur)[number]> = {}, wd = 1) =>
      cur.map((h) => (h.weekday === wd ? { ...h, ...over } : h));
    expect((await err(saveOpeningHours(ctx.admin, cur.slice(0, 6)))).code).toBe("VALIDATION");
    expect((await err(saveOpeningHours(ctx.admin, mk({ openMin: 485 })))).message).toMatch(
      /30 minutos/,
    );
    expect(
      (await err(saveOpeningHours(ctx.admin, mk({ openMin: 600, closeMin: 630 })))).message,
    ).toMatch(/1 hora/);
    expect(
      (
        await err(
          saveOpeningHours(
            ctx.admin,
            cur.map((h) => ({ ...h, weekday: 1 })),
          ),
        )
      ).message,
    ).toMatch(/repetidos/);
    await saveOpeningHours(ctx.admin, mk({ closeMin: 22 * 60 }));
    expect(
      (
        await err(
          createBooking(
            ctx.recep,
            {
              courtId: ctx.courts[0].id,
              date: "2027-10-04",
              startMin: 21 * 60 + 30,
              endMin: 22 * 60 + 30,
              type: "DIA",
              clientId,
            },
            opts,
          ),
        )
      ).message,
    ).toMatch(/horario/);
    await saveOpeningHours(ctx.admin, mk({ closed: true }, 2));
    expect(
      (
        await err(
          createBooking(
            ctx.recep,
            {
              courtId: ctx.courts[0].id,
              date: "2027-10-05",
              startMin: 600,
              endMin: 660,
              type: "DIA",
              clientId,
            },
            opts,
          ),
        )
      ).message,
    ).toMatch(/cerrado/);
    await saveOpeningHours(ctx.admin, cur); // restaurar
    expect(await db.auditLog.count({ where: { action: "HOURS_UPDATE" } })).toBe(3);
  });
  it("datos del club y plantillas", async () => {
    await saveSettings(ctx.admin, { club_name: "Club Test", wa_confirmacion: "Hola {cliente}" });
    const s = await getSettings();
    expect(s.club_name).toBe("Club Test");
    expect(s.wa_confirmacion).toBe("Hola {cliente}");
    expect(s.wa_recordatorio).toContain("{fecha}"); // default intacto
    expect((await err(saveSettings(ctx.admin, { otra: "x" }))).code).toBe("VALIDATION");
    expect((await err(saveSettings(ctx.admin, { club_name: " " }))).code).toBe("VALIDATION");
  });
});

describe("vista semanal", () => {
  it("listRange devuelve los turnos confirmados del rango", async () => {
    await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2027-11-02",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId,
      },
      opts,
    );
    const items = await listRange(ctx.recep, "2027-11-01", "2027-11-07");
    expect(items.some((i) => i.date === "2027-11-02" && i.label === "Rep Cliente")).toBe(true);
    expect((await err(listRange(ctx.recep, "2027-11-07", "2027-11-01"))).code).toBe("VALIDATION");
  });
});
