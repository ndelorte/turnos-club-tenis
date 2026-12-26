import { randomUUID } from "node:crypto";
import { z } from "zod";
import { cleanName } from "@/domain/names";
import {
  type LigaPlanRow,
  type WebLigaCategory,
  type WebLigaTeam,
  TEAM_NAME_MAX,
  captainKeyOf,
  planLigaImport,
  summarizeLigaPlan,
} from "@/domain/liga-import";
import {
  type NamedClient,
  buildClientIndex,
  matchClientIds,
  titleCaseName,
} from "@/domain/web-import";
import { db, writeTx, type DbLike } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertTournamentManager } from "./auth";
import { notFound, validation } from "./errors";
import { getTariffs } from "./settings";
import { createTeam } from "./tournaments";
import { parseInput } from "./validate";
import {
  type ClientRow,
  type Resolution,
  UUID_RE,
  activeClients,
  resolutionsSchema,
  toChoice,
  webGet,
  webId,
} from "./web-import";

/**
 * Importación de los equipos de una liga (Liga de Verano / Invierno) desde la web del club (Supabase
 * REST, lectura pública): cada equipo activo de la edición elegida se carga en el torneo con su
 * categoría y su capitán, y queda cargada su inscripción. Vista previa y confirmación leen la web
 * cada una por su cuenta: al confirmar, el servidor sólo confía en la edición y en la resolución
 * capitán -> cliente. Repetible: lo ya importado (`TournamentTeam.externalId`) se saltea.
 */

/** Las series de la liga se juegan en 3 canchas de dobles: 6 jugadores por equipo. */
const LIGA_TEAM_SIZE = 6;
const WEB_CATEGORY_MAX = 80;
/** Deja lugar para agregarle la categoría a un nombre repetido. */
const WEB_TEAM_NAME_MAX = TEAM_NAME_MAX - 20;
const WEB_CAPTAIN_MAX = 120;

const editionSchema = z.object({
  id: webId,
  slug: z.string(),
  name: z.string().nullable(),
  status: z.string().nullable().optional(),
});

const categorySchema = z.object({ id: webId, name: z.string() });

const teamSchema = z.object({
  id: webId,
  category_id: webId,
  name: z.string(),
  captain_name: z.string().nullable().optional(),
});

export interface WebLigaEdition {
  id: string;
  slug: string;
  name: string;
}

/** Edición pedida (o la que está en juego; si no hay, la más nueva) con sus categorías y equipos activos. */
async function loadWebLiga(editionId?: string) {
  const { rows: rawEditions, skipped: invalidEditions } = await webGet(
    "tournaments",
    { select: "id,slug,name,season,status", order: "season.desc.nullslast,created_at.desc" },
    editionSchema,
  );
  // Sólo ediciones con id uuid (se interpola en el filtro de categorías).
  const usable = rawEditions.filter((e) => UUID_RE.test(e.id));
  const editions: WebLigaEdition[] = usable.map((e) => ({
    id: e.id,
    slug: e.slug,
    name: cleanName(e.name ?? "") || e.slug,
  }));
  if (!editions.length) throw validation("La web del club no tiene ediciones de la liga.");
  const edition = editionId
    ? editions.find((e) => e.id === editionId)
    : (editions.find((e) => usable.find((x) => x.id === e.id)?.status === "active") ?? editions[0]);
  if (!edition) throw validation("La edición elegida no existe en la web del club.");

  const { rows: rawCats, skipped: invalidCats } = await webGet(
    "categories",
    { select: "id,name,sort_order", tournament_id: `eq.${edition.id}`, order: "sort_order.asc" },
    categorySchema,
  );
  const categories: WebLigaCategory[] = rawCats
    .filter((c) => UUID_RE.test(c.id))
    .map((c) => ({ id: c.id, name: cleanName(c.name) }))
    .filter((c) => c.name.length > 0 && c.name.length <= WEB_CATEGORY_MAX);
  let skipped = invalidEditions + (rawEditions.length - usable.length);
  skipped += invalidCats + (rawCats.length - categories.length);

  const teams: WebLigaTeam[] = [];
  if (categories.length) {
    const { rows: raws, skipped: invalidTeams } = await webGet(
      "teams",
      {
        select: "id,category_id,name,captain_name,active",
        category_id: `in.(${categories.map((c) => c.id).join(",")})`,
        active: "eq.true",
        order: "name.asc",
      },
      teamSchema,
    );
    skipped += invalidTeams;
    // Un id repetido chocaría con el índice único (torneo, externalId): se queda el primero.
    const seen = new Set<string>();
    for (const r of raws) {
      const name = cleanName(r.name);
      if (seen.has(r.id) || !name || name.length > WEB_TEAM_NAME_MAX) {
        skipped++;
        continue;
      }
      seen.add(r.id);
      const captain = cleanName(r.captain_name ?? "");
      teams.push({
        id: r.id,
        categoryId: r.category_id,
        name,
        captainName: captain && captain.length <= WEB_CAPTAIN_MAX ? captain : null,
      });
    }
  }
  return { editions, edition, categories, teams, skipped };
}

/** El torneo (liga, no cancelado) y sus equipos ya cargados. */
async function loadLigaState(tx: DbLike, tournamentId: string) {
  const t = await tx.tournament.findUnique({ where: { id: tournamentId } });
  if (!t) throw notFound("El torneo");
  if (!t.liga) throw validation("Sólo los equipos de una liga se importan desde la web.");
  if (t.status === "CANCELADO") throw validation("El torneo está cancelado.");
  const existing = await tx.tournamentTeam.findMany({
    where: { tournamentId },
    select: { externalId: true, nameKey: true },
  });
  return { tournament: t, existing };
}

/**
 * Cómo se resuelve el capitán de cada equipo de la web: la elección enviada o, si no hay, la
 * coincidencia única por nombre entre los clientes activos; sin ninguna coincidencia se crea un
 * cliente con ese nombre. Con varias coincidencias, o si la web no trae capitán, hay que elegir a
 * mano: mientras tanto el equipo queda «sin capitán» y no se importa. Vista previa y confirmación
 * usan esta misma función con las mismas elecciones.
 */
function buildPlan(
  web: Awaited<ReturnType<typeof loadWebLiga>>,
  existing: Awaited<ReturnType<typeof loadLigaState>>["existing"],
  clients: ClientRow[],
  choice: ReadonlyMap<string, Resolution>,
) {
  const index = buildClientIndex(clients);
  const matchesOf = (name: string | null) => (name ? matchClientIds(index, name) : []);
  const resolve = (row: Pick<LigaPlanRow, "captainKey" | "captainName">): Resolution | null => {
    const sent = choice.get(row.captainKey);
    if (sent?.clientId) return sent;
    if (!row.captainName) return null; // sin nombre no hay cliente para crear
    if (sent?.create) return sent;
    const ids = matchesOf(row.captainName);
    return ids.length === 1 ? { clientId: ids[0] } : ids.length === 0 ? { create: true } : null;
  };
  // Nombre de cada capitán (clave): el del primer equipo en el que aparece.
  const nameOf = new Map<string, string | null>();
  for (const t of web.teams) {
    const key = captainKeyOf(t);
    if (!nameOf.has(key)) nameOf.set(key, t.captainName);
  }
  const rows = planLigaImport({
    categories: web.categories,
    teams: web.teams,
    importedIds: new Set(existing.flatMap((e) => (e.externalId ? [e.externalId] : []))),
    existingNameKeys: new Set(existing.map((e) => e.nameKey)),
    hasCaptain: (key) => !!resolve({ captainKey: key, captainName: nameOf.get(key) ?? null }),
  });
  return { rows, resolve, matchesOf };
}

const previewSchema = z.object({
  tournamentId: z.string().min(1),
  editionId: z.string().min(1).max(80).optional(),
  /** Elecciones de capitán: sólo las que cambian lo que el servidor resuelve solo. */
  resolutions: resolutionsSchema.optional(),
});

export interface LigaImportCaptain {
  key: string;
  /** Nombre en la web (null = la web no trae capitán: hay que elegir un cliente). */
  name: string | null;
  /** Equipos (a importar) que capitanea. */
  teams: string[];
  /** Clientes que coinciden por nombre. */
  matches: NamedClient[];
  /** Cómo queda resuelto: un cliente, uno nuevo, o sin resolver. */
  clientId: string | null;
  create: boolean;
}

/** Vista previa: qué equipos se cargarían, cuáles ya están y quién queda como capitán de cada uno. */
export async function previewLigaImport(actor: SessionUser, input: unknown) {
  assertTournamentManager(actor);
  const d = parseInput(previewSchema, input);
  const { existing } = await loadLigaState(db, d.tournamentId); // antes de consultar la web
  const web = await loadWebLiga(d.editionId);
  const clients = await activeClients(db);
  const byId = new Map(clients.map((c) => [c.id, c]));
  const choice = toChoice(d.resolutions ?? [], byId);
  const { rows, resolve, matchesOf } = buildPlan(web, existing, clients, choice);
  const captains = new Map<string, LigaImportCaptain>();
  for (const r of rows) {
    if (r.status !== "NUEVO" && r.status !== "SIN_CAPITAN") continue;
    const cur = captains.get(r.captainKey);
    if (cur) cur.teams.push(r.name);
    else {
      const res = resolve(r);
      captains.set(r.captainKey, {
        key: r.captainKey,
        name: r.captainName,
        teams: [r.name],
        matches: matchesOf(r.captainName).map((i) => ({ id: i, name: byId.get(i)!.name })),
        clientId: res?.clientId ?? null,
        create: !!res?.create,
      });
    }
  }
  const tariffs = await getTariffs(db);
  return {
    editions: web.editions,
    editionId: web.edition.id,
    skipped: web.skipped,
    summary: summarizeLigaPlan(rows),
    rows,
    captains: [...captains.values()],
    clients: clients.map((c) => ({ id: c.id, name: c.name })),
    inscription: tariffs.ligaInscripcion,
  };
}

const importSchema = z.object({
  tournamentId: z.string().min(1),
  editionId: z.string().min(1).max(80),
  resolutions: resolutionsSchema,
});

export interface LigaImportResult {
  imported: number;
  createdClients: number;
  alreadyImported: number;
  existing: number;
  withoutCaptain: number;
}

/**
 * Carga en la liga los equipos nuevos de la web, cada uno con su inscripción como deuda del capitán.
 * Los equipos sin capitán resuelto no se cargan (se informan) y quedan para un próximo import.
 * Todo o nada, con auditoría.
 */
export async function importLigaTeams(actor: SessionUser, input: unknown) {
  assertTournamentManager(actor);
  const d = parseInput(importSchema, input);
  await loadLigaState(db, d.tournamentId); // antes de consultar la web
  const web = await loadWebLiga(d.editionId);
  return writeTx(async (tx): Promise<LigaImportResult> => {
    const { existing } = await loadLigaState(tx, d.tournamentId);
    const clients = await activeClients(tx);
    const byId = new Map(clients.map((c) => [c.id, c]));
    const choice = toChoice(d.resolutions, byId);
    const { rows, resolve } = buildPlan(web, existing, clients, choice);
    const summary = summarizeLigaPlan(rows);
    const fresh = rows.filter((r) => r.status === "NUEVO");
    const result: LigaImportResult = {
      imported: fresh.length,
      createdClients: 0,
      alreadyImported: summary.importados,
      existing: summary.existentes,
      withoutCaptain: summary.sinCapitan,
    };
    if (!fresh.length) return result;

    // Clientes nuevos: uno por capitán (clave), aunque capitanee varios equipos.
    const created = new Map<string, string>();
    for (const r of fresh)
      if (!resolve(r)!.clientId && !created.has(r.captainKey)) {
        const id = randomUUID();
        const name = titleCaseName(r.captainName!);
        await tx.client.create({ data: { id, name } });
        await audit(tx, actor.id, "CLIENT_CREATE", "Client", id, { name, source: "web-liga" });
        created.set(r.captainKey, id);
      }
    result.createdClients = created.size;

    const inscription = (await getTariffs(tx)).ligaInscripcion;
    for (const r of fresh)
      await createTeam(tx, actor, {
        tournamentId: d.tournamentId,
        teamName: r.name,
        category: r.category,
        captainId: resolve(r)!.clientId ?? created.get(r.captainKey)!,
        teamSize: LIGA_TEAM_SIZE,
        inscription,
        externalId: r.externalId,
      });
    await audit(tx, actor.id, "TOURNAMENT_WEB_IMPORT", "Tournament", d.tournamentId, {
      edition: web.edition.slug,
      ...result,
    });
    return result;
  });
}
