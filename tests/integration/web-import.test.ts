import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createClient } from "@/server/clients";
import {
  changeMatchTournament,
  createTournament,
  createTournamentMatch,
  enrollPair,
  enrollSingles,
  removeEntry,
  setTournamentStatus,
  updateTournament,
  waiveEntryFee,
} from "@/server/tournaments";
import { getTariffs, saveTariffs } from "@/server/settings";
import { MASTER_COLOR } from "@/domain/types";
import { importFromWeb, previewWebImport } from "@/server/web-import";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let seq = 0;

beforeAll(async () => {
  ctx = await seedTestDb();
  // Precios Master distintos de los del mensual (41.000 / 29.000 por defecto): así se prueba el Master.
  await saveTariffs(ctx.admin, {
    ...(await getTariffs()),
    masterSingle: 50000,
    masterDoble: 38000,
  });
});

const C1 = "00000000-0000-4000-8000-000000000001";
const C2 = "00000000-0000-4000-8000-000000000002";
const C3 = "00000000-0000-4000-8000-000000000003";

const EDITION = {
  id: "ed26",
  slug: "final-master-2026",
  name: "Final Master",
  year: 2026,
  status: "open",
};
const CATS: Record<string, unknown>[] = [
  {
    id: C1,
    edition_id: "ed26",
    name: "Single Caballeros Primera",
    slug: "cab-primera",
    type: "single",
    display_order: 1,
    is_active: true,
  },
  {
    id: C2,
    edition_id: "ed26",
    name: "Single Caballeros +50",
    slug: "cab-50",
    type: "single",
    display_order: 2,
    is_active: true,
  },
  {
    id: C3,
    edition_id: "ed26",
    name: "Doble Mixto Intermedia",
    slug: "mixto-intermedia-dobles",
    type: "double",
    display_order: 3,
    is_active: true,
  },
];
const part = (
  id: string,
  category_id: string,
  name: string,
  p1: string | null,
  p2: string | null = null,
) => ({
  id,
  category_id,
  name,
  is_active: true,
  player_id: p1 ? `w-${p1}` : null,
  player_2_id: p2 ? `w-${p2}` : null,
  p1: p1 ? { display_name: p1 } : null,
  p2: p2 ? { display_name: p2 } : null,
});

let participants: Record<string, unknown>[] = [];
let catsBody: unknown = null; // si no es null, la web devuelve esto en vez de las categorías
let calls: string[] = [];

function mockWeb() {
  vi.stubEnv("WEB_SUPABASE_URL", "https://web.example.test");
  vi.stubEnv("WEB_SUPABASE_ANON_KEY", "anon");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (url.includes("/mid_master_editions")) return json([EDITION]);
      if (url.includes("/mid_master_categories")) return json(catsBody ?? CATS);
      if (url.includes("/mid_master_participants")) return json(participants);
      return new Response("nope", { status: 404 });
    }),
  );
}

beforeEach(() => {
  calls = [];
  catsBody = null;
  participants = [
    part("pa", C1, "CASAL MARTIN", "CASAL MARTIN"),
    // Mismo jugador de la web (mismo player_id) en otra categoría, con el nombre escrito distinto.
    { ...part("pb", C2, "Casal Martin", "Casal Martin"), player_id: "w-CASAL MARTIN" },
    part("pc", C1, "Gómez Ana", "Gómez Ana"),
    part("pd", C3, "Ruiz Beto / Soto Carla", "Ruiz Beto", "Soto Carla"),
  ];
  mockWeb();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const master = async () =>
  (
    await createTournament(ctx.coord, {
      name: `Final Master ${++seq}`,
      kind: "SINGLE",
      format: "MENSUAL",
      master: true,
      startDate: "2026-12-01",
      endDate: "2026-12-10",
    })
  ).id;

async function err(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("se esperaba un error");
}

describe("importar el Final Master desde la web", () => {
  it("vista previa: cruza por nombre sin importar el orden y no escribe nada", async () => {
    const martin = (await createClient(ctx.recep, { name: "Martin Casal" })).id;
    const t = await master();
    const before = await db.client.count();
    const p = await previewWebImport(ctx.coord, { tournamentId: t });
    expect(p.editionId).toBe("ed26");
    expect(p.summary).toMatchObject({ nuevas: 4, importadas: 0 });
    const casal = p.players.find((x) => x.name === "CASAL MARTIN")!;
    expect(casal.suggestedClientId).toBe(martin);
    expect(casal.categories).toEqual(["Single Caballeros Primera", "Single Caballeros +50"]);
    expect(p.players.find((x) => x.name === "Gómez Ana")!.suggestedClientId).toBeNull();
    expect(await db.client.count()).toBe(before);
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(0);
    expect(calls.every((u) => u.startsWith("https://web.example.test/rest/v1/"))).toBe(true);
  });

  it("importa con precio Master, descuento en la segunda single y parejas; repetirlo no duplica", async () => {
    const martin = (await createClient(ctx.recep, { name: "Martin Casal" })).id;
    const t = await master();
    const resolutions = [
      { key: "p:w-CASAL MARTIN", clientId: martin },
      { key: "p:w-Gómez Ana", create: true as const },
      { key: "p:w-Ruiz Beto", create: true as const },
      { key: "p:w-Soto Carla", create: true as const },
    ];
    const r = await importFromWeb(ctx.coord, { tournamentId: t, editionId: "ed26", resolutions });
    expect(r).toMatchObject({ imported: 5, createdClients: 3, alreadyImported: 0 });
    const rows = await db.tournamentEntry.findMany({
      where: { tournamentId: t },
      orderBy: { createdAt: "asc" },
    });
    expect(
      rows.map((e) => [e.category, e.modality, e.level, e.fee, e.discountPct, e.externalId]),
    ).toEqual([
      ["Single Caballeros Primera", "SINGLE", null, 50000, 0, "pa"],
      ["Single Caballeros Primera", "SINGLE", null, 50000, 0, "pc"],
      ["Single Caballeros +50", "SINGLE", null, 40000, 20, "pb"],
      ["Doble Mixto Intermedia", "DOBLE_MIXTO", null, 38000, 0, "pd:1"],
      ["Doble Mixto Intermedia", "DOBLE_MIXTO", null, 38000, 0, "pd:2"],
    ]);
    const pair = rows.filter((e) => e.modality === "DOBLE_MIXTO");
    expect(pair[0].pairId).toBeTruthy();
    expect(pair[0].pairId).toBe(pair[1].pairId);
    const created = await db.client.findMany({
      where: { name: { in: ["Gómez Ana", "Ruiz Beto", "Soto Carla"] } },
    });
    expect(created).toHaveLength(3);
    expect(created.every((c) => c.phone === null)).toBe(true);
    expect(
      await db.auditLog.count({
        where: { entity: "Tournament", entityId: t, action: "TOURNAMENT_WEB_IMPORT" },
      }),
    ).toBe(1);
    expect(
      await db.auditLog.count({
        where: { action: "ENTRY_ADD", entityId: { in: rows.map((e) => e.id) } },
      }),
    ).toBe(5);

    // Repetir: nada nuevo; la vista previa lo marca como ya importado.
    const again = await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [],
    });
    expect(again).toMatchObject({ imported: 0, createdClients: 0, alreadyImported: 4 });
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(5);
    expect((await previewWebImport(ctx.coord, { tournamentId: t })).summary).toMatchObject({
      nuevas: 0,
      importadas: 4,
    });

    // Una inscripción nueva en la web se suma sola; el resto se saltea.
    participants.push(part("pe", C2, "Gómez Ana", "Gómez Ana"));
    const gomez = created.find((c) => c.name === "Gómez Ana")!.id;
    const next = await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [{ key: "p:w-Gómez Ana", clientId: gomez }],
    });
    expect(next).toMatchObject({ imported: 1, alreadyImported: 4 });
    const pe = await db.tournamentEntry.findFirstOrThrow({
      where: { tournamentId: t, externalId: "pe" },
    });
    expect(pe).toMatchObject({ fee: 40000, discountPct: 20 }); // ya tenía una single en el torneo
  });

  it("exige resolver a todos los jugadores y no deja nada a medias", async () => {
    const t = await master();
    // Nombres que ningún test anterior creó como cliente: no hay sugerencia automática.
    participants = [
      part("n1", C1, "Nuevo Uno", "Nuevo Uno"),
      part("n2", C1, "Nuevo Dos", "Nuevo Dos"),
    ];
    const e = await err(
      importFromWeb(ctx.coord, {
        tournamentId: t,
        editionId: "ed26",
        resolutions: [{ key: "p:w-Nuevo Uno", create: true }],
      }),
    );
    expect(e.message).toMatch(/Falta resolver/);
    expect(e.code).toBe("VALIDATION");
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(0);
  });

  it("las inscripciones importadas se bonifican y se borran como las demás", async () => {
    const t = await master();
    await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: ["CASAL MARTIN", "Gómez Ana", "Ruiz Beto", "Soto Carla"].map((n) => ({
        key: `p:w-${n}`,
        create: true as const,
      })),
    });
    // «Casal» está en dos categorías con la misma clave web: un solo cliente.
    expect(await db.client.count({ where: { name: "Casal Martin" } })).toBe(1);
    const segunda = await db.tournamentEntry.findFirstOrThrow({
      where: { tournamentId: t, externalId: "pb" },
    });
    expect(segunda.fee).toBe(40000);
    // Bonificar una importada: queda cobrada con un pago de $0 y sin deuda.
    const gomez = await db.tournamentEntry.findFirstOrThrow({
      where: { tournamentId: t, externalId: "pc" },
    });
    const w = await waiveEntryFee(ctx.coord, gomez.id);
    expect(w.waived).toBe(50000);
    expect((await db.tournamentEntry.findUniqueOrThrow({ where: { id: gomez.id } })).fee).toBe(0);
    expect(await db.payment.count({ where: { tournamentEntryId: gomez.id, amount: 0 } })).toBe(1);
    // Quitar la primera single de Casal: la que queda vuelve al precio de lista.
    const primera = await db.tournamentEntry.findFirstOrThrow({
      where: { tournamentId: t, externalId: "pa" },
    });
    await removeEntry(ctx.coord, primera.id);
    expect((await db.tournamentEntry.findUniqueOrThrow({ where: { id: segunda.id } })).fee).toBe(
      50000,
    );
    // La pareja se quita entera.
    const d1 = await db.tournamentEntry.findFirstOrThrow({
      where: { tournamentId: t, externalId: "pd:1" },
    });
    await removeEntry(ctx.coord, d1.id);
    expect(
      await db.tournamentEntry.count({ where: { tournamentId: t, modality: "DOBLE_MIXTO" } }),
    ).toBe(0);
  });

  it("la sugerencia automática manda también al confirmar: una fila ya anotada no exige resolver", async () => {
    const ana = (await createClient(ctx.recep, { name: "Noelia Quintana" })).id;
    const t = await master();
    participants = [part("pc", C1, "Quintana Noelia", "Quintana Noelia")];
    await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [{ key: "p:w-Quintana Noelia", clientId: ana }],
    });
    // Otro participante de la web (otro id, y ya no está el anterior: no hay homónimo) con ese nombre:
    // la sugerencia única lo cruza con Noelia, que ya está en esa categoría -> DUPLICADA en la
    // vista previa y también al confirmar sin resoluciones.
    participants = [
      { ...part("ph", C1, "Quintana Noelia", "Quintana Noelia"), player_id: "w-otra" },
    ];
    const p = await previewWebImport(ctx.coord, { tournamentId: t });
    expect(p.summary).toMatchObject({ nuevas: 0, duplicadas: 1, importadas: 0 });
    const r = await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [],
    });
    expect(r).toMatchObject({ imported: 0, duplicates: 1, alreadyImported: 0 });
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(1);
  });

  it("dos jugadores de la web que resuelven al mismo cliente comparten descuento y duplicado", async () => {
    const ana = (await createClient(ctx.recep, { name: "Ana Pérez" })).id;
    const t = await master();
    participants = [
      { ...part("x1", C1, "Pérez Ana", "Pérez Ana"), player_id: "w-X" },
      { ...part("x2", C2, "Ana Pérez", "Ana Pérez"), player_id: "w-Y" },
      { ...part("x3", C1, "Ana Pérez", "Ana Pérez"), player_id: "w-Y" },
    ];
    const resolutions = [
      { key: "p:w-X", clientId: ana },
      { key: "p:w-Y", clientId: ana },
    ];
    const r = await importFromWeb(ctx.coord, { tournamentId: t, editionId: "ed26", resolutions });
    expect(r).toMatchObject({ imported: 2, duplicates: 1 });
    const rows = await db.tournamentEntry.findMany({
      where: { tournamentId: t },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((e) => [e.externalId, e.fee, e.discountPct])).toEqual([
      ["x1", 50000, 0],
      ["x2", 40000, 20],
    ]);
  });

  it("homónimos de la web con otro id son dos clientes y la vista previa lo avisa", async () => {
    const t = await master();
    participants = [
      { ...part("h1", C1, "Luis Paz", "Luis Paz"), player_id: "w-1" },
      { ...part("h2", C1, "Paz Luis", "Paz Luis"), player_id: "w-2" },
      part("h3", C1, "Solo Uno", "Solo Uno"),
    ];
    const p = await previewWebImport(ctx.coord, { tournamentId: t });
    expect(
      p.players
        .filter((x) => x.homonym)
        .map((x) => x.key)
        .sort(),
    ).toEqual(["p:w-1", "p:w-2"]);
    const r = await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: ["p:w-1", "p:w-2", "p:w-Solo Uno"].map((key) => ({
        key,
        create: true as const,
      })),
    });
    expect(r).toMatchObject({ imported: 3, createdClients: 3 });
    const luis = await db.tournamentEntry.findMany({
      where: { tournamentId: t, name: { in: ["Luis Paz", "Paz Luis"] } },
    });
    expect(new Set(luis.map((e) => e.clientIds)).size).toBe(2);
  });

  it("una pareja con los dos jugadores resueltos al mismo cliente se rechaza", async () => {
    const c = (await createClient(ctx.recep, { name: "Pareja Uno" })).id;
    const t = await master();
    participants = [part("pd", C3, "Ruiz Beto / Soto Carla", "Ruiz Beto", "Soto Carla")];
    const e = await err(
      importFromWeb(ctx.coord, {
        tournamentId: t,
        editionId: "ed26",
        resolutions: [
          { key: "p:w-Ruiz Beto", clientId: c },
          { key: "p:w-Soto Carla", clientId: c },
        ],
      }),
    );
    expect(e.code).toBe("VALIDATION");
    expect(e.message).toMatch(/distintos/);
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(0);
  });

  it("M2: un homónimo web no se fusiona con el único cliente de ese nombre: hay que elegir", async () => {
    const unico = (await createClient(ctx.recep, { name: "Homonimo Unico" })).id;
    const t = await master();
    participants = [
      { ...part("m1", C1, "Homonimo Unico", "Homonimo Unico"), player_id: "w-h1" },
      { ...part("m2", C2, "Unico Homonimo", "Unico Homonimo"), player_id: "w-h2" },
    ];
    const p = await previewWebImport(ctx.coord, { tournamentId: t });
    expect(p.players.map((x) => [x.key, x.homonym, x.suggestedClientId])).toEqual([
      ["p:w-h1", true, null],
      ["p:w-h2", true, null],
    ]);
    // Sin elección explícita no se resuelve solo (misma regla en la confirmación).
    const e = await err(
      importFromWeb(ctx.coord, { tournamentId: t, editionId: "ed26", resolutions: [] }),
    );
    expect(e.message).toMatch(/Falta resolver/);
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(0);
    const r = await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [
        { key: "p:w-h1", clientId: unico },
        { key: "p:w-h2", create: true },
      ],
    });
    expect(r).toMatchObject({ imported: 2, createdClients: 1 });
  });

  it("M2: el homónimo se avisa aunque su fila ya esté importada", async () => {
    const t = await master();
    participants = [
      { ...part("o1", C1, "Omar Vega", "Omar Vega"), player_id: "w-o1" },
      { ...part("o2", C2, "Vega Omar", "Vega Omar"), player_id: "w-o2" },
    ];
    await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [
        { key: "p:w-o1", create: true },
        { key: "p:w-o2", create: true },
      ],
    });
    // Se suma una inscripción más de w-o2: aunque w-o1 ya esté importado, siguen siendo homónimos.
    participants.push({ ...part("o3", C1, "Vega Omar", "Vega Omar"), player_id: "w-o2" });
    const p = await previewWebImport(ctx.coord, { tournamentId: t });
    expect(p.summary).toMatchObject({ nuevas: 1, importadas: 2 });
    expect(p.players.map((x) => [x.key, x.homonym, x.suggestedClientId])).toEqual([
      ["p:w-o2", true, null],
    ]);
  });

  it("M1: la vista previa se recalcula con las elecciones (y lista a quien antes estaba oculto)", async () => {
    const ca = (await createClient(ctx.recep, { name: "Alfa Uno" })).id;
    const t = await master();
    // A (cliente ca) ya está anotado en la categoría de dobles.
    participants = [part("p0", C3, "Alfa Uno / Xeno Tres", "Alfa Uno", "Xeno Tres")];
    await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [
        { key: "p:w-Alfa Uno", clientId: ca },
        { key: "p:w-Xeno Tres", create: true },
      ],
    });
    participants = [
      part("s1", C1, "Alfa Uno", "Alfa Uno"),
      part("p1", C3, "Alfa Uno / Beta Dos", "Alfa Uno", "Beta Dos"),
    ];
    const sin = await previewWebImport(ctx.coord, { tournamentId: t });
    // A se sugiere ca: la pareja sale duplicada y B no se lista.
    expect(sin.summary).toMatchObject({ nuevas: 1, duplicadas: 1 });
    expect(sin.players.map((x) => x.key)).toEqual(["p:w-Alfa Uno"]);
    // El usuario pasa A a «crear»: la pareja es nueva y B aparece para resolver.
    const con = await previewWebImport(ctx.coord, {
      tournamentId: t,
      resolutions: [{ key: "p:w-Alfa Uno", create: true }],
    });
    expect(con.summary).toMatchObject({ nuevas: 2, duplicadas: 0 });
    expect(con.players.map((x) => x.key).sort()).toEqual(["p:w-Alfa Uno", "p:w-Beta Dos"]);
    // Un cliente elegido inexistente se rechaza también en la vista previa.
    expect(
      (
        await err(
          previewWebImport(ctx.coord, {
            tournamentId: t,
            resolutions: [{ key: "p:w-Alfa Uno", clientId: "no-existe" }],
          }),
        )
      ).code,
    ).toBe("VALIDATION");
    // La confirmación usa el mismo plan: sin B resuelto falta, con B resuelto importa las dos filas.
    const e = await err(
      importFromWeb(ctx.coord, {
        tournamentId: t,
        editionId: "ed26",
        resolutions: [{ key: "p:w-Alfa Uno", create: true }],
      }),
    );
    expect(e.message).toMatch(/Falta resolver/);
    const r = await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [
        { key: "p:w-Alfa Uno", create: true },
        { key: "p:w-Beta Dos", create: true },
      ],
    });
    expect(r).toMatchObject({ imported: 3, createdClients: 2 });
  });

  it("B1/B2: ids de participante con «:» o repetidos se descartan y se cuentan", async () => {
    const t = await master();
    participants = [
      part("mal:id", C1, "Mal Id", "Mal Id"),
      part("dup", C1, "Dup Uno", "Dup Uno"),
      part("dup", C1, "Dup Dos", "Dup Dos"),
      part("bien", C2, "Bien Tres", "Bien Tres"),
    ];
    const p = await previewWebImport(ctx.coord, { tournamentId: t });
    expect(p.skipped).toEqual({ editions: 0, categories: 0, participants: 2 });
    expect(p.summary).toMatchObject({ nuevas: 2 });
    // Importa sin chocar con el índice único (torneo, externalId).
    const r = await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [
        { key: "p:w-Dup Uno", create: true },
        { key: "p:w-Bien Tres", create: true },
      ],
    });
    expect(r).toMatchObject({ imported: 2, createdClients: 2 });
    const ext = await db.tournamentEntry.findMany({
      where: { tournamentId: t },
      select: { externalId: true },
    });
    expect(ext.map((e) => e.externalId).sort()).toEqual(["bien", "dup"]);
  });

  it("M3: con un torneo cancelado y otro activo del mismo nombre, los partidos van al activo", async () => {
    const nombre = `Mismo Nombre ${++seq}`;
    const mk = () =>
      createTournament(ctx.coord, {
        name: nombre,
        kind: "SINGLE",
        format: "MENSUAL",
        startDate: "2027-03-01",
        endDate: "2027-03-31",
      });
    const viejo = await mk();
    await setTournamentStatus(ctx.coord, viejo.id, "CANCELADO");
    const activo = await mk();
    const match = (over: Record<string, unknown>) =>
      createTournamentMatch(
        ctx.coord,
        {
          format: "MENSUAL",
          tournamentName: nombre,
          category: "damas +40A",
          players: "Pérez / Gómez vs Díaz / Ruiz",
          courtId: ctx.courts[0].id,
          date: "2027-03-09",
          startMin: 600,
          endMin: 690,
          ...over,
        },
        { now: new Date("2027-03-02T15:00:00Z") },
      );
    await match({});
    expect(await db.booking.count({ where: { tournamentId: activo.id } })).toBe(1);
    expect(await db.booking.count({ where: { tournamentId: viejo.id } })).toBe(0);
    // Cambiar un partido de otro torneo mensual hacia ese nombre también elige el activo.
    const otro = await createTournament(ctx.coord, {
      name: `Otro Mensual ${++seq}`,
      kind: "SINGLE",
      format: "MENSUAL",
      startDate: "2027-03-01",
      endDate: "2027-03-31",
    });
    await match({ tournamentName: otro.name, startMin: 720, endMin: 810 });
    const b = await db.booking.findFirstOrThrow({ where: { tournamentId: otro.id } });
    await changeMatchTournament(ctx.coord, { bookingId: b.id, tournamentName: nombre });
    expect(await db.booking.count({ where: { tournamentId: activo.id } })).toBe(2);
  });

  it("no cruza ni acepta clientes inactivos", async () => {
    const baja = (await createClient(ctx.recep, { name: "Zeta Inactivo" })).id;
    await db.client.update({ where: { id: baja }, data: { active: false } });
    const t = await master();
    participants = [part("pz", C1, "Inactivo Zeta", "Inactivo Zeta")];
    const p = await previewWebImport(ctx.coord, { tournamentId: t });
    expect(p.players[0].suggestedClientId).toBeNull();
    expect(p.clients.some((c) => c.id === baja)).toBe(false);
    const e = await err(
      importFromWeb(ctx.coord, {
        tournamentId: t,
        editionId: "ed26",
        resolutions: [{ key: "p:w-Inactivo Zeta", clientId: baja }],
      }),
    );
    expect(e.code).toBe("VALIDATION");
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(0);
  });

  it("datos inválidos de la web se descartan sin tirar el import", async () => {
    const t = await master();
    catsBody = [
      ...CATS,
      { id: "no-es-uuid", name: "Mala id", type: "single", display_order: 9, is_active: true },
      { id: "00000000-0000-4000-8000-0000000000aa", name: "   ", type: "single" },
      { id: "00000000-0000-4000-8000-0000000000ab", name: "x".repeat(81), type: "single" },
      { id: null, name: "Sin id", type: "single" },
    ];
    participants = [
      part("ok", C1, "Gómez Ana", "Gómez Ana"),
      {
        ...part("largo", C1, "x", "x"),
        name: "y".repeat(200),
        p1: { display_name: "y".repeat(200) },
      },
      { id: null, category_id: C1, name: "roto" },
      part("huerfano", "00000000-0000-4000-8000-0000000000ff", "Otro Nombre", "Otro Nombre"),
    ];
    const p = await previewWebImport(ctx.coord, { tournamentId: t });
    expect(p.summary).toMatchObject({ nuevas: 1, incompletas: 1 });
    // B2: se informa cuántas filas se descartaron, por tabla (categorías: 1 sin id + 3 inutilizables).
    expect(p.skipped).toEqual({ editions: 0, categories: 4, participants: 1 });
    expect(p.rows.map((r) => r.category).every((c) => c.length > 0 && c.length <= 80)).toBe(true);
    // El filtro de participantes sólo lleva ids uuid.
    const filter = decodeURIComponent(calls.find((u) => u.includes("/mid_master_participants"))!);
    expect(filter).toContain(`category_id=in.(${C1},${C2},${C3})`);
    expect(calls.find((u) => u.includes("/mid_master_editions"))).toContain("nullslast");
    // Una respuesta que no es una lista sí corta el import, con un mensaje claro.
    catsBody = { error: "x" };
    expect((await err(previewWebImport(ctx.coord, { tournamentId: t }))).message).toMatch(
      /formato inesperado/,
    );
  });

  it("mezcla de una inscripción manual por nivel con la importada: el descuento cuenta ambas", async () => {
    const martin = (await createClient(ctx.recep, { name: "Martin Casal" })).id;
    const t = await master();
    const [manual] = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: martin,
      levels: ["PRIMERA"],
    });
    expect(manual.fee).toBe(50000); // precio Master, no el del mensual
    participants = [part("pa", C1, "CASAL MARTIN", "CASAL MARTIN")];
    const r = await importFromWeb(ctx.coord, {
      tournamentId: t,
      editionId: "ed26",
      resolutions: [{ key: "p:w-CASAL MARTIN", clientId: martin }],
    });
    // Categoría distinta (nivel vs categoría web): no es duplicado, y lleva el descuento.
    expect(r).toMatchObject({ imported: 1, duplicates: 0 });
    const imp = await db.tournamentEntry.findFirstOrThrow({
      where: { tournamentId: t, externalId: "pa" },
    });
    expect(imp).toMatchObject({ fee: 40000, discountPct: 20 });
  });

  it("inscripción manual en un torneo Master usa los precios Master", async () => {
    const t = await master();
    const ana = (await createClient(ctx.recep, { name: "Manual Ana" })).id;
    const beto = (await createClient(ctx.recep, { name: "Manual Beto" })).id;
    const singles = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: ana,
      levels: ["PRIMERA", "SEGUNDA"],
    });
    expect(singles.map((e) => [e.listPrice, e.discountPct, e.fee])).toEqual([
      [50000, 0, 50000],
      [50000, 20, 40000],
    ]);
    const pair = await enrollPair(ctx.coord, {
      tournamentId: t,
      modality: "DOBLE",
      level: "PRIMERA",
      clientIds: [ana, beto],
    });
    expect(pair.map((e) => e.fee)).toEqual([38000, 38000]);
  });

  it("editar un torneo Master conserva master y color; el nombre mensual no se repite", async () => {
    const t = await master();
    const base = {
      name: `Final Master editado ${++seq}`,
      kind: "SINGLE",
      startDate: "2026-12-01",
      endDate: "2026-12-12",
    };
    // `master: false` y `format` se ignoran; sin color se conserva el actual.
    const a = await updateTournament(ctx.coord, t, { ...base, master: false, format: "MENSUAL" });
    expect(a).toMatchObject({ master: true, format: "MENSUAL", color: MASTER_COLOR });
    // Un color propio se guarda y después se conserva.
    const b = await updateTournament(ctx.coord, t, { ...base, color: "#112233" });
    expect(b.color).toBe("#112233");
    expect((await updateTournament(ctx.coord, t, base)).color).toBe("#112233");
    // Un Master nunca queda sin color.
    expect((await updateTournament(ctx.coord, t, { ...base, color: null })).color).toBe(
      MASTER_COLOR,
    );

    const nombre = `Repetido ${++seq}`;
    const mk = (name: string, over: Record<string, unknown> = {}) =>
      createTournament(ctx.coord, {
        name,
        kind: "SINGLE",
        format: "MENSUAL",
        startDate: "2026-12-01",
        endDate: "2026-12-10",
        ...over,
      });
    const first = await mk(nombre);
    expect((await err(mk(` ${nombre.toUpperCase()} `))).code).toBe("VALIDATION");
    expect((await err(mk(nombre, { master: true }))).code).toBe("VALIDATION");
    // Renombrar a un nombre ya usado también se rechaza.
    expect((await err(updateTournament(ctx.coord, t, { ...base, name: nombre }))).code).toBe(
      "VALIDATION",
    );
    // Un torneo cancelado libera el nombre; un torneo sin formato no cuenta.
    await setTournamentStatus(ctx.coord, first.id, "CANCELADO");
    await expect(mk(nombre)).resolves.toMatchObject({ name: nombre });
    // B3: reactivar el cancelado chocaría con el nombre ya reutilizado.
    expect((await err(setTournamentStatus(ctx.coord, first.id, "ACTIVO"))).code).toBe("VALIDATION");
    expect((await db.tournament.findUniqueOrThrow({ where: { id: first.id } })).status).toBe(
      "CANCELADO",
    );
    await expect(setTournamentStatus(ctx.coord, first.id, "FINALIZADO")).rejects.toBeInstanceOf(
      AppError,
    );
    await expect(
      createTournament(ctx.coord, {
        name: nombre,
        kind: "EQUIPOS",
        startDate: "2026-12-01",
        endDate: "2026-12-02",
      }),
    ).resolves.toMatchObject({ format: null });
  });

  it("sólo torneos Master no cancelados, y sólo ADMIN o coordinadora", async () => {
    const normal = (
      await createTournament(ctx.coord, {
        name: `Mensual ${++seq}`,
        kind: "SINGLE",
        format: "MENSUAL",
        startDate: "2026-12-01",
        endDate: "2026-12-10",
      })
    ).id;
    expect((await err(previewWebImport(ctx.coord, { tournamentId: normal }))).code).toBe(
      "VALIDATION",
    );
    const t = await master();
    expect((await err(previewWebImport(ctx.recep, { tournamentId: t }))).code).toBe("FORBIDDEN");
    expect(
      (await err(importFromWeb(ctx.recep, { tournamentId: t, editionId: "ed26", resolutions: [] })))
        .code,
    ).toBe("FORBIDDEN");
    await db.tournament.update({ where: { id: t }, data: { status: "CANCELADO" } });
    calls = [];
    expect((await err(previewWebImport(ctx.coord, { tournamentId: t }))).code).toBe("VALIDATION");
    expect(
      (await err(importFromWeb(ctx.coord, { tournamentId: t, editionId: "ed26", resolutions: [] })))
        .code,
    ).toBe("VALIDATION");
    expect(calls).toEqual([]); // el torneo se valida antes de consultar la web
  });

  it("errores claros si faltan las variables o la web no responde", async () => {
    const t = await master();
    vi.stubEnv("WEB_SUPABASE_URL", "");
    expect((await err(previewWebImport(ctx.coord, { tournamentId: t }))).message).toMatch(
      /WEB_SUPABASE_URL/,
    );
    vi.stubEnv("WEB_SUPABASE_URL", "https://web.example.test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("red");
      }),
    );
    expect((await err(previewWebImport(ctx.coord, { tournamentId: t }))).message).toMatch(
      /no respondió/,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("x", { status: 503 })),
    );
    expect((await err(previewWebImport(ctx.coord, { tournamentId: t }))).message).toMatch(/503/);
  });
});
