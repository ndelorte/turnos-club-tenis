import { cleanName, normalizeName } from "./names";
import type { Tariffs } from "./pricing";
import { entryFee } from "./tournament-fees";
import type { TournamentModality } from "./types";

/**
 * Importación del Final Master desde la web del club: lógica pura (cruce de nombres, armado de
 * inscripciones y precios). Lo que lee la web y lo que escribe la base está en `src/server/web-import.ts`.
 */

/** Clave de comparación de nombres de persona: sin orden de palabras, mayúsculas, tildes ni signos. */
export function personKey(name: string): string {
  return normalizeName(name.replace(/[,.;]/g, " ")).split(" ").filter(Boolean).sort().join(" ");
}

/** «CASAL MARTIN» -> «Casal Martin» (formato título para el cliente nuevo). */
export function titleCaseName(name: string): string {
  return cleanName(name)
    .toLowerCase()
    .replace(/(^|[\s'’-])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

export interface NamedClient {
  id: string;
  name: string;
}

/** Índice clave de nombre -> ids de clientes (varios si hay homónimos). */
export function buildClientIndex(clients: NamedClient[]): Map<string, string[]> {
  const idx = new Map<string, string[]>();
  for (const c of clients) {
    const k = personKey(c.name);
    if (!k) continue;
    idx.set(k, [...(idx.get(k) ?? []), c.id]);
  }
  return idx;
}

/** Clientes cuyo nombre es el mismo que el de la web (mismas palabras en cualquier orden). */
export function matchClientIds(index: Map<string, string[]>, webName: string): string[] {
  return index.get(personKey(webName)) ?? [];
}

// ------------------------------------------------------------------ participantes de la web

export interface WebCategory {
  id: string;
  name: string;
  slug: string;
  type: "single" | "double";
  displayOrder: number;
}

export interface WebPlayer {
  /** Identifica al jugador de la web: su id si lo tiene, si no su nombre normalizado. */
  key: string;
  name: string;
}

export interface WebEntry {
  participantId: string;
  categoryId: string;
  players: WebPlayer[];
}

export interface RawParticipant {
  id: string;
  category_id: string;
  name: string | null;
  player_id: string | null;
  player_2_id: string | null;
  p1?: { display_name: string | null } | null;
  p2?: { display_name: string | null } | null;
}

/** Modalidad de una categoría de la web: dobles con «mixto» en el nombre o el slug = dobles mixto. */
export function webModality(cat: Pick<WebCategory, "name" | "slug" | "type">): TournamentModality {
  if (cat.type === "single") return "SINGLE";
  return /mixto/.test(normalizeName(`${cat.name} ${cat.slug}`)) ? "DOBLE_MIXTO" : "DOBLE";
}

/** Largo máximo del nombre de un jugador de la web; más largo (o vacío) se descarta. */
export const WEB_NAME_MAX = 120;

/** Jugador de la web, o null si su nombre no sirve (vacío o demasiado largo). */
const playerOf = (id: string | null, name: string): WebPlayer | null => {
  const clean = cleanName(name);
  if (!clean || clean.length > WEB_NAME_MAX) return null;
  return { key: id ? `p:${id}` : `n:${personKey(clean)}`, name: clean };
};

/** Claves de jugadores web distintos que comparten nombre (homónimos): cada uno es una persona aparte. */
export function homonymKeys(players: WebPlayer[]): Set<string> {
  const byName = new Map<string, Set<string>>();
  for (const p of players) {
    const k = personKey(p.name);
    byName.set(k, (byName.get(k) ?? new Set()).add(p.key));
  }
  return new Set([...byName.values()].filter((s) => s.size > 1).flatMap((s) => [...s]));
}

/**
 * Cliente que se sugiere para un jugador de la web: la coincidencia única por nombre. Si la clave es
 * de un homónimo (otro jugador web con el mismo nombre) no se sugiere nada: hay que elegir a mano.
 */
export function suggestClientId(
  index: Map<string, string[]>,
  player: WebPlayer,
  homonyms: ReadonlySet<string>,
): string | null {
  if (homonyms.has(player.key)) return null;
  const ids = matchClientIds(index, player.name);
  return ids.length === 1 ? ids[0] : null;
}

/** Cantidad de clientes que se van a crear: uno por jugador web (clave) marcado para crear. */
export function clientsToCreate(keys: string[], isCreate: (key: string) => boolean): number {
  return new Set(keys.filter(isCreate)).size;
}

/** Jugadores de un participante: 1 en single, 2 en dobles (menos si la web trae la pareja incompleta). */
export function webEntryOf(raw: RawParticipant, type: "single" | "double"): WebEntry {
  const parts = cleanName(raw.name ?? "")
    .split(/\s+\/\s+/)
    .filter(Boolean);
  const n1 = cleanName(raw.p1?.display_name ?? "") || parts[0] || "";
  const n2 = cleanName(raw.p2?.display_name ?? "") || parts[1] || "";
  const players: WebPlayer[] = [];
  const first = playerOf(raw.player_id, n1);
  if (first) players.push(first);
  const second = type === "double" ? playerOf(raw.player_2_id, n2) : null;
  if (second) players.push(second);
  return { participantId: raw.id, categoryId: raw.category_id, players };
}

/** Id externo de la inscripción de un jugador: el del participante (+ «:1»/«:2» en dobles). */
export function externalIdOf(participantId: string, modality: TournamentModality, index: number) {
  return modality === "SINGLE" ? participantId : `${participantId}:${index + 1}`;
}

// ------------------------------------------------------------------ plan de importación

export type RowStatus = "NUEVA" | "IMPORTADA" | "DUPLICADA" | "INCOMPLETA";

export interface PlannedPlayer extends WebPlayer {
  externalId: string;
  listPrice: number;
  discountPct: number;
  fee: number;
}

export interface PlannedRow {
  participantId: string;
  categoryId: string;
  category: string;
  modality: TournamentModality;
  status: RowStatus;
  players: PlannedPlayer[];
}

export interface PlanInput {
  categories: WebCategory[];
  entries: WebEntry[];
  /** Ids externos ya importados en el torneo. */
  importedIds: ReadonlySet<string>;
  /**
   * Identidad del jugador: el id del cliente al que se resuelve, o `"new:" + clave` si se crea uno.
   * Dos claves web que resuelven al mismo cliente son la misma persona (descuento y duplicados).
   */
  identity: (playerKey: string) => string;
  /** ¿La identidad ya está anotada en esa categoría (por nombre de categoría)? */
  alreadyIn: (identity: string, category: string) => boolean;
  /** Singles que la identidad ya tiene en el torneo (sin contar las de esta importación). */
  singlesBefore: (identity: string) => number;
  tariffs: Pick<
    Tariffs,
    "torneoSingle" | "torneoDoble" | "torneoDescuentoSingle" | "masterSingle" | "masterDoble"
  >;
}

/**
 * Ordena las inscripciones de la web por categoría (`displayOrder`) y calcula el estado y el precio
 * Master de cada jugador. La segunda single en adelante lleva descuento, contando las que el jugador
 * ya tenía y las de esta misma importación, en el orden de las categorías.
 */
export function planWebImport(input: PlanInput): PlannedRow[] {
  const cats = [...input.categories].sort(
    (a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name, "es"),
  );
  const added = new Map<string, number>();
  const seen = new Set<string>();
  const rows: PlannedRow[] = [];
  for (const cat of cats) {
    const modality = webModality(cat);
    const need = modality === "SINGLE" ? 1 : 2;
    for (const e of input.entries.filter((x) => x.categoryId === cat.id)) {
      const make = (status: RowStatus, withFees: boolean): PlannedRow => ({
        participantId: e.participantId,
        categoryId: cat.id,
        category: cat.name,
        modality,
        status,
        players: e.players.map((p, i) => {
          const me = input.identity(p.key);
          const before = withFees ? input.singlesBefore(me) + (added.get(me) ?? 0) : 0;
          const f = entryFee(input.tariffs, modality, before, true);
          return { ...p, externalId: externalIdOf(e.participantId, modality, i), ...f };
        }),
      });
      const ids = e.players.map((_, i) => externalIdOf(e.participantId, modality, i));
      const who = e.players.map((p) => input.identity(p.key));
      if (e.players.length < need || (need === 2 && who[0] === who[1])) {
        rows.push(make("INCOMPLETA", false));
      } else if (ids.some((id) => input.importedIds.has(id))) {
        rows.push(make("IMPORTADA", false));
      } else if (who.some((w) => input.alreadyIn(w, cat.name) || seen.has(`${w}|${cat.id}`))) {
        rows.push(make("DUPLICADA", false));
      } else {
        rows.push(make("NUEVA", true));
        for (const w of who) {
          seen.add(`${w}|${cat.id}`);
          if (modality === "SINGLE") added.set(w, (added.get(w) ?? 0) + 1);
        }
      }
    }
  }
  return rows;
}

export interface PlanSummary {
  nuevas: number;
  importadas: number;
  duplicadas: number;
  incompletas: number;
}

export function summarizePlan(rows: PlannedRow[]): PlanSummary {
  const count = (s: RowStatus) => rows.filter((r) => r.status === s).length;
  return {
    nuevas: count("NUEVA"),
    importadas: count("IMPORTADA"),
    duplicadas: count("DUPLICADA"),
    incompletas: count("INCOMPLETA"),
  };
}
