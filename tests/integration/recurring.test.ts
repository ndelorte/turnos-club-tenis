import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { cancelBooking, createBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import {
  createSeries,
  editSeriesFrom,
  endSeries,
  extendHorizon,
  getSeries,
  listSeries,
  needsExtension,
  releaseDate,
  revertRelease,
} from "@/server/recurring";
import { AppError } from "@/server/errors";
import { addDays, weekdayOf } from "@/domain/time";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-01T15:00:00Z"); // jueves 2026-10-01
const TODAY = "2026-10-01";
const opts = { now: NOW };
const HORIZON = "2027-04-01"; // hoy + 26 semanas

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;
let coachId: string;

beforeEach(newCourt);

beforeAll(async () => {
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Fijo Cliente" })).id;
  coachId = (await db.coach.create({ data: { name: "Profe" } })).id;
});

// Cada llamada crea una cancha propia: los tests no interfieren entre sí.
let courtSeq = 100;
let freshCourtId = "";
async function newCourt() {
  freshCourtId = (
    await db.court.create({ data: { number: courtSeq++, name: `Cancha test ${courtSeq}` } })
  ).id;
}
function fresh(weekday = 1) {
  return { courtId: freshCourtId, weekday, startMin: 480 };
}

const seriesInput = (over: Record<string, unknown> = {}) => {
  const f = fresh();
  return {
    type: "FIJO",
    courtId: f.courtId,
    weekday: f.weekday,
    startMin: f.startMin,
    endMin: f.startMin + 60,
    validFrom: "2026-10-05",
    clientId,
    ...over,
  };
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

const occ = (seriesId: string) =>
  db.booking.findMany({ where: { seriesId }, orderBy: { date: "asc" } });

describe("crear series", () => {
  it("materializa hasta hoy + 26 semanas, con precio snapshot y auditoría", async () => {
    const r = await createSeries(ctx.recep, seriesInput(), opts);
    expect(r.applied).toBe(true);
    expect(r.created).toBe(26);
    const rows = await occ(r.seriesId!);
    expect(rows).toHaveLength(26);
    expect(rows[0].date).toBe("2026-10-05");
    expect(rows.at(-1)!.date <= HORIZON).toBe(true);
    expect(
      rows.every((b) => weekdayOf(b.date) === 1 && b.type === "FIJO" && b.status === "CONFIRMADO"),
    ).toBe(true);
    expect(rows.every((b) => b.price === rows[0].price)).toBe(true);
    const s = await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } });
    expect(s.materializedUntil).toBe(HORIZON);
    expect(s.price).toBe(rows[0].price);
    expect(await db.auditLog.count({ where: { action: "SERIES_CREATE", entityId: s.id } })).toBe(1);
  });
  it("con fecha de fin sólo genera la vigencia", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-11-02" }), opts);
    expect((await occ(r.seriesId!)).map((b) => b.date)).toEqual([
      "2026-10-05",
      "2026-10-12",
      "2026-10-19",
      "2026-10-26",
      "2026-11-02",
    ]);
    const s = await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } });
    expect(s.materializedUntil).toBe("2026-11-02");
  });
  it("reporta conflictos sin escribir; con skipConflicts crea el resto", async () => {
    const input = seriesInput({ validUntil: "2026-10-26" });
    const f = input as { courtId: string; startMin: number };
    await createBooking(
      ctx.recep,
      {
        courtId: f.courtId,
        date: "2026-10-12",
        startMin: f.startMin,
        endMin: f.startMin + 60,
        type: "DIA",
        clientId,
      },
      opts,
    );
    const before = await db.recurringSeries.count();
    const r = await createSeries(ctx.recep, input, opts);
    expect(r.applied).toBe(false);
    expect(r.created).toBe(0);
    expect(r.conflicts.map((c) => c.date)).toEqual(["2026-10-12"]);
    expect(r.conflicts[0].conflicts[0].label).toBe("Fijo Cliente");
    expect(await db.recurringSeries.count()).toBe(before);

    const preview = await createSeries(
      ctx.recep,
      { ...input, previewOnly: true, skipConflicts: true },
      opts,
    );
    expect(preview.applied).toBe(false);
    expect(await db.recurringSeries.count()).toBe(before);

    const ok = await createSeries(ctx.recep, { ...input, skipConflicts: true }, opts);
    expect(ok.applied).toBe(true);
    expect(ok.created).toBe(3);
    expect((await occ(ok.seriesId!)).map((b) => b.date)).toEqual([
      "2026-10-05",
      "2026-10-19",
      "2026-10-26",
    ]);
    // el turno existente no se tocó
    expect(
      await db.booking.count({
        where: { courtId: f.courtId, date: "2026-10-12", status: "CONFIRMADO" },
      }),
    ).toBe(1);
  });
  it("sin conflicto el preview informa totales", async () => {
    const r = await createSeries(ctx.recep, { ...seriesInput(), previewOnly: true }, opts);
    expect(r).toMatchObject({ applied: false, totalDates: 26, conflicts: [] });
  });
  it("validaciones de horario, vigencia y pasado", async () => {
    expect((await err(createSeries(ctx.recep, seriesInput({ endMin: 1000 }), opts))).code).toBe(
      "VALIDATION",
    );
    expect(
      (
        await err(
          createSeries(ctx.recep, seriesInput({ startMin: 1380 - 30, endMin: 1380 + 30 }), opts),
        )
      ).message,
    ).toMatch(/horario|rango|válido/);
    // sábado cierra a las 20
    expect(
      (
        await err(
          createSeries(
            ctx.recep,
            seriesInput({ weekday: 6, validFrom: "2026-10-10", startMin: 1170, endMin: 1230 }),
            opts,
          ),
        )
      ).message,
    ).toMatch(/horario/);
    expect(
      (await err(createSeries(ctx.recep, seriesInput({ validUntil: "2026-10-01" }), opts))).message,
    ).toMatch(/fin/);
    expect(
      (await err(createSeries(ctx.recep, seriesInput({ validFrom: "2026-09-28" }), opts))).message,
    ).toMatch(/pasado/);
    expect(
      (
        await err(
          createSeries(
            ctx.recep,
            seriesInput({ type: "CLASE_GRUPAL", clientId: null, coachId: null }),
            opts,
          ),
        )
      ).message,
    ).toMatch(/profesor/);
    expect(
      (
        await err(
          createSeries(
            ctx.recep,
            seriesInput({ type: "CLASE_GRUPAL", clientId: null, coachId }),
            opts,
          ),
        )
      ).message,
    ).toMatch(/cupo/);
    // clase particular sin alumno: válida (bloque del profesor)
    const noStudent = await createSeries(
      ctx.recep,
      seriesInput({ type: "CLASE_PARTICULAR", clientId: null, coachId, validUntil: "2026-10-05" }),
      opts,
    );
    expect(noStudent.applied).toBe(true);
    await newCourt(); // otra cancha: las series siguientes no chocan con la anterior
    expect((await err(createSeries(ctx.recep, seriesInput({ courtId: "nope" }), opts))).code).toBe(
      "NOT_FOUND",
    );
    // RECEPCION: el precio enviado se ignora (no es error)
    const ign = await createSeries(
      ctx.recep,
      seriesInput({ price: 5, validUntil: "2026-10-05" }),
      opts,
    );
    expect((await occ(ign.seriesId!))[0].price).toBe(10000);
  });
  it("clase grupal recurrente con cupo y precio por alumno; ADMIN fija el precio", async () => {
    const r = await createSeries(
      ctx.admin,
      seriesInput({
        type: "CLASE_GRUPAL",
        clientId: null,
        coachId,
        capacity: 8,
        validUntil: "2026-10-12",
        price: 4500,
      }),
      opts,
    );
    const rows = await occ(r.seriesId!);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ type: "CLASE_GRUPAL", capacity: 8, price: 4500 });
  });
  it("sugiere precio de la tarifa del tipo si el ADMIN no lo fija", async () => {
    const r = await createSeries(
      ctx.recep,
      seriesInput({ type: "CLASE_PARTICULAR", coachId, validUntil: "2026-10-05" }),
      opts,
    );
    expect((await occ(r.seriesId!))[0].price).toBe(12000);
  });
});

describe("extendHorizon: idempotente", () => {
  it("no duplica al repetirse y extiende al avanzar el tiempo", async () => {
    const r = await createSeries(ctx.recep, seriesInput(), opts);
    const first = await extendHorizon(opts);
    expect(first.created).toBe(0);
    const later = { now: new Date("2026-10-15T15:00:00Z") }; // +14 días
    const a = await extendHorizon({ ...later, seriesId: r.seriesId! });
    expect(a.created).toBe(2);
    const b = await extendHorizon({ ...later, seriesId: r.seriesId! });
    expect(b.created).toBe(0);
    const rows = await occ(r.seriesId!);
    expect(rows).toHaveLength(28);
    expect(new Set(rows.map((x) => x.date)).size).toBe(28);
  });
  it("corridas concurrentes no duplican (unique seriesId+date)", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: undefined }), opts);
    const later = { now: new Date("2026-11-01T15:00:00Z"), seriesId: r.seriesId! };
    await Promise.all([extendHorizon(later), extendHorizon(later), extendHorizon(later)]);
    const rows = await occ(r.seriesId!);
    expect(new Set(rows.map((x) => x.date)).size).toBe(rows.length);
    expect(rows.length).toBe(30);
  });
  it("upTo materializa más allá del horizonte (navegar la grilla lejos)", async () => {
    const r = await createSeries(ctx.recep, seriesInput(), opts);
    await extendHorizon({ ...opts, upTo: "2027-08-01", seriesId: r.seriesId! });
    const rows = await occ(r.seriesId!);
    expect(rows.at(-1)!.date > "2027-07-01").toBe(true);
    // tope razonable
    await extendHorizon({ ...opts, upTo: "2099-01-01", seriesId: r.seriesId! });
    expect((await occ(r.seriesId!)).at(-1)!.date < "2030-01-01").toBe(true);
  });
  it("respeta validUntil y no pisa turnos ni revive fechas canceladas/liberadas", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-12-28" }), opts);
    const rows = await occ(r.seriesId!);
    await db.booking.update({ where: { id: rows[1].id }, data: { status: "CANCELADO" } });
    await db.booking.update({ where: { id: rows[2].id }, data: { status: "LIBERADO" } });
    await db.recurringSeries.update({
      where: { id: r.seriesId! },
      data: { materializedUntil: "2026-10-05" },
    });
    const x = await extendHorizon({ ...opts, seriesId: r.seriesId! });
    expect(x.created).toBe(0);
    const after = await occ(r.seriesId!);
    expect(after).toHaveLength(rows.length);
    expect(after[1].status).toBe("CANCELADO");
    expect(after[2].status).toBe("LIBERADO");
    expect(after.at(-1)!.date <= "2026-12-28").toBe(true);
  });
  it("no genera turnos en una cancha desactivada y al reactivarla retoma desde hoy", async () => {
    const r = await createSeries(ctx.recep, seriesInput(), opts);
    const before = (await occ(r.seriesId!)).length;
    await db.court.update({ where: { id: freshCourtId }, data: { active: false } });
    const later = { now: new Date("2026-12-01T15:00:00Z"), seriesId: r.seriesId! };
    expect(await extendHorizon(later)).toEqual({ created: 0, skipped: 0 });
    expect(await occ(r.seriesId!)).toHaveLength(before);

    // Se reactiva mucho después (materializedUntil quedó en el pasado): no se crean fechas pasadas.
    await db.court.update({ where: { id: freshCourtId }, data: { active: true } });
    await db.recurringSeries.update({
      where: { id: r.seriesId! },
      data: { materializedUntil: HORIZON },
    });
    await extendHorizon({ now: new Date("2027-06-01T15:00:00Z"), seriesId: r.seriesId! });
    const dates = (await occ(r.seriesId!)).map((b) => b.date);
    // Lo ya generado al crear la serie queda; entre el horizonte original y "hoy" no se crea nada.
    expect(dates.filter((d) => d > HORIZON && d < "2027-06-01")).toEqual([]);
    expect(dates.some((d) => d >= "2027-06-01")).toBe(true);
  });
  it("no considera pendientes las series ya generadas hasta su fin de vigencia", () => {
    expect(
      needsExtension([
        { id: "fin", materializedUntil: "2026-11-30", validUntil: "2026-11-30" },
        { id: "sinfin", materializedUntil: "2027-04-01", validUntil: null },
        { id: "extendida", materializedUntil: "2026-11-30", validUntil: "2027-01-31" },
      ]).map((x) => x.id),
    ).toEqual(["sinfin", "extendida"]);
  });
  it("salta fechas ocupadas por otro turno al extender", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-10-12" }), opts);
    const s = await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } });
    await db.recurringSeries.update({
      where: { id: s.id },
      data: { validUntil: "2026-10-26", materializedUntil: "2026-10-12" },
    });
    await db.booking.create({
      data: {
        courtId: s.courtId,
        date: "2026-10-19",
        startMin: s.startMin,
        endMin: s.endMin,
        type: "DIA",
        price: 0,
        createdById: ctx.recep.id,
      },
    });
    const x = await extendHorizon({ ...opts, seriesId: s.id });
    expect(x).toEqual({ created: 1, skipped: 1 });
    const log = await db.auditLog.findFirstOrThrow({
      where: { action: "SERIES_MATERIALIZE_SKIP", entityId: s.id },
    });
    expect(JSON.parse(log.data!).dates).toEqual(["2026-10-19"]);
    expect((await occ(s.id)).map((b) => b.date)).toEqual([
      "2026-10-05",
      "2026-10-12",
      "2026-10-26",
    ]);
  });
});

describe("liberar fecha", () => {
  it("no revierte la liberación en una cancha desactivada", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-10-19" }), opts);
    const [first] = await occ(r.seriesId!);
    await releaseDate(ctx.recep, first.id);
    await db.court.update({ where: { id: freshCourtId }, data: { active: false } });
    expect((await err(revertRelease(ctx.recep, first.id))).message).toMatch(/inactiva/);
    expect((await db.booking.findUniqueOrThrow({ where: { id: first.id } })).status).toBe(
      "LIBERADO",
    );
  });
  it("deja la cancha libre para un turno del día, y la serie sigue", async () => {
    const input = seriesInput({ validUntil: "2026-11-02" });
    const r = await createSeries(ctx.recep, input, opts);
    const rows = await occ(r.seriesId!);
    const target = rows[1]; // 2026-10-12
    const c = input as { courtId: string; startMin: number };
    // ocupado: no se puede reservar
    expect(
      (
        await err(
          createBooking(
            ctx.recep,
            {
              courtId: c.courtId,
              date: target.date,
              startMin: c.startMin,
              endMin: c.startMin + 60,
              type: "DIA",
              clientId,
            },
            opts,
          ),
        )
      ).code,
    ).toBe("CONFLICT");
    await releaseDate(ctx.recep, target.id);
    expect((await db.booking.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(
      "LIBERADO",
    );
    const dia = await createBooking(
      ctx.recep,
      {
        courtId: c.courtId,
        date: target.date,
        startMin: c.startMin,
        endMin: c.startMin + 60,
        type: "DIA",
        clientId,
      },
      opts,
    );
    expect(dia.status).toBe("CONFIRMADO");
    // la serie sigue intacta
    const rest = await occ(r.seriesId!);
    expect(rest.filter((b) => b.status === "CONFIRMADO")).toHaveLength(4);
    expect(
      await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } }),
    ).toMatchObject({ active: true });
    // revertir: choca con el turno del día
    expect((await err(revertRelease(ctx.recep, target.id))).code).toBe("CONFLICT");
    await cancelBooking(ctx.recep, { id: dia.id });
    await revertRelease(ctx.recep, target.id);
    expect((await db.booking.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(
      "CONFIRMADO",
    );
    expect(
      await db.auditLog.count({ where: { entityId: target.id, action: "SERIES_RELEASE_DATE" } }),
    ).toBe(1);
  });
  it("validaciones: no serie, ya liberada, con pagos", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-10-12" }), opts);
    const rows = await occ(r.seriesId!);
    await releaseDate(ctx.recep, rows[0].id);
    expect((await err(releaseDate(ctx.recep, rows[0].id))).code).toBe("VALIDATION");
    expect((await err(revertRelease(ctx.recep, rows[1].id))).message).toMatch(/no está liberada/);
    await db.payment.create({
      data: { amount: 100, method: "EFECTIVO", bookingId: rows[1].id, createdById: ctx.admin.id },
    });
    expect((await err(releaseDate(ctx.recep, rows[1].id))).message).toMatch(/pagos/);
    const f = fresh(2);
    const single = await createBooking(
      ctx.recep,
      { courtId: f.courtId, date: "2026-11-10", startMin: 600, endMin: 660, type: "DIA", clientId },
      opts,
    );
    expect((await err(releaseDate(ctx.recep, single.id))).message).toMatch(/serie/);
    expect((await err(releaseDate(ctx.recep, "nope"))).code).toBe("NOT_FOUND");
  });
});

describe("editar desde una fecha", () => {
  it("rechaza un cliente o profesor inexistente con un mensaje claro (no 'cancha ocupada')", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-11-23" }), opts);
    const base = { seriesId: r.seriesId!, fromDate: "2026-11-02" };
    expect((await err(editSeriesFrom(ctx.recep, { ...base, clientId: "nope" }, opts))).code).toBe(
      "NOT_FOUND",
    );
    expect((await err(editSeriesFrom(ctx.recep, { ...base, coachId: "nope" }, opts))).code).toBe(
      "NOT_FOUND",
    );
  });
  it("cambia hora/cancha desde X sin tocar lo anterior y sin duplicar", async () => {
    const input = seriesInput({ validUntil: "2026-11-23" });
    const r = await createSeries(ctx.recep, input, opts);
    const c = input as { courtId: string; startMin: number };
    const rep = await editSeriesFrom(
      ctx.recep,
      {
        seriesId: r.seriesId!,
        fromDate: "2026-11-02",
        startMin: c.startMin + 60,
        endMin: c.startMin + 120,
      },
      opts,
    );
    expect(rep).toMatchObject({
      applied: true,
      updated: 4,
      created: 0,
      conflicts: [],
      keptPaid: [],
    });
    const rows = await occ(r.seriesId!);
    expect(rows).toHaveLength(8);
    for (const b of rows) {
      const after = b.date >= "2026-11-02";
      expect(b.startMin).toBe(after ? c.startMin + 60 : c.startMin);
      expect(b.status).toBe("CONFIRMADO");
    }
    const s = await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } });
    expect(s.startMin).toBe(c.startMin + 60);
    expect(await db.auditLog.count({ where: { action: "SERIES_EDIT", entityId: s.id } })).toBe(1);
  });
  it("no toca ocurrencias con pagos y las informa", async () => {
    const input = seriesInput({ validUntil: "2026-11-09" });
    const r = await createSeries(ctx.recep, input, opts);
    const c = input as { startMin: number };
    const rows = await occ(r.seriesId!);
    const paid = rows.find((b) => b.date === "2026-10-26")!;
    await db.payment.create({
      data: { amount: 5000, method: "EFECTIVO", bookingId: paid.id, createdById: ctx.admin.id },
    });
    const rep = await editSeriesFrom(
      ctx.recep,
      {
        seriesId: r.seriesId!,
        fromDate: "2026-10-19",
        startMin: c.startMin + 120,
        endMin: c.startMin + 180,
        notes: "nuevo",
      },
      opts,
    );
    expect(rep.keptPaid).toEqual(["2026-10-26"]);
    const after = await occ(r.seriesId!);
    const p = after.find((b) => b.date === "2026-10-26")!;
    expect(p.startMin).toBe(c.startMin); // intacta
    expect(p.notes).toBeNull();
    expect(after.find((b) => b.date === "2026-11-02")!.startMin).toBe(c.startMin + 120);
    expect(after.find((b) => b.date === "2026-10-19")!.notes).toBe("nuevo");
    expect(after.filter((b) => b.status === "CONFIRMADO")).toHaveLength(6);
  });
  it("reporta conflictos y no escribe hasta confirmar; skipConflicts los saltea", async () => {
    const input = seriesInput({ validUntil: "2026-11-02" });
    const r = await createSeries(ctx.recep, input, opts);
    const c = input as { courtId: string; startMin: number };
    await createBooking(
      ctx.recep,
      {
        courtId: c.courtId,
        date: "2026-10-26",
        startMin: c.startMin + 60,
        endMin: c.startMin + 120,
        type: "DIA",
        clientId,
      },
      opts,
    );
    const edit = {
      seriesId: r.seriesId!,
      fromDate: "2026-10-19",
      startMin: c.startMin + 60,
      endMin: c.startMin + 120,
    };
    const prev = await editSeriesFrom(ctx.recep, edit, opts);
    expect(prev.applied).toBe(false);
    expect(prev.conflicts.map((x) => x.date)).toEqual(["2026-10-26"]);
    expect(
      (await occ(r.seriesId!)).every((b) => b.startMin === c.startMin && b.status === "CONFIRMADO"),
    ).toBe(true);

    const done = await editSeriesFrom(ctx.recep, { ...edit, skipConflicts: true }, opts);
    expect(done.applied).toBe(true);
    const after = await occ(r.seriesId!);
    expect(after.find((b) => b.date === "2026-10-26")!.status).toBe("CANCELADO");
    expect(after.find((b) => b.date === "2026-10-26")!.cancelReason).toBe("edición de serie");
    expect(after.find((b) => b.date === "2026-10-19")!.startMin).toBe(c.startMin + 60);
    expect(after.find((b) => b.date === "2026-11-02")!.startMin).toBe(c.startMin + 60);
  });
  it("cambiar de día de semana cancela las viejas y crea las nuevas", async () => {
    const input = seriesInput({ validUntil: "2026-10-26" });
    const r = await createSeries(ctx.recep, input, opts);
    const rep = await editSeriesFrom(
      ctx.recep,
      { seriesId: r.seriesId!, fromDate: "2026-10-12", weekday: 3 },
      opts,
    );
    expect(rep.applied).toBe(true);
    expect(rep.created).toBe(2); // miércoles 14 y 21 (el 28 supera validUntil)
    const rows = await occ(r.seriesId!);
    expect(rows.filter((b) => b.status === "CONFIRMADO").map((b) => b.date)).toEqual([
      "2026-10-05",
      "2026-10-14",
      "2026-10-21",
    ]);
    expect(rows.filter((b) => b.status === "CANCELADO")).toHaveLength(3);
  });
  it("no revive fechas canceladas a mano y es idempotente con extendHorizon", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-11-02" }), opts);
    const rows = await occ(r.seriesId!);
    const manual = rows.find((b) => b.date === "2026-10-19")!;
    await cancelBooking(ctx.recep, { id: manual.id, reason: "lluvia" });
    await editSeriesFrom(
      ctx.recep,
      { seriesId: r.seriesId!, fromDate: "2026-10-12", notes: "x" },
      opts,
    );
    expect((await db.booking.findUniqueOrThrow({ where: { id: manual.id } })).status).toBe(
      "CANCELADO",
    );
    await extendHorizon({ ...opts, seriesId: r.seriesId! });
    expect(await db.booking.count({ where: { seriesId: r.seriesId! } })).toBe(5);
  });
  it("precio: sólo ADMIN; validaciones", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-10-12" }), opts);
    const id = r.seriesId!;
    await editSeriesFrom(ctx.recep, { seriesId: id, fromDate: "2026-10-05", price: 1 }, opts);
    expect((await occ(id)).every((b) => b.price !== 1)).toBe(true);
    await editSeriesFrom(ctx.admin, { seriesId: id, fromDate: "2026-10-05", price: 9999 }, opts);
    expect((await occ(id)).every((b) => b.price === 9999)).toBe(true);
    expect(
      (await err(editSeriesFrom(ctx.recep, { seriesId: id, fromDate: "2026-09-01" }, opts)))
        .message,
    ).toMatch(/hoy/);
    expect(
      (await err(editSeriesFrom(ctx.recep, { seriesId: "nope", fromDate: "2026-10-05" }, opts)))
        .code,
    ).toBe("NOT_FOUND");
    expect(
      (
        await err(
          editSeriesFrom(
            ctx.recep,
            { seriesId: id, fromDate: "2026-10-05", endMin: 540 + 600 * 2 },
            opts,
          ),
        )
      ).code,
    ).toBe("VALIDATION");
  });
  it("alargar validUntil genera más ocurrencias", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-10-12" }), opts);
    const rep = await editSeriesFrom(
      ctx.recep,
      { seriesId: r.seriesId!, fromDate: "2026-10-05", validUntil: "2026-10-26" },
      opts,
    );
    expect(rep.created).toBe(2);
    expect(await db.booking.count({ where: { seriesId: r.seriesId!, status: "CONFIRMADO" } })).toBe(
      4,
    );
  });
});

describe("dar de baja", () => {
  it("cancela futuras sin pagos, conserva las pagadas y corta la vigencia", async () => {
    const r = await createSeries(ctx.recep, seriesInput(), opts);
    const rows = await occ(r.seriesId!);
    const paid = rows.find((b) => b.date === "2026-11-16")!;
    await db.payment.create({
      data: {
        amount: 3000,
        method: "TRANSFERENCIA",
        bookingId: paid.id,
        createdById: ctx.admin.id,
      },
    });
    const out = await endSeries(
      ctx.recep,
      { seriesId: r.seriesId!, effectiveFrom: "2026-11-09" },
      opts,
    );
    expect(out).toMatchObject({ keptPaid: ["2026-11-16"], ended: false });
    expect(out.cancelled).toBe(26 - 5 - 1); // 2026-11-09 en adelante (21 ocurrencias) menos 1 pagada
    const s = await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } });
    expect(s.validUntil).toBe("2026-11-08");
    expect(s.active).toBe(true);
    const after = await occ(r.seriesId!);
    expect(after.filter((b) => b.status === "CONFIRMADO").map((b) => b.date)).toEqual([
      "2026-10-05",
      "2026-10-12",
      "2026-10-19",
      "2026-10-26",
      "2026-11-02",
      "2026-11-16",
    ]);
    // la cancha quedó libre en las fechas dadas de baja
    const f = s;
    await createBooking(
      ctx.recep,
      {
        courtId: f.courtId,
        date: "2026-11-23",
        startMin: f.startMin,
        endMin: f.endMin,
        type: "DIA",
        clientId,
      },
      opts,
    );
    // no se extiende más
    await extendHorizon({ now: new Date("2027-01-01T15:00:00Z"), seriesId: s.id });
    expect(
      (await occ(s.id)).filter((b) => b.date > "2026-11-16" && b.status === "CONFIRMADO"),
    ).toHaveLength(0);
    expect(await db.auditLog.count({ where: { action: "SERIES_END", entityId: s.id } })).toBe(1);
  });
  it("baja total (desde el inicio) desactiva la serie", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-10-26" }), opts);
    const out = await endSeries(
      ctx.recep,
      { seriesId: r.seriesId!, effectiveFrom: "2026-10-05" },
      opts,
    );
    expect(out.ended).toBe(true);
    expect(out.cancelled).toBe(4);
    expect(
      (await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } })).active,
    ).toBe(false);
    expect(
      (
        await err(
          endSeries(ctx.recep, { seriesId: r.seriesId!, effectiveFrom: "2026-10-05" }, opts),
        )
      ).message,
    ).toMatch(/baja/);
    expect(
      (
        await err(
          editSeriesFrom(ctx.recep, { seriesId: r.seriesId!, fromDate: "2026-10-05" }, opts),
        )
      ).message,
    ).toMatch(/baja/);
  });
  it("validaciones", async () => {
    expect(
      (await err(endSeries(ctx.recep, { seriesId: "nope", effectiveFrom: "2026-10-05" }, opts)))
        .code,
    ).toBe("NOT_FOUND");
    expect(
      (await err(endSeries(ctx.recep, { seriesId: "nope", effectiveFrom: "2020-01-01" }, opts)))
        .code,
    ).toBe("VALIDATION");
    expect(
      (await err(endSeries(ctx.recep, { seriesId: "nope", effectiveFrom: "xx" }, opts))).code,
    ).toBe("VALIDATION");
  });
});

describe("lecturas", () => {
  it("listSeries filtra activas/finalizadas/tipo/cancha y getSeries trae ocurrencias", async () => {
    const act = await listSeries(ctx.recep, { status: "ACTIVAS" }, opts);
    const fin = await listSeries(ctx.recep, { status: "FINALIZADAS" }, opts);
    const all = await listSeries(ctx.recep, { status: "TODAS" }, opts);
    expect(act.length + fin.length).toBe(all.length);
    expect(fin.every((s) => s.finished)).toBe(true);
    expect(fin.length).toBeGreaterThan(0);
    expect(act.every((s) => !s.finished)).toBe(true);
    const grup = await listSeries(ctx.recep, { status: "TODAS", type: "CLASE_GRUPAL" }, opts);
    expect(grup.every((s) => s.type === "CLASE_GRUPAL")).toBe(true);
    expect(grup.length).toBeGreaterThan(0);
    const byCourt = await listSeries(
      ctx.recep,
      { status: "TODAS", courtId: act[0].courtId, weekday: act[0].weekday },
      opts,
    );
    expect(byCourt.every((s) => s.courtId === act[0].courtId && s.weekday === act[0].weekday)).toBe(
      true,
    );
    const detail = await getSeries(ctx.recep, act[0].id);
    expect(detail.series.id).toBe(act[0].id);
    expect(detail.occurrences.length).toBeGreaterThan(0);
    expect((await err(getSeries(ctx.recep, "nope"))).code).toBe("NOT_FOUND");
  });
  it("addDays sanity (helper de tests)", () => {
    expect(addDays(TODAY, 182)).toBe(HORIZON);
  });
});

describe("revisión fase 4", () => {
  it("editar no des-libera fechas LIBERADAS por el usuario", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-11-02" }), opts);
    const rows = await occ(r.seriesId!);
    const released = rows.find((b) => b.date === "2026-10-19")!;
    await releaseDate(ctx.recep, released.id);
    const rep = await editSeriesFrom(
      ctx.recep,
      { seriesId: r.seriesId!, fromDate: "2026-10-12", notes: "solo notas" },
      opts,
    );
    expect(rep.keptReleased).toEqual(["2026-10-19"]);
    const after = await occ(r.seriesId!);
    const a = after.find((b) => b.date === "2026-10-19")!;
    expect(a.status).toBe("LIBERADO");
    expect(a.notes).toBeNull();
    expect(after.find((b) => b.date === "2026-10-26")!.notes).toBe("solo notas");
  });

  it("ida y vuelta Mar -> Mié -> Mar no pierde fechas (cancelaciones del sistema se reutilizan)", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-11-30" }), opts);
    const id = r.seriesId!;
    const mondays = (await occ(id)).map((b) => b.date);
    expect(mondays).toHaveLength(9);
    await editSeriesFrom(ctx.recep, { seriesId: id, fromDate: "2026-10-12", weekday: 3 }, opts);
    await editSeriesFrom(ctx.recep, { seriesId: id, fromDate: "2026-10-12", weekday: 1 }, opts);
    const conf = (await occ(id)).filter((b) => b.status === "CONFIRMADO").map((b) => b.date);
    expect(conf).toEqual(mondays);
    // sin filas duplicadas
    const all = await occ(id);
    expect(new Set(all.map((b) => b.date)).size).toBe(all.length);
  });

  it("las canceladas por un usuario no se regeneran ni en edición ni al extender", async () => {
    const r = await createSeries(ctx.recep, seriesInput({ validUntil: "2026-11-02" }), opts);
    const rows = await occ(r.seriesId!);
    const manual = rows.find((b) => b.date === "2026-10-19")!;
    await cancelBooking(ctx.recep, { id: manual.id });
    expect((await db.booking.findUniqueOrThrow({ where: { id: manual.id } })).cancelSource).toBe(
      "USER",
    );
    await editSeriesFrom(
      ctx.recep,
      { seriesId: r.seriesId!, fromDate: "2026-10-12", notes: "n" },
      opts,
    );
    expect((await db.booking.findUniqueOrThrow({ where: { id: manual.id } })).status).toBe(
      "CANCELADO",
    );
  });

  it("editar no pierde las ocurrencias materializadas más allá del horizonte", async () => {
    const r = await createSeries(ctx.recep, seriesInput(), opts);
    await extendHorizon({ ...opts, upTo: "2027-08-02", seriesId: r.seriesId! });
    const before = (await occ(r.seriesId!)).at(-1)!.date;
    expect(before > "2027-07-01").toBe(true);
    await editSeriesFrom(
      ctx.recep,
      { seriesId: r.seriesId!, fromDate: "2026-10-12", notes: "lejos" },
      opts,
    );
    const after = await occ(r.seriesId!);
    expect(after.at(-1)!.date).toBe(before);
    expect(after.at(-1)!.status).toBe("CONFIRMADO");
    expect(after.at(-1)!.notes).toBe("lejos");
    const s = await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } });
    expect(s.materializedUntil >= before).toBe(true);
    // y cambiando de día también se regeneran hasta ahí
    await editSeriesFrom(
      ctx.recep,
      { seriesId: r.seriesId!, fromDate: "2026-10-12", weekday: 2 },
      opts,
    );
    const tues = (await occ(r.seriesId!)).filter(
      (b) => b.status === "CONFIRMADO" && b.date >= "2026-10-12",
    );
    expect(tues.at(-1)!.date > "2027-07-01").toBe(true);
  });

  it("un turno del día no puede robar la fecha de un fijo aún no materializado", async () => {
    const input = seriesInput();
    const r = await createSeries(ctx.recep, input, opts);
    const s = await db.recurringSeries.findUniqueOrThrow({ where: { id: r.seriesId! } });
    const far = "2027-09-06"; // lunes, 11 meses adelante
    expect(await db.booking.count({ where: { seriesId: s.id, date: far } })).toBe(0);
    const e = await err(
      createBooking(
        ctx.recep,
        {
          courtId: s.courtId,
          date: far,
          startMin: s.startMin,
          endMin: s.endMin,
          type: "DIA",
          clientId,
        },
        opts,
      ),
    );
    expect(e.code).toBe("CONFLICT");
    expect(await db.booking.count({ where: { seriesId: s.id, date: far } })).toBe(1);
  });
});
