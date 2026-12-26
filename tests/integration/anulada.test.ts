import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { cancelBooking, createBooking, updateBooking } from "@/server/bookings";
import { registerPayment } from "@/server/payments";
import { createSeries, editSeriesFrom, endSeries, releaseDate } from "@/server/recurring";
import { occupancyReport } from "@/server/reports";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-01T15:00:00Z");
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

const base = (over: Record<string, unknown> = {}) => ({
  courtId: ctx.courts[3].id,
  date: "2026-11-03",
  startMin: 600,
  endMin: 720,
  type: "ANULADA",
  notes: "Lluvia",
  ...over,
});

describe("reserva «Anulada»", () => {
  it("la crea el ADMIN: precio 0, sin cliente, el motivo es el nombre, y bloquea la cancha", async () => {
    const b = await createBooking(ctx.admin, base(), opts);
    expect(b).toMatchObject({ type: "ANULADA", price: 0, clientId: null, label: "Lluvia" });
    const e = await err(
      createBooking(
        ctx.recep,
        base({ type: "DIA", notes: null, startMin: 660, endMin: 720 }),
        opts,
      ),
    );
    expect(e.code).toBe("CONFLICT");
  });

  it("RECEPCION no puede crearla ni modificarla ni cancelarla", async () => {
    expect((await err(createBooking(ctx.recep, base({ date: "2026-11-04" }), opts))).code).toBe(
      "FORBIDDEN",
    );
    const b = await createBooking(ctx.admin, base({ date: "2026-11-05" }), opts);
    expect((await err(updateBooking(ctx.recep, { id: b.id, notes: "x" }, opts))).code).toBe(
      "FORBIDDEN",
    );
    expect((await err(cancelBooking(ctx.recep, { id: b.id }))).code).toBe("FORBIDDEN");
    await cancelBooking(ctx.admin, { id: b.id }); // el ADMIN sí: libera la cancha
    await createBooking(ctx.admin, base({ date: "2026-11-05", notes: "Otra" }), opts);
  });

  it("exige el motivo", async () => {
    const e = await err(createBooking(ctx.admin, base({ date: "2026-11-06", notes: "" }), opts));
    expect(e.code).toBe("VALIDATION");
    expect(e.message).toMatch(/motivo/i);
  });

  it("no se cobra", async () => {
    const b = await createBooking(ctx.admin, base({ date: "2026-11-09" }), opts);
    const e = await err(
      registerPayment(ctx.admin, { bookingId: b.id, amount: 100, method: "EFECTIVO" }),
    );
    expect(e.message).toMatch(/no se cobra/i);
  });

  it("admite repetición semanal (sólo ADMIN) y cada fecha lleva el motivo", async () => {
    const input = {
      type: "ANULADA",
      courtId: ctx.courts[2].id,
      weekday: 2,
      startMin: 540,
      endMin: 600,
      validFrom: "2026-11-10",
      validUntil: "2026-11-24",
      notes: "Mantenimiento",
    };
    expect((await err(createSeries(ctx.recep, input, opts))).code).toBe("FORBIDDEN");
    const r = await createSeries(ctx.admin, input, opts);
    expect(r).toMatchObject({ applied: true, created: 3 });
    const rows = await db.booking.findMany({ where: { seriesId: r.seriesId! } });
    expect(rows.map((x) => x.label)).toEqual(Array(3).fill("Mantenimiento"));
    expect(rows.every((x) => x.type === "ANULADA" && x.price === 0 && x.clientId === null)).toBe(
      true,
    );
    // RECEPCION tampoco puede liberar una fecha, editar ni dar de baja la serie
    expect((await err(releaseDate(ctx.recep, rows[0].id))).code).toBe("FORBIDDEN");
    expect(
      (
        await err(
          editSeriesFrom(
            ctx.recep,
            { seriesId: r.seriesId, fromDate: "2026-11-17", startMin: 600, endMin: 660 },
            opts,
          ),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect(
      (
        await err(
          endSeries(ctx.recep, { seriesId: r.seriesId!, effectiveFrom: "2026-11-17" }, opts),
        )
      ).code,
    ).toBe("FORBIDDEN");
    await endSeries(ctx.admin, { seriesId: r.seriesId!, effectiveFrom: "2026-11-17" }, opts);
  });

  it("no cuenta en la ocupación", async () => {
    const range = { from: "2026-12-07", to: "2026-12-07" };
    const antes = await occupancyReport(ctx.admin, range);
    await createBooking(ctx.admin, base({ date: "2026-12-07", startMin: 600, endMin: 780 }), opts);
    const despues = await occupancyReport(ctx.admin, range);
    expect(despues.occupiedBlocks).toBe(antes.occupiedBlocks);
    expect(despues.byType.some((t) => t.type === "ANULADA")).toBe(false);
    await createBooking(
      ctx.recep,
      { courtId: ctx.courts[0].id, date: "2026-12-07", startMin: 600, endMin: 660, type: "DIA" },
      opts,
    );
    expect((await occupancyReport(ctx.admin, range)).occupiedBlocks).toBeGreaterThan(
      antes.occupiedBlocks,
    );
  });
});
