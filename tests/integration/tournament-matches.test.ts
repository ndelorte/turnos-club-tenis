import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import {
  cancelBooking,
  createBooking,
  getBooking,
  listRange,
  updateBooking,
} from "@/server/bookings";
import { createClient } from "@/server/clients";
import { clientBalance, registerPayment, registerPayments } from "@/server/payments";
import { createSeries } from "@/server/recurring";
import {
  addEntry,
  addTeam,
  changeMatchTournament,
  createTournament,
  createTournamentMatch,
  getTournament,
  listBookingEntries,
  listTeamsByTournamentName,
  listTournamentNames,
  removeTeam,
  setTournamentStatus,
} from "@/server/tournaments";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-15T15:00:00Z"); // jueves 15/10, 12:00 BA
const opts = { now: NOW };
// Después de los partidos de localía de los tests: ahí la localía ya es deuda.
const AFTER = { now: new Date("2027-04-01T15:00:00Z") };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let captainId: string;

beforeAll(async () => {
  ctx = await seedTestDb();
  captainId = (await createClient(ctx.recep, { name: "Capitán Uno" })).id;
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

const match = (over: Record<string, unknown> = {}, actor = ctx.recep) =>
  createTournamentMatch(
    actor,
    {
      format: "MENSUAL",
      tournamentName: "Torneo Octubre",
      category: "damas +40A",
      players: "Pérez / Gómez vs Díaz / Ruiz",
      courtId: ctx.courts[0].id,
      date: "2026-11-10",
      startMin: 600,
      endMin: 690,
      ...over,
    },
    opts,
  );

describe("partidos de torneo desde la grilla", () => {
  it("RECEPCION crea el partido: torneo nuevo con formato, color y fechas; el turno queda en $0 con categoría y jugadores", async () => {
    const m = await match();
    expect(m).toMatchObject({
      type: "TORNEO_SINGLE_DOBLE",
      price: 0,
      label: "damas +40A",
      players: "Pérez / Gómez vs Díaz / Ruiz",
      clientId: null,
      createdById: ctx.recep.id,
      tournamentCreated: true,
    });
    const t = await db.tournament.findUniqueOrThrow({ where: { id: m.tournamentId! } });
    expect(t).toMatchObject({
      name: "Torneo Octubre",
      format: "MENSUAL",
      kind: "SINGLE",
      color: "#38761D",
      startDate: "2026-11-10",
      endDate: "2026-11-10",
      entryFee: 0,
      status: "ACTIVO",
    });
    expect(await db.auditLog.count({ where: { action: "BOOKING_CREATE", entityId: m.id } })).toBe(
      1,
    );
    // detalle y semana muestran torneo · categoría · jugadores
    const view = await getBooking(ctx.recep, m.id);
    expect(view).toMatchObject({
      players: "Pérez / Gómez vs Díaz / Ruiz",
      tournamentColor: "#38761D",
    });
    const week = await listRange(ctx.recep, "2026-11-09", "2026-11-15");
    expect(week.find((x) => x.id === m.id)!.label).toBe(
      "Torneo Octubre · damas +40A · Pérez / Gómez vs Díaz / Ruiz",
    );
    // aparece en el bloqueo del detalle del torneo
    const det = await getTournament(ctx.recep, t.id);
    expect(det.bookings.map((b) => b.id)).toContain(m.id);
  });

  it("reutiliza el torneo por nombre normalizado (espacios, mayúsculas, tildes) y amplía las fechas", async () => {
    const first = await match({ tournamentName: "Torneo Octubre", startMin: 720, endMin: 780 });
    const again = await match({
      tournamentName: " torneo  OCTUBRE ",
      date: "2026-11-20",
      startMin: 600,
      endMin: 660,
    });
    expect(again.tournamentId).toBe(first.tournamentId);
    expect(again.tournamentCreated).toBe(false);
    const earlier = await match({ tournamentName: "torneo octubre", date: "2026-11-02" });
    expect(earlier.tournamentId).toBe(first.tournamentId);
    const t = await db.tournament.findUniqueOrThrow({ where: { id: first.tournamentId! } });
    expect(t).toMatchObject({ startDate: "2026-11-02", endDate: "2026-11-20" });
    expect(await db.tournament.count({ where: { format: "MENSUAL" } })).toBe(1);
    // tildes: "Copa Año" = "copa ano"
    const a = await match({ tournamentName: "Copa Año", date: "2026-12-01" });
    const b = await match({
      tournamentName: "copa ANO",
      date: "2026-12-01",
      startMin: 900,
      endMin: 960,
    });
    expect(b.tournamentId).toBe(a.tournamentId);
  });

  it("el mismo nombre en otro formato crea otro torneo (color y tipo propios)", async () => {
    const m = await match({ format: "MENSUAL", tournamentName: "Liga Doble", date: "2026-11-11" });
    const e = await match({
      format: "EQUIPOS",
      teamName: "Los Halcones",
      captainId,
      teamSize: 6,
      tournamentName: "Liga Doble",
      date: "2026-11-11",
      startMin: 1020,
      endMin: 1080,
    });
    expect(new Set([m.tournamentId, e.tournamentId]).size).toBe(2);
    const ts = await db.tournament.findMany({
      where: { name: "Liga Doble" },
      orderBy: { format: "asc" },
    });
    expect(ts.map((t) => [t.format, t.kind, t.color])).toEqual([
      ["EQUIPOS", "EQUIPOS", null],
      ["MENSUAL", "SINGLE", "#38761D"],
    ]);
    expect(e.type).toBe("TORNEO_EQUIPOS");
    expect(m.type).toBe("TORNEO_SINGLE_DOBLE");
    expect(await listTournamentNames(ctx.recep, "MENSUAL")).toContain("Torneo Octubre");
  });

  it("mismas validaciones que createBooking: conflictos, horario, grilla, duración, pasado y cancha activa", async () => {
    const day = "2026-11-12";
    await match({ date: day, startMin: 600, endMin: 660 });
    const c = await err(match({ date: day, startMin: 630, endMin: 720 }));
    expect(c.code).toBe("CONFLICT");
    // un turno normal también bloquea
    const client = (await createClient(ctx.recep, { name: "Cliente Match" })).id;
    await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[1].id,
        date: day,
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId: client,
      },
      opts,
    );
    expect(
      (await err(match({ courtId: ctx.courts[1].id, date: day, startMin: 600, endMin: 660 }))).code,
    ).toBe("CONFLICT");
    expect((await err(match({ date: day, startMin: 610, endMin: 700 }))).code).toBe("VALIDATION"); // fuera de la grilla
    expect((await err(match({ date: day, startMin: 900, endMin: 930 }))).code).toBe("VALIDATION"); // < 1 h
    expect((await err(match({ date: day, startMin: 60, endMin: 120 }))).code).toBe("VALIDATION"); // fuera de horario
    const past = await err(match({ date: "2026-10-14" })); // pasado: pide confirmación (cualquier rol)
    expect(past.details).toMatchObject({ needsPastConfirmation: true });
    expect((await match({ date: "2026-10-14", confirmPast: true })).id).toBeTruthy();
    await db.court.update({ where: { id: ctx.courts[3].id }, data: { active: false } });
    expect((await err(match({ courtId: ctx.courts[3].id, date: day }))).message).toMatch(
      /inactiva/,
    );
    await db.court.update({ where: { id: ctx.courts[3].id }, data: { active: true } });
    expect((await err(match({ tournamentName: "  " }))).code).toBe("VALIDATION");
    expect((await err(match({ format: "OTRO" }))).code).toBe("VALIDATION");
    expect((await err(createTournamentMatch(null as never, {}))).code).toBe("UNAUTHENTICATED");
    // un conflicto no deja un torneo huérfano
    const before = await db.tournament.count();
    await err(match({ tournamentName: "Fantasma", date: day, startMin: 630, endMin: 720 }));
    expect(await db.tournament.count()).toBe(before);
  });

  it("respeta fijos aún no materializados en la fecha del partido", async () => {
    await createSeries(
      ctx.recep,
      {
        type: "FIJO",
        courtId: ctx.courts[3].id,
        weekday: 1,
        startMin: 600,
        endMin: 660,
        validFrom: "2026-10-19",
        clientId: captainId,
      },
      opts,
    );
    const far = { courtId: ctx.courts[3].id, date: "2027-08-02", startMin: 600, endMin: 660 }; // lunes lejano
    expect((await err(match(far))).code).toBe("CONFLICT");
  });
  it("un torneo cancelado no admite partidos nuevos", async () => {
    const m = await match({ tournamentName: "Copa Cancelada", date: "2026-11-13" });
    await setTournamentStatus(ctx.admin, m.tournamentId!, "CANCELADO", opts);
    const e = await err(match({ tournamentName: "copa cancelada", date: "2026-11-14" }));
    expect(e.code).toBe("VALIDATION");
    expect(e.message).toMatch(/cancelado/);
    expect(await db.tournament.count({ where: { name: "Copa Cancelada" } })).toBe(1);
  });

  it("editar categoría/jugadores, mover con las reglas habituales y cancelar", async () => {
    const m = await match({ tournamentName: "Copa Editable", date: "2026-11-16" });
    const u = await updateBooking(ctx.recep, { id: m.id, label: "final", players: "A vs B" }, opts);
    expect(u).toMatchObject({ label: "final", players: "A vs B" });
    const other = await match({
      tournamentName: "Copa Editable",
      date: "2026-11-16",
      startMin: 720,
      endMin: 780,
    });
    expect(
      (await err(updateBooking(ctx.recep, { id: m.id, startMin: 690, endMin: 750 }, opts))).code,
    ).toBe("CONFLICT");
    const moved = await updateBooking(ctx.recep, { id: m.id, startMin: 480, endMin: 540 }, opts);
    expect(moved.startMin).toBe(480);
    // jugadores sólo en partidos de torneo
    const client = (await createClient(ctx.recep, { name: "Cliente Plain" })).id;
    const plain = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[2].id,
        date: "2026-11-16",
        startMin: 600,
        endMin: 660,
        type: "DIA",
        clientId: client,
      },
      opts,
    );
    expect((await err(updateBooking(ctx.recep, { id: plain.id, players: "x" }, opts))).code).toBe(
      "VALIDATION",
    );
    await cancelBooking(ctx.recep, { id: other.id });
    expect((await getBooking(ctx.recep, other.id)).status).toBe("CANCELADO");
    // el hueco queda libre
    expect(
      (
        await match({
          tournamentName: "Copa Editable",
          date: "2026-11-16",
          startMin: 720,
          endMin: 780,
        })
      ).id,
    ).toBeTruthy();
  });
});

describe("torneo por equipos en varias canchas", () => {
  const equipos = (over: Record<string, unknown> = {}) =>
    match({
      format: "EQUIPOS",
      teamName: "Los Halcones",
      captainId,
      teamSize: 6,
      tournamentName: "Copa Ejemplo",
      category: "caballeros +14b",
      players: "Los Halcones vs Visitante",
      date: "2026-11-17",
      ...over,
    });

  it("con 3 canchas reserva Cancha 1, 2 y 3 en el mismo horario, en un solo torneo", async () => {
    const m = await equipos({ courtCount: 3 });
    expect(m.courtNames).toEqual(ctx.courts.slice(0, 3).map((c) => c.name));
    const rows = await db.booking.findMany({
      where: { id: { in: m.bookingIds } },
      orderBy: { courtId: "asc" },
    });
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.tournamentId)).size).toBe(1);
    for (const r of rows) {
      expect(r).toMatchObject({
        type: "TORNEO_EQUIPOS",
        startMin: 600,
        endMin: 690,
        label: "caballeros +14b",
      });
    }
  });

  it("si una de las canchas está ocupada no reserva ninguna y dice cuál", async () => {
    const client = await createClient(ctx.recep, { name: "Ocupa Cancha 3" });
    await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[2].id,
        date: "2026-11-18",
        startMin: 630,
        endMin: 690,
        type: "DIA",
        clientId: client.id,
      },
      opts,
    );
    const before = await db.booking.count();
    const e = await err(equipos({ courtCount: 3, date: "2026-11-18" }));
    expect(e.code).toBe("CONFLICT");
    expect(e.message).toContain(ctx.courts[2].name);
    expect(await db.booking.count()).toBe(before);
  });

  it("no alcanzan las canchas desde la elegida → error claro, nada reservado", async () => {
    const before = await db.booking.count();
    const e = await err(equipos({ courtCount: 3, courtId: ctx.courts[2].id, date: "2026-11-19" }));
    expect(e.message).toMatch(/No hay 3 canchas seguidas/);
    expect(await db.booking.count()).toBe(before);
  });

  it("los otros formatos no pueden usar varias canchas", async () => {
    const e = await err(match({ courtCount: 2, date: "2026-11-20" }));
    expect(e.message).toMatch(/Sólo los torneos por equipos/);
  });

  it("pide capitán y tamaño del equipo", async () => {
    const e = await err(
      match({
        format: "EQUIPOS",
        teamName: "Sin Capitán FC",
        tournamentName: "Sin Capitán",
        date: "2026-11-21",
      }),
    );
    expect(e.code).toBe("VALIDATION");
    expect(e.message).toMatch(/capitán/);
  });

  it("la localía queda como deuda del capitán en cada partido, según 6 o 4 jugadores", async () => {
    await db.setting.upsert({
      where: { key: "precio_equipos_6" },
      update: { value: "60000" },
      create: { key: "precio_equipos_6", value: "60000" },
    });
    await db.setting.upsert({
      where: { key: "precio_equipos_4" },
      update: { value: "40000" },
      create: { key: "precio_equipos_4", value: "40000" },
    });
    const cap = (await createClient(ctx.recep, { name: "Capitán Deuda" })).id;
    const a = await equipos({
      tournamentName: "Copa Deuda",
      captainId: cap,
      teamSize: 4,
      date: "2026-11-22",
    });
    await equipos({
      tournamentName: "Copa Deuda",
      captainId: cap,
      teamSize: 4,
      date: "2026-11-23",
    });
    const entries = await db.tournamentEntry.findMany({ where: { tournamentId: a.tournamentId! } });
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ fee: 40000, category: "Los Halcones" });
    expect(JSON.parse(entries[0].clientIds!)).toEqual([cap]);
    // antes de la fecha del partido la localía no es deuda (figura como «a cobrar» cuando se acerca)
    expect((await clientBalance(ctx.recep, cap, opts)).debt).toBe(0);
    const bal = await clientBalance(ctx.recep, cap, AFTER);
    expect(bal.debt).toBe(80000);
    expect(bal.breakdown.TORNEOS).toBe(80000);
    expect(bal.items[0].type).toMatch(/^LOCALIA:/);
    // otro capitán del mismo torneo con equipo de 6
    const cap2 = (await createClient(ctx.recep, { name: "Capitán Dos" })).id;
    await equipos({
      tournamentName: "Copa Deuda",
      teamName: "Los Tigres",
      captainId: cap2,
      teamSize: 6,
      date: "2026-11-24",
    });
    expect((await clientBalance(ctx.recep, cap2, AFTER)).debt).toBe(60000);
  });

  it("el equipo se crea la primera vez y después se reutiliza con su capitán y tamaño", async () => {
    const cap = (await createClient(ctx.recep, { name: "Capitán Fijo" })).id;
    const otro = (await createClient(ctx.recep, { name: "Otro Capitán" })).id;
    const a = await equipos({
      tournamentName: "Copa Equipos Fijos",
      teamName: "Caballeros +40 A",
      captainId: cap,
      teamSize: 6,
      date: "2027-03-01",
    });
    // segundo partido del mismo equipo (nombre con otra mayúscula): ignora el capitán y tamaño que lleguen
    await equipos({
      tournamentName: "Copa Equipos Fijos",
      teamName: "caballeros +40 a",
      captainId: otro,
      teamSize: 4,
      date: "2027-03-02",
    });
    const teams = await db.tournamentTeam.findMany({ where: { tournamentId: a.tournamentId! } });
    expect(teams).toHaveLength(1);
    expect(teams[0]).toMatchObject({ name: "Caballeros +40 A", captainId: cap, teamSize: 6 });
    const entries = await db.tournamentEntry.findMany({
      where: { tournamentId: a.tournamentId! },
      orderBy: { name: "asc" },
    });
    expect(entries.map((e) => [e.teamId, e.fee])).toEqual([
      [teams[0].id, entries[0].fee],
      [teams[0].id, entries[0].fee],
    ]);
    expect(entries.every((e) => JSON.parse(e.clientIds!)[0] === cap)).toBe(true);
    // la deuda cae en el capitán del equipo y el detalle dice cuál equipo
    const bal = await clientBalance(ctx.recep, cap, AFTER);
    expect(
      bal.items.some((i) => i.type.startsWith("LOCALIA:Copa Equipos Fijos · Caballeros +40 A")),
    ).toBe(true);
    expect((await clientBalance(ctx.recep, otro, opts)).items).toHaveLength(0);
    expect(await listTeamsByTournamentName(ctx.recep, "  copa EQUIPOS fijos ")).toEqual([
      {
        name: "Caballeros +40 A",
        category: "caballeros +14b",
        captain: { id: cap, name: "Capitán Fijo" },
        teamSize: 6,
        liga: false,
      },
    ]);
  });

  it("varios equipos del mismo torneo, cada uno con su capitán", async () => {
    const c1 = (await createClient(ctx.recep, { name: "Capi Uno" })).id;
    const c2 = (await createClient(ctx.recep, { name: "Capi Dos" })).id;
    const a = await equipos({
      tournamentName: "Copa Varios",
      teamName: "Damas +40 A",
      captainId: c1,
      teamSize: 6,
      date: "2027-03-03",
    });
    await equipos({
      tournamentName: "Copa Varios",
      teamName: "Caballeros +50",
      captainId: c2,
      teamSize: 4,
      date: "2027-03-04",
    });
    expect(await db.tournamentTeam.count({ where: { tournamentId: a.tournamentId! } })).toBe(2);
    expect((await clientBalance(ctx.recep, c1, AFTER)).debt).toBe(60000);
    expect((await clientBalance(ctx.recep, c2, AFTER)).debt).toBe(40000);
  });

  it("los torneos mensuales no cobran nada al reservar la cancha", async () => {
    const m = await match({ tournamentName: "Mensual Sin Cobro", date: "2026-11-25" });
    expect(await db.tournamentEntry.count({ where: { tournamentId: m.tournamentId! } })).toBe(0);
  });

  it("un segundo bloque del mismo equipo el mismo día no repite el cobro", async () => {
    const cap = (await createClient(ctx.recep, { name: "Capitán Doble" })).id;
    const base = {
      tournamentName: "Copa Doble",
      teamName: "Los Doble",
      captainId: cap,
      teamSize: 4,
      date: "2027-05-10",
    };
    const a = await equipos(base);
    await equipos({ ...base, startMin: 15 * 60, endMin: 16 * 60 + 30 });
    expect(await db.tournamentEntry.count({ where: { tournamentId: a.tournamentId! } })).toBe(1);
    // otro día sí se cobra de nuevo
    await equipos({ ...base, date: "2027-05-11" });
    expect(await db.tournamentEntry.count({ where: { tournamentId: a.tournamentId! } })).toBe(2);
  });

  it("localía duplicada de una misma fecha (bloques viejos): se debe una vez y la cancela el cobro de la planilla", async () => {
    const cap = (await createClient(ctx.recep, { name: "Capitán Duplicado" })).id;
    const base = {
      tournamentName: "Copa Duplicada",
      teamName: "Los Repetidos",
      captainId: cap,
      teamSize: 4,
      date: "2027-03-18", // antes de AFTER: la localía ya es deuda
    };
    const a = await equipos(base);
    const b = await equipos({ ...base, startMin: 15 * 60, endMin: 16 * 60 + 30 });
    // Como quedaron cargadas antes del fix: una localía por bloque del mismo día.
    const first = (await db.tournamentEntry.findFirst({ where: { bookingId: a.id } }))!;
    const dup = await db.tournamentEntry.create({
      data: {
        tournamentId: first.tournamentId,
        name: first.name,
        clientIds: first.clientIds,
        category: first.category,
        teamId: first.teamId,
        fee: first.fee,
        bookingId: b.id,
      },
    });
    expect((await clientBalance(ctx.recep, cap, AFTER)).debt).toBe(40000);
    // Cobrada desde la planilla del segundo bloque, sobre la inscripción duplicada.
    await registerPayment(
      ctx.recep,
      { tournamentEntryId: dup.id, amount: 40000, method: "EFECTIVO" },
      opts,
    );
    const bal = await clientBalance(ctx.recep, cap, AFTER);
    expect(bal.debt).toBe(0);
    expect(bal.items.filter((i) => i.type.startsWith("LOCALIA:"))).toHaveLength(1);
    // Cualquier bloque del día muestra la misma localía, paga.
    for (const id of [a.id, b.id]) {
      const list = await listBookingEntries(ctx.recep, id);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: first.id, kind: "LOCALIA", due: 40000, paid: 40000 });
    }
    // Y no se puede cobrar de nuevo por la otra inscripción.
    const e = await err(
      registerPayment(
        ctx.recep,
        { tournamentEntryId: first.id, amount: 1, method: "EFECTIVO" },
        opts,
      ),
    );
    expect(e.message).toMatch(/todo pago/);
  });
});

describe("equipos cargados en el torneo", () => {
  it("la coordinadora carga un equipo con capitán; no se duplican ni los borra si tienen localías", async () => {
    const m = await createTournamentMatch(
      ctx.coord,
      {
        format: "EQUIPOS",
        teamName: "Semilla",
        captainId,
        teamSize: 6,
        tournamentName: "Copa Carga",
        courtId: ctx.courts[0].id,
        date: "2026-12-07",
        startMin: 600,
        endMin: 690,
      },
      opts,
    );
    const cap = (await createClient(ctx.recep, { name: "Capitán Carga" })).id;
    const team = await addTeam(ctx.coord, {
      tournamentId: m.tournamentId,
      name: "Damas +40 A",
      captainId: cap,
      teamSize: 4,
      category: "damas",
    });
    expect(team).toMatchObject({ name: "Damas +40 A", teamSize: 4, captainId: cap });
    expect(
      (
        await err(
          addTeam(ctx.coord, {
            tournamentId: m.tournamentId,
            name: " damas +40 a ",
            captainId: cap,
            teamSize: 4,
          }),
        )
      ).message,
    ).toMatch(/Ya existe/);
    expect(
      (
        await err(
          addTeam(ctx.recep, {
            tournamentId: m.tournamentId,
            name: "X",
            captainId: cap,
            teamSize: 4,
          }),
        )
      ).code,
    ).toBe("FORBIDDEN");
    await removeTeam(ctx.coord, team.id); // sin localías: se puede
    const semilla = (await db.tournamentTeam.findFirst({
      where: { tournamentId: m.tournamentId!, name: "Semilla" },
    }))!;
    expect((await err(removeTeam(ctx.coord, semilla.id))).message).toMatch(/localías/);
    const got = await getTournament(ctx.recep, m.tournamentId!);
    expect(got.teams.map((t) => t.name)).toEqual(["Semilla"]);
  });

  it("un torneo que no es por equipos no tiene equipos", async () => {
    const m = await match({ tournamentName: "Mensual Sin Equipos", date: "2026-12-08" });
    const e = await err(
      addTeam(ctx.coord, { tournamentId: m.tournamentId, name: "X", captainId, teamSize: 6 }),
    );
    expect(e.message).toMatch(/torneos por equipos/);
  });
});

describe("torneo mensual: jugadores por categoría", () => {
  it("cada jugador queda con la inscripción del torneo como deuda y se agrupa por categoría", async () => {
    const t = await createTournament(ctx.coord, {
      name: "Mensual Categorías",
      kind: "SINGLE",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      entryFee: 8000,
    });
    const p1 = (await createClient(ctx.recep, { name: "Jugador Uno" })).id;
    const p2 = (await createClient(ctx.recep, { name: "Jugador Dos" })).id;
    await addEntry(ctx.coord, { tournamentId: t.id, clientIds: [p1], category: "damas +40A" });
    await addEntry(ctx.coord, { tournamentId: t.id, clientIds: [p2], category: "caballeros 5ta" });
    const got = await getTournament(ctx.recep, t.id);
    expect(got.entries.map((e) => [e.category, e.fee, e.status])).toEqual(
      expect.arrayContaining([
        ["damas +40A", 8000, "PENDIENTE"],
        ["caballeros 5ta", 8000, "PENDIENTE"],
      ]),
    );
    expect((await clientBalance(ctx.recep, p1, opts)).debt).toBe(8000);
  });
});

describe("cobro desde la planilla del día", () => {
  it("un bloque de equipos muestra la localía del capitán y se cobra con registerPayment", async () => {
    const cap = (await createClient(ctx.recep, { name: "Capitán Planilla" })).id;
    const e = await match({
      format: "EQUIPOS",
      teamName: "Los Halcones",
      tournamentName: "Cobro Planilla",
      captainId: cap,
      teamSize: 4,
      category: "Libre",
      date: "2026-11-28",
    });
    const list = await listBookingEntries(ctx.recep, e.id);
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("Localía Los Halcones (Capitán Planilla) · 2026-11-28");
    expect(list[0].paid).toBe(0);
    await registerPayment(
      ctx.recep,
      { tournamentEntryId: list[0].id, amount: 100, method: "EFECTIVO" },
      opts,
    );
    expect((await listBookingEntries(ctx.recep, e.id))[0].paid).toBe(100);
  });

  it("la localía de un equipo de 6 se cobra en partes: un pago por jugadora, todo o nada", async () => {
    const cap = (await createClient(ctx.recep, { name: "Capitana Seis" })).id;
    const e = await match({
      format: "EQUIPOS",
      teamName: "Las Seis",
      tournamentName: "Cobro En Partes",
      captainId: cap,
      teamSize: 6,
      category: "Damas",
      date: "2026-11-29",
    });
    const [loc] = await listBookingEntries(ctx.recep, e.id);
    expect(loc.teamSize).toBe(6);
    const share = Math.floor(loc.due / 6);
    expect(share).toBeGreaterThan(0);
    // Pagan 4 de las 6 (medios mezclados); queda debiendo el resto.
    await registerPayments(
      ctx.recep,
      {
        tournamentEntryId: loc.id,
        parts: [
          { amount: share, method: "EFECTIVO" },
          { amount: share, method: "EFECTIVO" },
          { amount: share, method: "TRANSFERENCIA" },
          { amount: share, method: "EFECTIVO" },
        ],
      },
      opts,
    );
    const after = (await listBookingEntries(ctx.recep, e.id))[0];
    expect(after.paid).toBe(share * 4);
    expect(after.payments).toHaveLength(4);
    // Las 6 de una vez superando el saldo: no se registra ninguna.
    const left = loc.due - share * 4;
    expect(
      (
        await err(
          registerPayments(
            ctx.recep,
            {
              tournamentEntryId: loc.id,
              parts: Array.from({ length: 6 }, () => ({ amount: left, method: "EFECTIVO" })),
            },
            opts,
          ),
        )
      ).message,
    ).toMatch(/supera el saldo/);
    expect((await listBookingEntries(ctx.recep, e.id))[0].paid).toBe(share * 4);
    // Las dos que faltan completan la localía.
    await registerPayments(
      ctx.recep,
      {
        tournamentEntryId: loc.id,
        parts: [
          { amount: share, method: "EFECTIVO" },
          { amount: left - share, method: "MERCADOPAGO" },
        ],
      },
      opts,
    );
    expect((await listBookingEntries(ctx.recep, e.id))[0].paid).toBe(loc.due);
  });
});

describe("resultado del partido de torneo mensual", () => {
  it("se carga, se corrige y se borra; sólo los partidos de torneo lo tienen; no pisa las notas", async () => {
    const m = await createTournamentMatch(
      ctx.recep,
      {
        format: "MENSUAL",
        tournamentName: "Mensual Resultado",
        courtId: ctx.courts[0].id,
        courtCount: 1,
        date: "2026-12-05",
        startMin: 600,
        endMin: 690,
      },
      opts,
    );
    await updateBooking(ctx.recep, { id: m.id, notes: "nota previa" });
    await updateBooking(ctx.recep, { id: m.id, result: " Gómez 6/4 6/4 " });
    expect(await db.booking.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({
      result: "Gómez 6/4 6/4",
      notes: "nota previa",
    });
    await updateBooking(ctx.recep, { id: m.id, result: "Gómez 6/4 3/6 6/2" });
    expect((await getBooking(ctx.recep, m.id)).result).toBe("Gómez 6/4 3/6 6/2");
    await updateBooking(ctx.recep, { id: m.id, result: "" });
    expect((await getBooking(ctx.recep, m.id)).result).toBeNull();
    const dia = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[1].id,
        date: "2026-12-05",
        startMin: 600,
        endMin: 660,
        type: "DIA",
      },
      opts,
    );
    await expect(updateBooking(ctx.recep, { id: dia.id, result: "x" })).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });
});

describe("cambiar el torneo de un partido mensual", () => {
  it("la coordinadora lo pasa a otro torneo mensual (amplía sus fechas); recepción no puede", async () => {
    const m = await match({ tournamentName: "Mensual Origen", date: "2026-11-26" });
    const other = await match({ tournamentName: "Mensual Destino", date: "2026-11-27" });
    const e = await err(
      changeMatchTournament(ctx.recep, { bookingId: m.id, tournamentName: "Mensual Destino" }),
    );
    expect(e.code).toBe("FORBIDDEN");
    const r = await changeMatchTournament(ctx.coord, {
      bookingId: m.id,
      tournamentName: " mensual  destino ",
    });
    expect(r.tournamentId).toBe(other.tournamentId);
    expect((await db.booking.findUniqueOrThrow({ where: { id: m.id } })).tournamentId).toBe(
      other.tournamentId,
    );
    const t = await db.tournament.findUniqueOrThrow({ where: { id: other.tournamentId! } });
    expect(t).toMatchObject({ startDate: "2026-11-26", endDate: "2026-11-27" });
    expect(
      (
        await err(
          changeMatchTournament(ctx.coord, { bookingId: m.id, tournamentName: "No Existe" }),
        )
      ).code,
    ).toBe("VALIDATION");
  });
});
