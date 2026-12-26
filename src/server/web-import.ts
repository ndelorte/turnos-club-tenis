import { randomUUID } from "node:crypto";
import { z } from "zod";
import { cleanName, normalizeName } from "@/domain/names";
import {
  type NamedClient,
  type PlannedRow,
  type RawParticipant,
  type WebCategory,
  type WebEntry,
  type WebPlayer,
  buildClientIndex,
  homonymKeys,
  matchClientIds,
  planWebImport,
  suggestClientId,
  summarizePlan,
  titleCaseName,
  webEntryOf,
} from "@/domain/web-import";
import { db, writeTx, type DbLike } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertTournamentManager } from "./auth";
import { AppError, notFound, validation } from "./errors";
import { getTariffs } from "./settings";
import { parseInput } from "./validate";

/**
 * Importación de inscriptos del Final Master desde la web del club (Supabase REST, lectura pública
 * con la anon key). Vista previa y confirmación leen la web cada una por su cuenta: al confirmar, el
 * servidor no confía en inscriptos que mande el cliente, sólo en la edición y en la resolución
 * jugador -> cliente.
 */

const WEB_TIMEOUT_MS = 10_000;
const WEB_CATEGORY_MAX = 80;

function webConfig() {
  const url = process.env.WEB_SUPABASE_URL?.trim().replace(/\/+$/, "");
  const key = process.env.WEB_SUPABASE_ANON_KEY?.trim();
  if (!url || !key)
    throw new AppError(
      "INTERNAL",
      "Falta configurar la conexión con la web del club (WEB_SUPABASE_URL y WEB_SUPABASE_ANON_KEY).",
    );
  return { url, key };
}

/** Id de la web: texto o número, no vacío y de largo razonable. */
export const webId = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().min(1).max(80));
const id = webId;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const editionSchema = z.object({
  id,
  slug: z.string(),
  name: z.string().nullable(),
  year: z.number().nullable(),
  status: z.string().nullable().optional(),
});

const categorySchema = z.object({
  id,
  name: z.string(),
  slug: z.string().nullable().optional(),
  type: z.string(),
  display_order: z.number().nullable().optional(),
});

const embed = z.object({ display_name: z.string().nullable() }).nullable().optional().catch(null);
const nullableId = z
  .union([z.string(), z.number()])
  .nullable()
  .optional()
  .transform((v) => (v == null ? null : String(v)));

/** Id de participante: sin «:» (el id externo de cada jugador de una pareja es `id:1` / `id:2`). */
const participantId = id.refine((v) => !v.includes(":"), "Id de participante inválido.");

const participantSchema = z.object({
  id: participantId,
  category_id: id,
  name: z.string().nullable(),
  player_id: nullableId,
  player_2_id: nullableId,
  p1: embed,
  p2: embed,
});

/**
 * Lee una tabla de la web. Si la respuesta no es una lista falla; las filas que no validan se
 * descartan sin tirar todo el import, y se informa cuántas fueron (`skipped`).
 */
export async function webGet<T>(
  table: string,
  params: Record<string, string>,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): Promise<{ rows: T[]; skipped: number }> {
  const { url, key } = webConfig();
  const qs = new URLSearchParams(params).toString();
  let res: Response;
  try {
    res = await fetch(`${url}/rest/v1/${table}?${qs}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(WEB_TIMEOUT_MS),
    });
  } catch {
    throw new AppError("INTERNAL", "La web del club no respondió. Probá de nuevo en un rato.");
  }
  if (!res.ok)
    throw new AppError("INTERNAL", `La web del club respondió con un error (${res.status}).`);
  const body: unknown = await res.json().catch(() => null);
  if (!Array.isArray(body))
    throw new AppError("INTERNAL", "La web del club devolvió datos con un formato inesperado.");
  const rows: T[] = [];
  for (const row of body) {
    const r = schema.safeParse(row);
    if (r.success) rows.push(r.data);
  }
  return { rows, skipped: body.length - rows.length };
}

/** Filas de la web que no se pudieron leer (inválidas o repetidas), por tabla. */
export interface SkippedRows {
  editions: number;
  categories: number;
  participants: number;
}

export interface WebEdition {
  id: string;
  slug: string;
  name: string;
  year: number | null;
}

async function listEditions(): Promise<{ editions: WebEdition[]; skipped: number }> {
  const { rows, skipped } = await webGet(
    "mid_master_editions",
    {
      select: "id,slug,name,year,status",
      slug: "like.final-master*",
      order: "year.desc.nullslast",
    },
    editionSchema,
  );
  const editions = rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name ?? r.slug,
    year: r.year,
  }));
  return { editions, skipped };
}

/** Edición pedida (o la de mayor año) con sus categorías y participantes activos. */
async function loadWebEdition(editionId?: string) {
  const { editions, skipped: skippedEditions } = await listEditions();
  if (!editions.length) throw validation("La web del club no tiene ediciones del Final Master.");
  const edition = editionId ? editions.find((e) => e.id === editionId) : editions[0];
  if (!edition) throw validation("La edición elegida no existe en la web del club.");
  const { rows: rawCats, skipped: invalidCats } = await webGet(
    "mid_master_categories",
    {
      select: "id,edition_id,name,slug,type,display_order,is_active",
      edition_id: `eq.${edition.id}`,
      is_active: "eq.true",
      order: "display_order.asc",
    },
    categorySchema,
  );
  // Sólo categorías con id uuid (se interpola en el filtro de participantes), tipo conocido y nombre usable.
  const categories: WebCategory[] = rawCats
    .filter((c) => (c.type === "single" || c.type === "double") && UUID_RE.test(c.id))
    .map((c) => ({
      id: c.id,
      name: cleanName(c.name),
      slug: c.slug ?? "",
      type: c.type as "single" | "double",
      displayOrder: c.display_order ?? 0,
    }))
    .filter((c) => c.name.length > 0 && c.name.length <= WEB_CATEGORY_MAX);
  const skipped: SkippedRows = {
    editions: skippedEditions,
    categories: invalidCats + (rawCats.length - categories.length),
    participants: 0,
  };
  const entries: WebEntry[] = [];
  if (categories.length) {
    const { rows: raws, skipped: invalidParts } = await webGet(
      "mid_master_participants",
      {
        select:
          "id,category_id,name,is_active,player_id,player_2_id," +
          "p1:players!mid_master_participants_player_id_fkey(display_name)," +
          "p2:players!mid_master_participants_player_2_id_fkey(display_name)",
        category_id: `in.(${categories.map((c) => c.id).join(",")})`,
        is_active: "eq.true",
        order: "name.asc",
      },
      participantSchema,
    );
    const typeOf = new Map(categories.map((c) => [c.id, c.type]));
    // Un id de participante repetido chocaría con el índice único (torneo, externalId): se queda el primero.
    const seenIds = new Set<string>();
    let repeated = 0;
    for (const r of raws) {
      const type = typeOf.get(r.category_id);
      if (!type) continue;
      if (seenIds.has(r.id)) {
        repeated++;
        continue;
      }
      seenIds.add(r.id);
      entries.push(webEntryOf(r as RawParticipant, type));
    }
    skipped.participants = invalidParts + repeated;
  }
  return { editions, edition, categories, entries, skipped };
}

/** Datos del torneo (Master, no cancelado) y lo ya anotado, para armar el plan. */
async function loadTournamentState(tx: DbLike, tournamentId: string) {
  const t = await tx.tournament.findUnique({ where: { id: tournamentId } });
  if (!t) throw notFound("El torneo");
  if (!t.master) throw validation("Sólo el torneo Master se importa desde la web.");
  if (t.status === "CANCELADO") throw validation("El torneo está cancelado.");
  const existing = await tx.tournamentEntry.findMany({
    where: { tournamentId },
    select: { externalId: true, category: true, modality: true, clientIds: true },
  });
  return { tournament: t, existing };
}

function clientIdsOf(raw: string | null): string[] {
  try {
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Elección del usuario para un jugador de la web: un cliente existente o crear uno nuevo. */
export interface Resolution {
  clientId?: string;
  create?: true;
}

export interface ClientRow {
  id: string;
  name: string;
  phone: string | null;
}

/** Clientes activos: los únicos a los que se puede resolver un jugador de la web. */
export function activeClients(tx: DbLike): Promise<ClientRow[]> {
  return tx.client.findMany({
    where: { active: true },
    select: { id: true, name: true, phone: true },
    orderBy: { name: "asc" },
  });
}

/**
 * Cómo se resuelve cada jugador de la web: la elección enviada o, si no hay, la coincidencia única
 * por nombre entre los clientes activos, salvo homónimos (otro jugador web con el mismo nombre: no se
 * sugiere nada, hay que elegir a mano). Vista previa y confirmación usan esta misma función con las
 * mismas elecciones, así el plan que se mostró es el que se aplica. `identity` = id del cliente o
 * `"new:" + clave` (se creará).
 */
function makeResolver(
  web: Awaited<ReturnType<typeof loadWebEdition>>,
  clients: ClientRow[],
  choice: ReadonlyMap<string, Resolution>,
) {
  const index = buildClientIndex(clients);
  const all = web.entries.flatMap((e) => e.players);
  // Primer nombre de cada clave, el mismo que muestra la lista de la vista previa.
  const byKey = new Map<string, (typeof all)[number]>();
  for (const p of all) if (!byKey.has(p.key)) byKey.set(p.key, p);
  const homonyms = homonymKeys(all);
  const suggest = (key: string): string | null => {
    const p = byKey.get(key);
    return p ? suggestClientId(index, p, homonyms) : null;
  };
  const resolve = (key: string): Resolution | undefined => {
    const sent = choice.get(key);
    if (sent) return sent;
    const s = suggest(key);
    return s ? { clientId: s } : undefined;
  };
  const identity = (key: string) => resolve(key)?.clientId ?? `new:${key}`;
  return { index, resolve, identity, suggest, homonyms };
}

/** Plan de importación dada la identidad (cliente resuelto) de cada jugador de la web. */
function buildPlan(
  web: Awaited<ReturnType<typeof loadWebEdition>>,
  existing: Awaited<ReturnType<typeof loadTournamentState>>["existing"],
  tariffs: Awaited<ReturnType<typeof getTariffs>>,
  identity: (playerKey: string) => string,
): PlannedRow[] {
  const inCategory = new Set<string>(); // clientId|categoría normalizada
  const singles = new Map<string, number>();
  for (const e of existing)
    for (const cid of clientIdsOf(e.clientIds)) {
      if (e.category) inCategory.add(`${cid}|${normalizeName(e.category)}`);
      if (e.modality === "SINGLE") singles.set(cid, (singles.get(cid) ?? 0) + 1);
    }
  return planWebImport({
    categories: web.categories,
    entries: web.entries,
    importedIds: new Set(existing.flatMap((e) => (e.externalId ? [e.externalId] : []))),
    identity,
    alreadyIn: (who, category) => inCategory.has(`${who}|${normalizeName(category)}`),
    singlesBefore: (who) => singles.get(who) ?? 0,
    tariffs,
  });
}

/** Elecciones del usuario (jugador de la web -> cliente existente o crear), iguales en vista previa e import. */
export const resolutionsSchema = z
  .array(
    z
      .object({
        key: z.string().min(1).max(200),
        clientId: z.string().min(1).optional(),
        create: z.literal(true).optional(),
      })
      .refine((r) => !!r.clientId !== !!r.create, "Resolución inválida."),
  )
  .max(5000);

/** Mapa de elecciones; todo cliente elegido tiene que existir y estar activo. */
export function toChoice(
  resolutions: z.infer<typeof resolutionsSchema>,
  byId: ReadonlyMap<string, ClientRow>,
): Map<string, Resolution> {
  const choice = new Map<string, Resolution>(
    resolutions.map((r) => [r.key, r.clientId ? { clientId: r.clientId } : { create: true }]),
  );
  for (const r of choice.values())
    if (r.clientId && !byId.has(r.clientId))
      throw validation("Alguno de los clientes elegidos no existe o está inactivo.");
  return choice;
}

const previewSchema = z.object({
  tournamentId: z.string().min(1),
  editionId: z.string().min(1).max(80).optional(),
  /** Elecciones actuales: la vista previa se arma con ellas, igual que la confirmación. */
  resolutions: resolutionsSchema.optional(),
});

export interface WebImportPlayer extends WebPlayer {
  /** Clientes que coinciden por nombre. */
  matches: NamedClient[];
  /** Coincidencia única: viene preseleccionada. */
  suggestedClientId: string | null;
  /** Categorías (nuevas) en las que aparece. */
  categories: string[];
  /** Hay otro jugador de la web (distinto id) con el mismo nombre: personas distintas, sin sugerencia. */
  homonym: boolean;
}

/** Vista previa: qué se importaría, qué ya está importado y cómo se cruza cada jugador con los clientes. */
export async function previewWebImport(actor: SessionUser, input: unknown) {
  assertTournamentManager(actor);
  const d = parseInput(previewSchema, input);
  const { existing } = await loadTournamentState(db, d.tournamentId); // antes de consultar la web
  const web = await loadWebEdition(d.editionId);
  const clients = await activeClients(db);
  const byId = new Map(clients.map((c) => [c.id, c]));
  const choice = toChoice(d.resolutions ?? [], byId);
  const { index, identity, suggest, homonyms } = makeResolver(web, clients, choice);
  const rows = buildPlan(web, existing, await getTariffs(db), identity);
  const players = new Map<string, WebImportPlayer>();
  for (const r of rows)
    if (r.status === "NUEVA")
      for (const p of r.players) {
        const cur = players.get(p.key);
        if (cur) cur.categories.push(r.category);
        else {
          const ids = matchClientIds(index, p.name);
          players.set(p.key, {
            key: p.key,
            name: p.name,
            matches: ids.map((i) => ({ id: i, name: byId.get(i)!.name })),
            suggestedClientId: suggest(p.key),
            categories: [r.category],
            homonym: homonyms.has(p.key),
          });
        }
      }
  return {
    editions: web.editions,
    editionId: web.edition.id,
    skipped: web.skipped,
    summary: summarizePlan(rows),
    rows,
    players: [...players.values()],
    clients: clients.map((c) => ({ id: c.id, name: c.name })),
  };
}

const importSchema = z.object({
  tournamentId: z.string().min(1),
  editionId: z.string().min(1).max(80),
  resolutions: resolutionsSchema,
});

export interface WebImportResult {
  imported: number;
  createdClients: number;
  alreadyImported: number;
  duplicates: number;
  incomplete: number;
}

/**
 * Anota los inscriptos nuevos del Final Master en el torneo Master, con el precio Master. Repetible:
 * lo ya importado (`externalId`) se saltea. Todo o nada, con auditoría.
 */
export async function importFromWeb(actor: SessionUser, input: unknown): Promise<WebImportResult> {
  assertTournamentManager(actor);
  const d = parseInput(importSchema, input);
  await loadTournamentState(db, d.tournamentId); // antes de consultar la web
  const web = await loadWebEdition(d.editionId);
  return writeTx(async (tx) => {
    const { existing } = await loadTournamentState(tx, d.tournamentId);
    const clients = await activeClients(tx);
    const byId = new Map(clients.map((c) => [c.id, c]));
    const choice = toChoice(d.resolutions, byId);
    const { resolve, identity } = makeResolver(web, clients, choice);

    const rows = buildPlan(web, existing, await getTariffs(tx), identity);
    const fresh = rows.filter((r) => r.status === "NUEVA");
    const summary = summarizePlan(rows);
    const result: WebImportResult = {
      imported: fresh.reduce((n, r) => n + r.players.length, 0),
      createdClients: 0,
      alreadyImported: summary.importadas,
      duplicates: summary.duplicadas,
      incomplete: summary.incompletas,
    };
    // Una pareja cuyos dos jugadores (claves distintas) se resolvieron al mismo cliente por elección
    // explícita: el diálogo envía también las sugerencias como resoluciones, así que alcanza con que
    // uno de los dos esté en las elecciones. Dos claves con el mismo nombre (homónimos) no se sugieren,
    // por eso sin elección explícita no se llega acá.
    for (const r of rows)
      if (
        r.status === "INCOMPLETA" &&
        r.players.length === 2 &&
        r.players[0].key !== r.players[1].key &&
        r.players.some((p) => choice.has(p.key)) &&
        identity(r.players[0].key) === identity(r.players[1].key)
      )
        throw validation(
          `Los dos jugadores de la pareja (${r.players.map((p) => p.name).join(" / ")}) deben ser distintos.`,
        );
    if (!fresh.length) return result;

    const missing = new Set(
      fresh.flatMap((r) => r.players.filter((p) => !resolve(p.key)).map((p) => p.name)),
    );
    if (missing.size)
      throw validation(
        `Falta resolver el cliente de ${missing.size} jugador(es): ${[...missing].slice(0, 3).join(", ")}.`,
      );

    // Clientes nuevos: uno por jugador de la web (clave); la misma clave en varias categorías comparte
    // cliente, pero dos jugadores web distintos con el mismo nombre son dos clientes.
    const toCreate = new Map<string, WebPlayer>();
    for (const r of fresh)
      for (const p of r.players) if (!resolve(p.key)!.clientId) toCreate.set(p.key, p);
    const created = [...toCreate.values()].map((p) => ({
      key: p.key,
      id: randomUUID(),
      name: titleCaseName(p.name),
    }));
    if (created.length) {
      await tx.client.createMany({ data: created.map((c) => ({ id: c.id, name: c.name })) });
      // Mismas filas que arma `audit()`.
      await tx.auditLog.createMany({
        data: created.map((c) => ({
          userId: actor.id,
          action: "CLIENT_CREATE",
          entity: "Client",
          entityId: c.id,
          data: JSON.stringify({ name: c.name, source: "web-final-master" }),
        })),
      });
    }
    result.createdClients = created.length;
    const createdByKey = new Map(created.map((c) => [c.key, { ...c, phone: null }]));
    const clientOf = (key: string): ClientRow =>
      byId.get(resolve(key)!.clientId ?? "") ?? createdByKey.get(key)!;

    const base = Date.now();
    const data = [];
    for (const r of fresh) {
      const pairId = r.players.length === 2 ? randomUUID() : null;
      for (const p of r.players) {
        const c = clientOf(p.key);
        data.push({
          id: randomUUID(),
          tournamentId: d.tournamentId,
          name: c.name,
          contactPhone: c.phone,
          clientIds: JSON.stringify([c.id]),
          category: r.category,
          modality: r.modality,
          level: null,
          pairId,
          listPrice: p.listPrice,
          discountPct: p.discountPct,
          fee: p.fee,
          externalId: p.externalId,
          // Orden estable (para recalcular el descuento al quitar una single): el del plan.
          createdAt: new Date(base + data.length),
        });
      }
    }
    await tx.tournamentEntry.createMany({ data });
    await tx.auditLog.createMany({
      data: data.map((e) => ({
        userId: actor.id,
        action: "ENTRY_ADD",
        entity: "TournamentEntry",
        entityId: e.id,
        data: JSON.stringify({
          name: e.name,
          clientIds: JSON.parse(e.clientIds),
          category: e.category,
          fee: e.fee,
          discountPct: e.discountPct,
          pairId: e.pairId,
          externalId: e.externalId,
          source: "web-final-master",
        }),
      })),
    });
    await audit(tx, actor.id, "TOURNAMENT_WEB_IMPORT", "Tournament", d.tournamentId, {
      edition: web.edition.slug,
      ...result,
    });
    return result;
  });
}
