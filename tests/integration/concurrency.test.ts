import { fork } from "node:child_process";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createClient } from "@/server/clients";
import { seedTestDb } from "../helpers/fixtures";

/**
 * Concurrencia REAL: cada intento corre en un proceso de Node independiente (como las instancias de
 * Vercel), con su propio pool de conexiones, y todos arrancan a la vez tras una barrera. Los tests
 * de `bookings.test.ts` usan Promise.all dentro de un único proceso; acá no hay cola en memoria que
 * ayude: sólo cuentan el candado de writeTx y la EXCLUDE constraint de la base.
 */
const WORKER = path.resolve(__dirname, "../helpers/concurrency-worker.ts");
const NOW = "2026-10-01T15:00:00Z";
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;

beforeAll(async () => {
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Cliente Concurrente" })).id;
});

/** Lanza un proceso por trabajo, espera a que todos estén listos y los suelta juntos. */
async function runParallel(jobs: object[]): Promise<string[]> {
  const kids = jobs.map((job) =>
    fork(WORKER, [], {
      execArgv: ["--import", "tsx"],
      env: { ...process.env, JOB: JSON.stringify(job) },
    }),
  );
  await Promise.all(
    kids.map(
      (k) =>
        new Promise<void>((resolve, reject) => {
          k.once("message", () => resolve());
          k.once("error", reject);
          k.once("exit", (code) => reject(new Error(`worker terminó antes de tiempo (${code})`)));
        }),
    ),
  );
  const results = kids.map(
    (k) =>
      new Promise<string>((resolve, reject) => {
        k.removeAllListeners("exit");
        k.once("message", (m) => resolve((m as { result: string }).result));
        k.once("exit", (code) => reject(new Error(`worker terminó sin responder (${code})`)));
      }),
  );
  kids.forEach((k) => k.send("go"));
  return Promise.all(results);
}

const booking = (courtId: string, date: string, startMin: number, endMin: number) => ({
  kind: "booking",
  actor: ctx.recep,
  now: NOW,
  input: { courtId, date, startMin, endMin, type: "DIA", clientId },
});

describe("concurrencia entre procesos", () => {
  it("8 altas solapadas desde 8 procesos distintos -> se crea una sola, el resto CONFLICT", async () => {
    const court = ctx.courts[0].id;
    const res = await runParallel(
      Array.from({ length: 8 }, (_, i) => booking(court, "2026-10-20", 600 + (i % 2) * 30, 720)),
    );
    expect(res.filter((r) => r === "ok")).toHaveLength(1);
    expect(res.filter((r) => r === "CONFLICT")).toHaveLength(7);
    expect(
      await db.booking.count({
        where: { courtId: court, date: "2026-10-20", status: "CONFIRMADO" },
      }),
    ).toBe(1);
  });

  it("altas no solapadas desde procesos distintos se crean todas", async () => {
    const court = ctx.courts[1].id;
    const res = await runParallel(
      [480, 540, 600, 660, 720, 780].map((s) => booking(court, "2026-10-21", s, s + 60)),
    );
    expect(res).toEqual(Array(6).fill("ok"));
    expect(await db.booking.count({ where: { courtId: court, date: "2026-10-21" } })).toBe(6);
  });

  it("la EXCLUDE constraint sola (INSERT sin servicio ni candado) deja pasar uno solo", async () => {
    const court = ctx.courts[2].id;
    const raw = (i: number) => ({
      kind: "raw-booking",
      data: {
        courtId: court,
        date: "2026-10-22",
        startMin: 600 + (i % 2) * 30,
        endMin: 720,
        type: "DIA",
        price: 0,
        createdById: ctx.admin.id,
      },
    });
    const res = await runParallel(Array.from({ length: 8 }, (_, i) => raw(i)));
    expect(res.filter((r) => r === "ok")).toHaveLength(1);
    expect(res.filter((r) => r === "EXCLUSION")).toHaveLength(7);
    expect(
      await db.booking.count({
        where: { courtId: court, date: "2026-10-22", status: "CONFIRMADO" },
      }),
    ).toBe(1);
  });

  it("4 cobros completos desde procesos distintos -> sólo uno entra (sin sobrepago)", async () => {
    const court = ctx.courts[3].id;
    const [made] = await runParallel([booking(court, "2026-10-23", 600, 660)]);
    expect(made).toBe("ok");
    const b = await db.booking.findFirstOrThrow({ where: { courtId: court, date: "2026-10-23" } });
    expect(b.price).toBeGreaterThan(0);
    const pay = {
      kind: "payment",
      actor: ctx.recep,
      input: { amount: b.price, method: "EFECTIVO", bookingId: b.id },
    };
    const res = await runParallel([pay, pay, pay, pay]);
    expect(res.filter((r) => r === "ok")).toHaveLength(1);
    expect(await db.payment.count({ where: { bookingId: b.id } })).toBe(1);
  });
});

describe("torneo por equipos en varias canchas bajo concurrencia", () => {
  const match = (over: Record<string, unknown>) => ({
    kind: "match",
    actor: ctx.recep,
    now: NOW,
    input: {
      format: "EQUIPOS",
      teamName: "Los Halcones",
      captainId: clientId,
      teamSize: 6,
      courtCount: 3,
      category: "caballeros +14b",
      startMin: 600,
      endMin: 780,
      ...over,
    },
  });
  const court = (i: number) => ctx.courts[i].id;
  const onDate = (date: string, where: object = {}) =>
    db.booking.count({ where: { date, status: "CONFIRMADO", ...where } });

  it("A: dos encuentros de 3 canchas que se pisan a medias -> gana uno y el otro no deja nada", async () => {
    const date = "2026-11-09";
    const res = await runParallel([
      match({ tournamentName: "Copa A1", courtId: court(0), date }), // Canchas 1-2-3
      match({ tournamentName: "Copa A2", courtId: court(1), date }), // Canchas 2-3-4
    ]);
    expect(res.filter((r) => r === "ok")).toHaveLength(1);
    expect(res.filter((r) => r === "CONFLICT")).toHaveLength(1);
    expect(await onDate(date)).toBe(3);
    // nada parcial del perdedor: su torneo no existe, ni su localía, y sólo hay un torneo con reservas
    const torneos = await db.tournament.findMany({
      where: { name: { in: ["Copa A1", "Copa A2"] } },
    });
    expect(torneos).toHaveLength(1);
    expect(await onDate(date, { tournamentId: torneos[0].id })).toBe(3);
    expect(await db.tournamentEntry.count({ where: { tournamentId: torneos[0].id } })).toBe(1);
    // la cancha que sólo pedía el perdedor (o el ganador, según quién ganó) no quedó a medias
    const ocupadas = (await db.booking.findMany({ where: { date, status: "CONFIRMADO" } })).map(
      (b) => b.courtId,
    );
    const esperado = torneos[0].name === "Copa A1" ? [0, 1, 2] : [1, 2, 3];
    expect(new Set(ocupadas)).toEqual(new Set(esperado.map(court)));
  });

  it("B: 6 procesos piden el mismo encuentro -> 1 ok, 5 CONFLICT, sin torneos ni localías duplicados", async () => {
    const date = "2026-11-10";
    const res = await runParallel(
      Array.from({ length: 6 }, () => match({ tournamentName: "Copa B", courtId: court(0), date })),
    );
    expect(res.filter((r) => r === "ok")).toHaveLength(1);
    expect(res.filter((r) => r === "CONFLICT")).toHaveLength(5);
    expect(await onDate(date)).toBe(3);
    const torneos = await db.tournament.findMany({ where: { name: "Copa B" } });
    expect(torneos).toHaveLength(1);
    expect(await db.tournamentEntry.count({ where: { tournamentId: torneos[0].id } })).toBe(1);
  });

  it("C: 4 partidos del mismo torneo nuevo desde procesos distintos -> todos ok y un solo torneo", async () => {
    const dates = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19"];
    const res = await runParallel(
      dates.map((date) =>
        match({
          tournamentName: "Copa C",
          courtId: court(0),
          courtCount: 1,
          startMin: 840,
          endMin: 900,
          date,
        }),
      ),
    );
    expect(res).toEqual(Array(4).fill("ok"));
    const torneos = await db.tournament.findMany({ where: { name: "Copa C" } });
    expect(torneos).toHaveLength(1); // el nombre no tiene restricción única: sólo lo protege el candado
    expect(torneos[0]).toMatchObject({ startDate: dates[0], endDate: dates[3] });
    expect(await db.booking.count({ where: { tournamentId: torneos[0].id } })).toBe(4);
    expect(await db.tournamentEntry.count({ where: { tournamentId: torneos[0].id } })).toBe(4);
  });

  it("D: un encuentro de 3 canchas contra un partido suelto en una de ellas -> gana uno, sin reservas a medias", async () => {
    const date = "2026-11-13";
    const res = await runParallel([
      match({ tournamentName: "Copa D", courtId: court(1), date }), // Canchas 2-3-4
      match({
        format: "MENSUAL",
        tournamentName: "Mensual D",
        courtId: court(3),
        courtCount: 1,
        date,
      }),
    ]);
    expect(res.filter((r) => r === "ok")).toHaveLength(1);
    expect(res.filter((r) => r === "CONFLICT")).toHaveLength(1);
    expect(await onDate(date, { courtId: court(3) })).toBe(1);
    const equipos = await onDate(date, { type: "TORNEO_EQUIPOS" });
    const mensual = await onDate(date, { type: "TORNEO_SINGLE_DOBLE" });
    expect([equipos, mensual]).toEqual(res[0] === "ok" ? [3, 0] : [0, 1]);
  });
});
