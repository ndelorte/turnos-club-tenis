/* eslint-disable @typescript-eslint/no-explicit-any -- tabla de casos heterogénea: cada caso define su propio contexto */
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { cancelBooking, createBooking } from "@/server/bookings";
import { listSales, upsertCatalogItem } from "@/server/buffet";
import { getCashSummary } from "@/server/cash";
import { addParticipant } from "@/server/classes";
import { createClient } from "@/server/clients";
import { createCoach } from "@/server/coaches";
import { registerPayment } from "@/server/payments";
import { occupancyCsv, occupancyReport, revenueCsv, revenueReport } from "@/server/reports";
import { createSeries, editSeriesFrom } from "@/server/recurring";
import {
  listCourts,
  getTariffs,
  listTariffs,
  saveCourt,
  saveOpeningHours,
  saveTariffs,
  saveSettings,
  getOpeningHours,
} from "@/server/settings";
import {
  changeMatchTournament,
  createTournament,
  createTournamentMatch,
  listTournaments,
} from "@/server/tournaments";
import { createUser, listUsers, resetUserPassword, updateUser } from "@/server/users";
import type { SessionUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-15T15:00:00Z");
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;
let coachId: string;
let seq = 700;
let dayN = 0;

beforeAll(async () => {
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Tabla" })).id;
  coachId = (await createCoach(ctx.recep, { name: "Profe T" })).id;
});

const courtId = async () =>
  (await db.court.create({ data: { number: seq++, name: `T${seq}` } })).id;
const nextDate = () => {
  dayN++;
  return new Date(Date.UTC(2027, 0, 1 + dayN)).toISOString().slice(0, 10);
};
async function booking() {
  return createBooking(
    ctx.admin,
    {
      courtId: await courtId(),
      date: nextDate(),
      startMin: 600,
      endMin: 660,
      type: "DIA",
      clientId,
    },
    opts,
  );
}
async function paidBooking() {
  const b = await booking();
  const p = await registerPayment(ctx.recep, { amount: 1000, method: "EFECTIVO", bookingId: b.id });
  return { b, p };
}
async function monthlySeries() {
  const r = await createSeries(
    ctx.admin,
    {
      type: "CLASE_GRUPAL",
      courtId: await courtId(),
      weekday: 3,
      startMin: 1170,
      endMin: 1260,
      validFrom: "2026-10-21",
      coachId,
      capacity: 5,
      billing: "MENSUAL",
      monthlyPrice: 50000,
    },
    opts,
  );
  return r.seriesId!;
}

type Actor = SessionUser;
interface Case {
  name: string;
  /** FORBIDDEN: RECEPCION recibe 403 · IGNORED: se acepta pero el campo de ADMIN se ignora · VALIDATION: rechaza sin ser admin */
  mode: "FORBIDDEN" | "IGNORED" | "VALIDATION";
  prepare?: () => Promise<any>;
  /** Preparar de nuevo antes de la corrida de ADMIN (la de RECEPCION ya ocupó el recurso). */
  reprepare?: boolean;
  run: (actor: Actor, x: any) => Promise<unknown>;
  /** Para IGNORED: tras RECEPCION no cambió nada; tras ADMIN sí. */
  unchanged?: (x: any) => Promise<void>;
  changed?: (x: any) => Promise<void>;
}

const cases: Case[] = [
  // ---- turnos y pagos
  {
    name: "cancelar un turno anulando sus pagos",
    mode: "FORBIDDEN",
    prepare: paidBooking,
    run: (a, x) => cancelBooking(a, { id: x.b.id, voidPayments: true }),
  },
  {
    name: "cambiar el torneo de un partido mensual",
    mode: "FORBIDDEN",
    prepare: async () => {
      const n = seq++;
      const mk = async (tournamentName: string) =>
        createTournamentMatch(
          ctx.recep,
          {
            format: "MENSUAL",
            tournamentName,
            courtId: await courtId(),
            date: nextDate(),
            startMin: 600,
            endMin: 690,
          },
          opts,
        );
      const m = await mk(`Mensual A ${n}`);
      await mk(`Mensual B ${n}`);
      return { id: m.id, to: `Mensual B ${n}` };
    },
    run: (a, x) => changeMatchTournament(a, { bookingId: x.id, tournamentName: x.to }),
  },
  // ---- buffet
  {
    name: "alta de artículo del catálogo",
    mode: "FORBIDDEN",
    run: (a) => upsertCatalogItem(a, `art-${seq++}`, 100),
  },
  {
    name: "totales del buffet",
    mode: "IGNORED",
    run: async (a, x) => {
      x.res = await listSales(a, undefined, opts);
    },
    unchanged: async (x) => expect(x.res.total).toBeNull(),
    changed: async (x) => expect(x.res.total).not.toBeNull(),
  },
  // ---- caja y reportes (la ruta CSV usa estos mismos servicios; su 403 está en el e2e)
  {
    name: "caja",
    mode: "FORBIDDEN",
    run: (a) => getCashSummary(a, { from: "2026-10-01", to: "2026-10-31" }),
  },
  {
    name: "reporte de ocupación",
    mode: "FORBIDDEN",
    run: async (a) =>
      occupancyCsv(await occupancyReport(a, { from: "2026-10-01", to: "2026-10-07" })),
  },
  {
    name: "reporte de recaudación",
    mode: "FORBIDDEN",
    run: async (a) => revenueCsv(await revenueReport(a, { from: "2026-10-01", to: "2026-10-31" })),
  },
  // ---- configuración
  { name: "ver tarifas", mode: "FORBIDDEN", run: (a) => listTariffs(a) },
  {
    name: "guardar tarifas",
    mode: "FORBIDDEN",
    run: async (a) => saveTariffs(a, await getTariffs()),
  },
  { name: "listar canchas (config)", mode: "FORBIDDEN", run: (a) => listCourts(a) },
  {
    name: "crear/editar canchas",
    mode: "FORBIDDEN",
    run: (a) => saveCourt(a, { name: `Cancha ${seq++}` }),
  },
  {
    name: "horarios de apertura",
    mode: "FORBIDDEN",
    run: async (a) => saveOpeningHours(a, await getOpeningHours()),
  },
  {
    name: "datos del club",
    mode: "FORBIDDEN",
    run: (a) => saveSettings(a, { club_name: "Club T" }),
  },
  {
    name: "plantillas de WhatsApp",
    mode: "FORBIDDEN",
    run: (a) => saveSettings(a, { wa_confirmacion: "Hola {cliente}" }),
  },
  {
    name: "medios de pago habilitados",
    mode: "FORBIDDEN",
    run: (a) => saveSettings(a, { payment_methods_enabled: "EFECTIVO,TRANSFERENCIA,MERCADOPAGO" }),
  },
  {
    name: "cuota mensual por defecto",
    mode: "FORBIDDEN",
    run: (a) => saveSettings(a, { precio_entrenamiento_mensual_default: "1000" }),
  },
  // ---- usuarios
  { name: "listar usuarios", mode: "FORBIDDEN", run: (a) => listUsers(a) },
  {
    name: "crear usuario",
    mode: "FORBIDDEN",
    run: (a) =>
      createUser(a, {
        username: `u${seq++}`,
        name: "U",
        password: "clave-larga-1",
        role: "RECEPCION",
      }),
  },
  {
    name: "editar usuario",
    mode: "FORBIDDEN",
    prepare: () =>
      db.user.create({
        data: { username: `e${seq++}`, name: "E", role: "RECEPCION", passwordHash: "x" },
      }),
    run: (a, u: any) => updateUser(a, { id: u.id, name: "Cambiado" }),
  },
  {
    name: "restablecer contraseña",
    mode: "FORBIDDEN",
    prepare: () =>
      db.user.create({
        data: { username: `r${seq++}`, name: "R", role: "RECEPCION", passwordHash: "x" },
      }),
    run: (a, u: any) => resetUserPassword(a, u.id, "nueva-clave-1"),
  },
  // ---- precios de series (se ignoran para RECEPCION)
  {
    name: "cambiar la cuota mensual de una serie",
    mode: "IGNORED",
    prepare: async () => ({ id: await monthlySeries() }),
    run: (a, x) =>
      editSeriesFrom(a, { seriesId: x.id, fromDate: "2026-10-21", monthlyPrice: 77000 }, opts),
    unchanged: async (x) =>
      expect(
        (await db.recurringSeries.findUniqueOrThrow({ where: { id: x.id } })).monthlyPrice,
      ).toBe(50000),
    changed: async (x) =>
      expect(
        (await db.recurringSeries.findUniqueOrThrow({ where: { id: x.id } })).monthlyPrice,
      ).toBe(77000),
  },
  {
    name: "crear un fijo con precio propio",
    mode: "IGNORED",
    reprepare: true,
    prepare: async () => ({ court: await courtId() }),
    run: async (a, x) => {
      const r = await createSeries(
        a,
        {
          type: "FIJO",
          courtId: x.court,
          weekday: 1,
          startMin: 600,
          endMin: 660,
          validFrom: "2026-10-19",
          validUntil: "2026-10-19",
          clientId,
          price: 1111,
        },
        opts,
      );
      x.series = r.seriesId;
      return r;
    },
    unchanged: async (x) =>
      expect(
        (await db.recurringSeries.findUniqueOrThrow({ where: { id: x.series } })).price,
      ).not.toBe(1111),
    changed: async (x) =>
      expect((await db.recurringSeries.findUniqueOrThrow({ where: { id: x.series } })).price).toBe(
        1111,
      ),
  },
];

describe("operaciones de ADMIN: RECEPCION no las puede hacer (verificado en el servidor)", () => {
  it("la tabla cubre el mínimo esperado de operaciones", () => {
    expect(cases.length).toBeGreaterThanOrEqual(22);
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });

  for (const c of cases) {
    it(`${c.mode === "FORBIDDEN" ? "403" : c.mode === "IGNORED" ? "ignorado" : "rechazado"} para RECEPCION y OK para ADMIN: ${c.name}`, async () => {
      const x = c.prepare ? await c.prepare() : {};
      if (c.mode === "FORBIDDEN") {
        const e = await c.run(ctx.recep, x).then(
          () => null,
          (err: unknown) => err,
        );
        expect(e, "RECEPCION debería ser rechazada").toBeInstanceOf(AppError);
        expect((e as AppError).code).toBe("FORBIDDEN");
        expect((e as AppError).status).toBe(403);
      } else if (c.mode === "VALIDATION") {
        const e = await c.run(ctx.recep, x).then(
          () => null,
          (err: unknown) => err,
        );
        expect((e as AppError).code).toBe("VALIDATION");
      } else {
        await c.run(ctx.recep, x);
        await c.unchanged?.(x);
      }
      // sin sesión: 401 en todos
      if (c.mode === "FORBIDDEN") {
        const anon = await c.run(null as never, x).then(
          () => null,
          (err: unknown) => err,
        );
        expect((anon as AppError).code).toBe("UNAUTHENTICATED");
      }
      // ADMIN sí puede (y el efecto, si lo hay, se ve)
      const y = c.reprepare && c.prepare ? await c.prepare() : x;
      await expect(c.run(ctx.admin, y)).resolves.not.toThrow();
      await c.changed?.(y);
    });
  }

  it("RECEPCION sólo ve torneos: armarlos y editarlos es de ADMIN y de la coordinadora", async () => {
    const input = {
      name: "Copa X",
      kind: "EQUIPOS",
      startDate: "2026-10-01",
      endDate: "2026-10-31",
    };
    const e = await createTournament(ctx.recep, input).then(
      () => null,
      (err: unknown) => err,
    );
    expect((e as AppError).code).toBe("FORBIDDEN");
    await expect(createTournament(ctx.coord, input)).resolves.toMatchObject({ name: "Copa X" });
    await expect(listTournaments(ctx.recep)).resolves.toBeInstanceOf(Array);
  });

  it("addParticipant y pagos de RECEPCION siguen permitidos (no son operaciones de ADMIN)", async () => {
    const court = await courtId();
    const g = await createBooking(
      ctx.recep,
      {
        courtId: court,
        date: nextDate(),
        startMin: 600,
        endMin: 660,
        type: "CLASE_GRUPAL",
        coachId,
        capacity: 3,
      },
      opts,
    );
    await expect(addParticipant(ctx.recep, { bookingId: g.id, clientId })).resolves.toBeDefined();
    const { b } = await paidBooking();
    expect(b.id).toBeTruthy();
  });
});
