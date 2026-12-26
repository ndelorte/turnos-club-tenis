import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { importPlanilla, PLACEHOLDER_COACH, type Planilla } from "../../scripts/import-planilla";
import { seedTestDb } from "../helpers/fixtures";

const data = JSON.parse(
  fs.readFileSync(path.resolve("docs/migracion/planilla-ejemplo.json"), "utf8"),
) as Planilla;
const NOW = new Date("2026-10-15T15:00:00Z");
let ctx: Awaited<ReturnType<typeof seedTestDb>>;

beforeAll(async () => {
  ctx = await seedTestDb();
});

describe("importación de la planilla", () => {
  it("dry-run no escribe nada y lista las series grupales sin profesor", async () => {
    const r = await importPlanilla(ctx.admin, data, { dryRun: true, from: "2026-11-02", now: NOW });
    expect(r.missingGroupCoach).toHaveLength(
      data.series.filter((s) => s.tipo === "CLASE_GRUPAL").length,
    );
    expect(r.series.filter((s) => s.status === "sin profesor")).toHaveLength(
      r.missingGroupCoach.length,
    );
    expect(r.dryRun).toBe(true);
    expect(r.series).toHaveLength(data.series.length);
    expect(r.clientsCreated.length).toBeGreaterThan(10);
    expect(new Set(r.clientsCreated.map((x) => x.toLowerCase())).size).toBe(
      r.clientsCreated.length,
    );
    expect(r.coachesCreated.sort()).toEqual([...data.profesores!].sort());
    expect(await db.recurringSeries.count()).toBe(0);
    expect(await db.coach.count()).toBe(0);
    expect(await db.client.count()).toBe(0);
    expect(await db.buffetItem.count()).toBe(0);
    expect(r.buffetCreated).toBe(data.buffet!.length);
  });

  it("importa series, profesores, clientes y buffet usando los servicios", async () => {
    const r = await importPlanilla(ctx.admin, data, {
      from: "2026-11-02",
      now: NOW,
      permitirADefinir: true,
    });
    const errors = r.series.filter((s) => s.status === "error");
    expect(errors).toEqual([]);
    const created = r.series.filter((s) => s.status === "creada").length;
    const conflicts = r.series.filter((s) => s.status === "conflictos");
    expect(created + conflicts.length).toBe(data.series.length);
    expect(created).toBeGreaterThan(30);

    expect((await db.coach.findMany()).map((c) => c.name).sort()).toEqual(
      ["A definir", ...data.profesores!].sort(),
    );
    expect(r.warnings.join(" ")).toContain(PLACEHOLDER_COACH);

    // clases particulares: profesor y sin alumno; fijos: cliente y cobro por turno
    const particular = await db.recurringSeries.findFirstOrThrow({
      where: { type: "CLASE_PARTICULAR" },
      include: { coach: true },
    });
    expect(particular.clientId).not.toBeNull(); // queda a cargo del profesor
    expect(particular.coach).not.toBeNull();
    const fijo = await db.recurringSeries.findFirstOrThrow({ where: { type: "FIJO" } });
    expect(fijo).toMatchObject({ billing: "POR_CLASE", monthlyPrice: null });
    expect(fijo.clientId).not.toBeNull();
    // entrenamiento -> cuota mensual; escuelita -> por clase
    const training = await db.recurringSeries.findFirstOrThrow({
      where: { notes: "grupo de entrenamiento" },
    });
    expect(training).toMatchObject({ type: "CLASE_GRUPAL", billing: "MENSUAL", price: 0 });
    const escuelita = await db.recurringSeries.findFirst({ where: { notes: "escuelita" } });
    if (escuelita) expect(escuelita.billing).toBe("POR_CLASE");

    expect(await db.buffetItem.count()).toBe(
      new Set(data.buffet!.map((b) => b.item.toLowerCase())).size,
    );
    // los turnos respetan la grilla y no se solapan (trigger + servicio)
    const bookings = await db.booking.findMany({ where: { status: "CONFIRMADO" } });
    expect(bookings.length).toBeGreaterThan(500);
  }, 600_000); // cientos de inserciones por servicio: con latencia alta a Neon supera los 120 s

  it("es idempotente: volver a correrlo no duplica", async () => {
    const before = {
      series: await db.recurringSeries.count(),
      bookings: await db.booking.count(),
      clients: await db.client.count(),
      coaches: await db.coach.count(),
      items: await db.buffetItem.count(),
    };
    const r = await importPlanilla(ctx.admin, data, {
      from: "2026-11-02",
      now: NOW,
      permitirADefinir: true,
    });
    expect(r.series.filter((s) => s.status === "creada")).toHaveLength(0);
    expect(r.coachesCreated).toEqual([]);
    expect(r.clientsCreated).toEqual([]);
    expect(r.buffetCreated).toBe(0);
    expect({
      series: await db.recurringSeries.count(),
      bookings: await db.booking.count(),
      clients: await db.client.count(),
      coaches: await db.coach.count(),
      items: await db.buffetItem.count(),
    }).toEqual(before);
  }, 600_000);

  it("dedupe de clientes y profesores sin distinguir mayúsculas", async () => {
    await db.client.create({ data: { name: "Lorena" } });
    const r = await importPlanilla(
      ctx.admin,
      {
        series: [
          { nombre: "LORENA", tipo: "FIJO", cancha: 3, weekday: 1, desde: "8:00", hasta: "9:00" },
        ],
        profesores: ["PROFE ANDREA"],
      },
      { from: "2026-11-02", now: NOW },
    );
    expect(r.clientsCreated).toEqual([]);
    expect(r.coachesCreated).toEqual([]);
    expect(await db.client.count({ where: { name: { in: ["Lorena", "LORENA"] } } })).toBe(1);
  });

  it("reporta errores por serie sin abortar", async () => {
    const r = await importPlanilla(
      ctx.admin,
      {
        series: [
          { nombre: "x", tipo: "FIJO", cancha: 9, weekday: 1, desde: "8:00", hasta: "9:00" },
          { nombre: "y", tipo: "FIJO", cancha: 1, weekday: 6, desde: "19:00", hasta: "21:00" }, // sábado cierra 20:00
        ],
      },
      { from: "2026-11-02", now: NOW },
    );
    expect(r.series.map((s) => s.status)).toEqual(["error", "error"]);
    expect(r.series[0].message).toMatch(/cancha 9/);
    expect(r.series[1].message).toMatch(/horario/);
  });

  it("reporta conflictos con turnos ya existentes sin pisarlos", async () => {
    const court = await db.court.findFirstOrThrow({ where: { number: 4 } });
    const before = await db.booking.count({ where: { courtId: court.id, date: "2027-03-01" } });
    await db.booking.create({
      data: {
        courtId: court.id,
        date: "2027-03-01",
        startMin: 840,
        endMin: 900,
        type: "DIA",
        price: 0,
        createdById: ctx.admin.id,
      },
    });
    const r = await importPlanilla(
      ctx.admin,
      {
        series: [
          { nombre: "pisado", tipo: "FIJO", cancha: 4, weekday: 1, desde: "14:00", hasta: "15:00" },
        ],
      },
      { from: "2027-03-01", now: NOW },
    );
    expect(r.series[0].status).toBe("conflictos");
    expect(await db.booking.count({ where: { courtId: court.id, date: "2027-03-01" } })).toBe(
      before + 1,
    );
  });

  it("sin profesor para las grupales, una corrida real aborta SIN escribir nada", async () => {
    const before = await db.recurringSeries.count();
    await expect(importPlanilla(ctx.admin, data, { from: "2026-11-02", now: NOW })).rejects.toThrow(
      /Faltan profesores para 4 series[\s\S]*--coach-grupal[\s\S]*--permitir-a-definir/,
    );
    expect(await db.recurringSeries.count()).toBe(before);
  });

  it("usa `profesor` por serie y --coach-grupal por defecto, sin crear el placeholder", async () => {
    const court = await db.court.findFirstOrThrow({ where: { number: 3 } });
    const r = await importPlanilla(
      ctx.admin,
      {
        series: [
          {
            nombre: "grupo de entrenamiento",
            tipo: "CLASE_GRUPAL",
            cancha: 3,
            weekday: 2,
            desde: "18:00",
            hasta: "19:00",
            profesor: "Martín",
          },
          {
            nombre: "escuelita",
            tipo: "CLASE_GRUPAL",
            cancha: 3,
            weekday: 2,
            desde: "19:00",
            hasta: "20:00",
          },
        ],
      },
      { from: "2027-02-02", now: NOW, coachGrupal: "Lucía" },
    );
    expect(r.missingGroupCoach).toEqual([]);
    expect(r.series.map((s) => [s.status, s.message])).toEqual([
      ["creada", expect.any(String)],
      ["creada", expect.any(String)],
    ]);
    const rows = await db.recurringSeries.findMany({
      where: { courtId: court.id, weekday: 2, validFrom: "2027-02-02" },
      include: { coach: true },
      orderBy: { startMin: "asc" },
    });
    expect(rows.map((x) => x.coach?.name)).toEqual(["Martín", "Lucía"]);
    expect(r.warnings).toEqual([]);
  });

  it("--permitir-a-definir carga el placeholder y avisa; dry-run informa pero no falla", async () => {
    const one: Planilla = {
      series: [
        {
          nombre: "escuelita",
          tipo: "CLASE_GRUPAL",
          cancha: 2,
          weekday: 3,
          desde: "10:00",
          hasta: "11:00",
        },
      ],
    };
    const dry = await importPlanilla(ctx.admin, one, {
      dryRun: true,
      from: "2027-02-03",
      now: NOW,
    });
    expect(dry.missingGroupCoach).toHaveLength(1);
    const r = await importPlanilla(ctx.admin, one, {
      from: "2027-02-03",
      now: NOW,
      permitirADefinir: true,
    });
    expect(r.series[0].status).toBe("creada");
    expect(r.warnings.join(" ")).toContain(PLACEHOLDER_COACH);
    expect(await db.coach.count({ where: { name: PLACEHOLDER_COACH } })).toBe(1);
  });
});
