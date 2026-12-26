import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { cancelBooking, listDay } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { importLigaTeams, previewLigaImport } from "@/server/liga-import";
import { convertMatchesToLiga, previewLigaConversion } from "@/server/liga-convert";
import { clientBalance, registerPayment, registerPayments } from "@/server/payments";
import { getTariffs, saveTariffs } from "@/server/settings";
import {
  addTeam,
  createTournament,
  createTournamentMatch,
  getTournament,
  listBookingEntries,
  listTeamsByTournamentName,
  removeTeam,
} from "@/server/tournaments";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-12-12T15:00:00Z");
const opts = { now: NOW };
const AFTER = { now: new Date("2027-04-01T15:00:00Z") };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let seq = 0;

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

const liga = async (name = `Liga de Verano ${++seq}`) =>
  createTournament(ctx.coord, {
    name,
    kind: "EQUIPOS",
    format: "EQUIPOS",
    liga: true,
    startDate: "2026-12-09",
    endDate: "2027-02-28",
  });

const client = async (name: string) => (await createClient(ctx.recep, { name })).id;

const team = (tournamentId: string, name: string, captainId: string, category = "Damas A") =>
  addTeam(ctx.coord, { tournamentId, name, category, captainId, teamSize: 6 });

describe("liga por equipos", () => {
  it("tarifas por defecto: 90.000 por equipo y por partido, 120.000 de inscripción", async () => {
    expect(await getTariffs()).toMatchObject({ ligaPartido: 90000, ligaInscripcion: 120000 });
  });

  it("se crea desde Torneos (coordinadora); el nombre no se repite y sólo la liga es EQUIPOS", async () => {
    const t = await liga("Liga Única");
    expect(t).toMatchObject({ format: "EQUIPOS", kind: "EQUIPOS", liga: true, master: false });
    expect((await err(liga("liga  unica"))).code).toBe("VALIDATION");
    expect((await err(createTournament(ctx.recep, { name: "x" }))).code).toBe("FORBIDDEN");
    const base = { name: "Otro", kind: "EQUIPOS", startDate: "2026-12-09", endDate: "2026-12-10" };
    // Torneo por equipos común: se arma desde la planilla, no desde acá.
    expect((await err(createTournament(ctx.coord, { ...base, format: "EQUIPOS" }))).code).toBe(
      "VALIDATION",
    );
    expect(
      (await err(createTournament(ctx.coord, { ...base, format: "MENSUAL", liga: true }))).code,
    ).toBe("VALIDATION");
  });

  it("al cargar un equipo queda su inscripción (una sola vez) como deuda del capitán", async () => {
    const t = await liga();
    const cap = await client("Capitana Inscripción");
    const tm = await team(t.id, "Voleadoras", cap);
    const entries = await db.tournamentEntry.findMany({ where: { teamId: tm.id } });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ fee: 120000, bookingId: null, category: "Voleadoras" });
    // Se debe desde que se anota, aunque la liga no haya empezado.
    const bal = await clientBalance(ctx.recep, cap, { now: new Date("2026-12-01T15:00:00Z") });
    expect(bal.debt).toBe(120000);
    expect(bal.items[0].type).toBe(`INSCRIPCION:${t.name} · Voleadoras`);
    // Se cobra en partes.
    await registerPayment(
      ctx.recep,
      { tournamentEntryId: entries[0].id, amount: 50000, method: "EFECTIVO" },
      opts,
    );
    expect((await clientBalance(ctx.recep, cap, opts)).debt).toBe(70000);
    // Con pagos el equipo no se quita.
    expect((await err(removeTeam(ctx.coord, tm.id))).code).toBe("VALIDATION");
  });

  it("un equipo sin pagos ni partidos se quita junto con su inscripción", async () => {
    const t = await liga();
    const cap = await client("Capitana Baja");
    const tm = await team(t.id, "Se Van", cap);
    await removeTeam(ctx.coord, tm.id);
    expect(await db.tournamentTeam.findUnique({ where: { id: tm.id } })).toBeNull();
    expect(await db.tournamentEntry.count({ where: { tournamentId: t.id } })).toBe(0);
    expect((await clientBalance(ctx.recep, cap, opts)).debt).toBe(0);
  });

  it("el partido lo pagan los dos equipos: una deuda por capitán, cobrable desde la planilla", async () => {
    const t = await liga();
    const capL = await client("Capitana Local");
    const capV = await client("Capitana Visitante");
    const local = await team(t.id, "Punto Final", capL);
    const visit = await team(t.id, "Saque y Red", capV);
    const base = {
      format: "EQUIPOS",
      tournamentName: t.name,
      teamName: "punto final",
      courtId: ctx.courts[0].id,
      courtCount: 3,
      date: "2026-12-13",
      startMin: 16 * 60,
      endMin: 18 * 60,
    };
    // Hace falta el visitante, que exista y que no sea el mismo equipo.
    expect((await err(createTournamentMatch(ctx.recep, base, opts))).message).toMatch(
      /dos equipos/,
    );
    for (const awayTeamName of ["No Existe", "Punto Final"])
      expect(
        (await err(createTournamentMatch(ctx.recep, { ...base, awayTeamName }, opts))).code,
      ).toBe("VALIDATION");
    expect(
      (
        await err(
          createTournamentMatch(
            ctx.recep,
            { ...base, teamName: "Equipo Nuevo", captainId: capL, teamSize: 6, awayTeamName: "x" },
            opts,
          ),
        )
      ).message,
    ).toMatch(/cargalo primero/);
    expect(await db.booking.count({ where: { tournamentId: t.id } })).toBe(0);

    const m = await createTournamentMatch(
      ctx.recep,
      { ...base, awayTeamName: "Saque y Red" },
      opts,
    );
    expect(m.bookingIds).toHaveLength(3);
    expect(m).toMatchObject({
      teamId: local.id,
      awayTeamId: visit.id,
      players: null,
      label: "Damas A",
    });
    const matchEntries = await db.tournamentEntry.findMany({
      where: { tournamentId: t.id, bookingId: { not: null } },
      orderBy: { createdAt: "asc" },
    });
    expect(matchEntries.map((e) => [e.teamId, e.fee, e.bookingId])).toEqual([
      [local.id, 90000, m.id],
      [visit.id, 90000, m.id],
    ]);
    // En la planilla: los dos equipos y los dos capitanes como clientes, sin club rival.
    expect((await listDay(ctx.recep, "2026-12-13")).find((b) => b.id === m.id)).toMatchObject({
      tournamentLiga: true,
      teamName: "Punto Final",
      awayTeamName: "Saque y Red",
      clientName: "Capitana Local",
      awayCaptainName: "Capitana Visitante",
      players: null,
    });
    // Cada capitana debe inscripción + partido.
    for (const cap of [capL, capV]) {
      const bal = await clientBalance(ctx.recep, cap, AFTER);
      expect(bal.debt).toBe(120000 + 90000);
      expect(bal.items.map((i) => i.type.split(":")[0]).sort()).toEqual(["INSCRIPCION", "PARTIDO"]);
    }
    // Desde cualquier bloque del encuentro se ven los dos partidos a cobrar, en 6 partes.
    for (const id of m.bookingIds) {
      const list = await listBookingEntries(ctx.recep, id);
      expect(list.map((e) => [e.kind, e.due, e.paid, e.teamSize])).toEqual([
        ["PARTIDO", 90000, 0, 6],
        ["PARTIDO", 90000, 0, 6],
      ]);
    }
    const [, visitEntry] = matchEntries;
    await registerPayments(
      ctx.recep,
      {
        tournamentEntryId: visitEntry.id,
        parts: Array.from({ length: 6 }, () => ({ amount: 15000, method: "EFECTIVO" })),
      },
      opts,
    );
    expect((await clientBalance(ctx.recep, capV, AFTER)).debt).toBe(120000);
    expect((await clientBalance(ctx.recep, capL, AFTER)).debt).toBe(210000);
    const detail = await getTournament(ctx.recep, t.id);
    expect(detail.entries.find((e) => e.id === visitEntry.id)).toMatchObject({
      paid: 90000,
      status: "PAGADO",
      bookingId: m.id,
    });
    // La planilla sabe que el torneo es una liga.
    expect((await listTeamsByTournamentName(ctx.recep, t.name)).every((x) => x.liga)).toBe(true);
    // Con partido cargado el equipo no se quita.
    expect((await err(removeTeam(ctx.coord, local.id))).code).toBe("VALIDATION");

    // Partido cancelado: ninguno de los dos lo debe (lo cobrado queda a favor); la inscripción sigue.
    for (const id of m.bookingIds) await cancelBooking(ctx.admin, { id });
    expect((await clientBalance(ctx.recep, capL, AFTER)).debt).toBe(120000);
    const v = await clientBalance(ctx.recep, capV, AFTER);
    expect([v.debt, v.credit]).toEqual([120000, 90000]);
    expect(await listBookingEntries(ctx.recep, m.id)).toEqual([]);
  });
});

describe("pasar a la liga los partidos de otros torneos por equipos", () => {
  it("de hoy en adelante: sugiere los equipos, mueve el encuentro y cobra a los dos (la localía paga se conserva)", async () => {
    const t = await liga();
    const capL = await client("Conv Local");
    const capV = await client("Conv Visitante");
    const viejo = await client("Conv Capitán Viejo");
    const local = await team(t.id, "Las Voladoras", capL);
    const visit = await team(t.id, "Las Rivales", capV);
    const old = (over: Record<string, unknown>) =>
      createTournamentMatch(
        ctx.recep,
        {
          format: "EQUIPOS",
          tournamentName: "Liga vieja conv",
          teamName: "las voladoras",
          captainId: viejo,
          teamSize: 6,
          players: "vs Las Rivales",
          courtId: ctx.courts[0].id,
          courtCount: 3,
          startMin: 600,
          endMin: 720,
          ...over,
        },
        { now: new Date("2026-12-01T15:00:00Z") },
      );
    await saveTariffs(ctx.admin, { ...(await getTariffs()), equipos6: 40000 });
    const past = await old({ date: "2026-12-06" });
    const next = await old({ date: "2026-12-20" });
    const sinRival = await old({ date: "2026-12-27", players: "vs Club de Afuera" });
    // La localía del partido futuro ya tenía un pago.
    const localia = (await db.tournamentEntry.findFirst({ where: { bookingId: next.id } }))!;
    await registerPayment(
      ctx.recep,
      { tournamentEntryId: localia.id, amount: 20000, method: "EFECTIVO" },
      opts,
    );

    expect((await err(previewLigaConversion(ctx.recep, t.id, opts))).code).toBe("FORBIDDEN");
    const p = await previewLigaConversion(ctx.coord, t.id, opts);
    const mine = p.matches.filter((m) => m.tournamentName === "Liga vieja conv");
    expect(p.fee).toBe(90000);
    expect(mine.map((m) => [m.bookingId, m.date, m.courts.length, m.homeId, m.awayId])).toEqual([
      [next.id, "2026-12-20", 3, local.id, visit.id],
      [sinRival.id, "2026-12-27", 3, local.id, null],
    ]);

    const bad = (matches: unknown) =>
      err(convertMatchesToLiga(ctx.coord, { tournamentId: t.id, matches }, opts));
    // El pasado no se toca; los equipos tienen que ser dos, distintos y de la liga.
    for (const m of [
      { bookingId: past.id, homeTeamId: local.id, awayTeamId: visit.id },
      { bookingId: next.id, homeTeamId: local.id, awayTeamId: local.id },
      { bookingId: next.id, homeTeamId: local.id, awayTeamId: "otro" },
    ])
      expect((await bad([m])).code).toBe("VALIDATION");

    const r = await convertMatchesToLiga(
      ctx.coord,
      {
        tournamentId: t.id,
        matches: [{ bookingId: next.id, homeTeamId: local.id, awayTeamId: visit.id }],
      },
      opts,
    );
    expect(r).toEqual({ converted: 1 });
    const blocks = await db.booking.findMany({ where: { id: { in: next.bookingIds } } });
    for (const b of blocks)
      expect(b).toMatchObject({
        tournamentId: t.id,
        teamId: local.id,
        awayTeamId: visit.id,
        clientId: capL,
        players: null,
        label: "Damas A",
      });
    // La localía vieja es ahora el partido del local (con su pago) y el visitante tiene el suyo.
    expect(
      (await listBookingEntries(ctx.recep, next.id)).map((e) => [e.kind, e.due, e.paid]),
    ).toEqual([
      ["PARTIDO", 90000, 20000],
      ["PARTIDO", 90000, 0],
    ]);
    expect(await db.tournamentEntry.findUnique({ where: { id: localia.id } })).toMatchObject({
      tournamentId: t.id,
      teamId: local.id,
      fee: 90000,
    });
    expect((await clientBalance(ctx.recep, capL, AFTER)).debt).toBe(120000 + 70000);
    expect((await clientBalance(ctx.recep, capV, AFTER)).debt).toBe(120000 + 90000);
    // El capitán viejo ya no debe ese partido (sí los que no se pasaron) y los otros siguen donde estaban.
    expect((await clientBalance(ctx.recep, viejo, AFTER)).items).toHaveLength(2);
    expect((await db.booking.findUniqueOrThrow({ where: { id: past.id } })).tournamentId).toBe(
      past.tournamentId,
    );
    // Ya pasado, no vuelve a aparecer ni se puede pasar de nuevo.
    const again = await previewLigaConversion(ctx.coord, t.id, opts);
    expect(again.matches.map((m) => m.bookingId)).not.toContain(next.id);
    expect(
      (await bad([{ bookingId: next.id, homeTeamId: local.id, awayTeamId: visit.id }])).code,
    ).toBe("VALIDATION");
  });
});

// ------------------------------------------------------------------ importación desde la web

const ED = "11111111-1111-4111-8111-111111111111";
const ED_OLD = "22222222-2222-4222-8222-222222222222";
const CA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const webTeam = (id: string, category_id: string, name: string, captain_name: string | null) => ({
  id,
  category_id,
  name,
  captain_name,
  active: true,
});
let webTeams: Record<string, unknown>[] = [];
let calls: string[] = [];
// Los tests del archivo comparten la base: cada uno usa capitanes con un apellido propio.
let n = 0;

describe("importar los equipos de la liga desde la web", () => {
  beforeEach(() => {
    calls = [];
    n++;
    webTeams = [
      webTeam("w1", CA, "BOLA CORTA", `Mansilla${n} Rosa Elena`),
      webTeam("w2", CA, "SAQUE Y RED", `Beltran${n} Lorena`),
      webTeam("w3", CB, "DROP SHOT B", `BELTRAN${n}  LORENA`),
      webTeam("w4", CB, "PUNTO MIXTO", null),
      webTeam("w5", CB, "", "Sin Nombre De Equipo"),
    ];
    vi.stubEnv("WEB_SUPABASE_URL", "https://web.example.test");
    vi.stubEnv("WEB_SUPABASE_ANON_KEY", "anon");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        calls.push(url);
        const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
        if (url.includes("/rest/v1/tournaments"))
          return json([
            {
              id: ED_OLD,
              slug: "liga-invierno-2026",
              name: "Liga de Invierno 2026",
              status: "finished",
            },
            {
              id: ED,
              slug: "liga-verano-2026-2027",
              name: "Liga de Verano 26/27",
              status: "active",
            },
          ]);
        if (url.includes("/rest/v1/categories"))
          return json([
            { id: CA, name: "Damas A", sort_order: 0 },
            { id: CB, name: "Mixto B", sort_order: 1 },
          ]);
        if (url.includes("/rest/v1/teams")) return json(webTeams);
        return new Response("nope", { status: 404 });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("vista previa: edición en juego por defecto, capitán por nombre (único, nuevo o a elegir)", async () => {
    const t = await liga();
    const mansilla = await client(`Rosa Elena Mansilla${n}`);
    const p = await previewLigaImport(ctx.coord, { tournamentId: t.id });
    expect(p.editionId).toBe(ED);
    expect(p.editions.map((e) => e.slug)).toEqual(["liga-invierno-2026", "liga-verano-2026-2027"]);
    expect(calls.find((u) => u.includes("/categories"))).toContain(`tournament_id=eq.${ED}`);
    expect(calls.find((u) => u.includes("/teams"))).toContain("active=eq.true");
    expect(p.summary).toEqual({ nuevos: 3, importados: 0, existentes: 0, sinCapitan: 1 });
    expect(p.skipped).toBe(1); // el equipo sin nombre
    expect(p.inscription).toBe(120000);
    expect(p.rows.map((r) => [r.name, r.category, r.status])).toEqual([
      ["BOLA CORTA", "Damas A", "NUEVO"],
      ["SAQUE Y RED", "Damas A", "NUEVO"],
      ["DROP SHOT B", "Mixto B", "NUEVO"],
      ["PUNTO MIXTO", "Mixto B", "SIN_CAPITAN"],
    ]);
    expect(p.captains.map((c) => [c.name, c.teams, c.clientId, c.create])).toEqual([
      [`Mansilla${n} Rosa Elena`, ["BOLA CORTA"], mansilla, false],
      [`Beltran${n} Lorena`, ["SAQUE Y RED", "DROP SHOT B"], null, true],
      [null, ["PUNTO MIXTO"], null, false],
    ]);
    // Nada se escribió.
    expect(await db.tournamentTeam.count({ where: { tournamentId: t.id } })).toBe(0);
    // Sólo ADMIN y coordinadora; sólo en una liga.
    expect((await err(previewLigaImport(ctx.recep, { tournamentId: t.id }))).code).toBe(
      "FORBIDDEN",
    );
    const mensual = await createTournament(ctx.coord, {
      name: `Mensual liga ${++seq}`,
      kind: "SINGLE",
      format: "MENSUAL",
      startDate: "2026-12-01",
      endDate: "2026-12-10",
    });
    expect((await err(previewLigaImport(ctx.coord, { tournamentId: mensual.id }))).code).toBe(
      "VALIDATION",
    );
  });

  it("importa los equipos con categoría, capitán e inscripción; es repetible y completa lo que faltaba", async () => {
    const t = await liga();
    const r = await importLigaTeams(ctx.coord, {
      tournamentId: t.id,
      editionId: ED,
      resolutions: [],
    });
    expect(r).toEqual({
      imported: 3,
      createdClients: 2,
      alreadyImported: 0,
      existing: 0,
      withoutCaptain: 1,
    });
    const teams = await db.tournamentTeam.findMany({
      where: { tournamentId: t.id },
      include: { captain: true, entries: true },
      orderBy: { name: "asc" },
    });
    expect(
      teams.map((x) => [x.name, x.category, x.captain.name, x.teamSize, x.externalId]),
    ).toEqual([
      ["BOLA CORTA", "Damas A", `Mansilla${n} Rosa Elena`, 6, "w1"],
      ["DROP SHOT B", "Mixto B", `Beltran${n} Lorena`, 6, "w3"],
      ["SAQUE Y RED", "Damas A", `Beltran${n} Lorena`, 6, "w2"],
    ]);
    // La misma capitana en dos equipos es un solo cliente, con las dos inscripciones como deuda.
    expect(teams[1].captainId).toBe(teams[2].captainId);
    for (const x of teams)
      expect(x.entries.map((e) => [e.fee, e.bookingId])).toEqual([[120000, null]]);
    expect((await clientBalance(ctx.recep, teams[1].captainId, opts)).debt).toBe(240000);

    // Segunda vez: nada nuevo. Después se elige el capitán del que faltaba y aparece un equipo más.
    const again = { tournamentId: t.id, editionId: ED, resolutions: [] };
    expect(await importLigaTeams(ctx.coord, again)).toMatchObject({
      imported: 0,
      createdClients: 0,
      alreadyImported: 3,
      withoutCaptain: 1,
    });
    const cap = await client("Capitán Elegido");
    webTeams.push(webTeam("w6", CA, "VOLEADORAS", `Zamora${n} Carolina`));
    const r2 = await importLigaTeams(ctx.coord, {
      ...again,
      resolutions: [{ key: "t:w4", clientId: cap }],
    });
    expect(r2).toMatchObject({ imported: 2, createdClients: 1, alreadyImported: 3 });
    const mixto = await db.tournamentTeam.findFirst({
      where: { tournamentId: t.id, externalId: "w4" },
    });
    expect(mixto).toMatchObject({ name: "PUNTO MIXTO", captainId: cap });
    expect(await db.tournamentTeam.count({ where: { tournamentId: t.id } })).toBe(5);
    const log = await db.auditLog.findMany({
      where: { action: "TOURNAMENT_WEB_IMPORT", entityId: t.id },
    });
    expect(log).toHaveLength(2);
  });

  it("un equipo ya cargado a mano no se duplica; varios clientes con el nombre del capitán piden elegir", async () => {
    const t = await liga();
    await team(t.id, "Bola Corta", await client("Otra Capitana"));
    const a = await client(`Lorena Beltran${n}`);
    await client(`Beltrán${n} Lorena`);
    const p = await previewLigaImport(ctx.coord, { tournamentId: t.id, editionId: ED });
    expect(p.summary).toEqual({ nuevos: 0, importados: 0, existentes: 1, sinCapitan: 3 });
    expect(p.captains.map((c) => c.create)).toEqual([false, false]);
    expect(p.captains.find((c) => c.name === `Beltran${n} Lorena`)!.matches).toHaveLength(2);
    const key = p.captains.find((c) => c.name === `Beltran${n} Lorena`)!.key;
    const r = await importLigaTeams(ctx.coord, {
      tournamentId: t.id,
      editionId: ED,
      resolutions: [{ key, clientId: a }],
    });
    expect(r).toMatchObject({ imported: 2, createdClients: 0, existing: 1, withoutCaptain: 1 });
    expect(await db.tournamentTeam.count({ where: { tournamentId: t.id, captainId: a } })).toBe(2);
    // Un cliente elegido que no existe se rechaza.
    expect(
      (
        await err(
          importLigaTeams(ctx.coord, {
            tournamentId: t.id,
            editionId: ED,
            resolutions: [{ key: "t:w4", clientId: "no-existe" }],
          }),
        )
      ).code,
    ).toBe("VALIDATION");
  });
});
