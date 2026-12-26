import { normalizeName } from "./names";
import { personKey } from "./web-import";

/**
 * Importación de los equipos de una liga (Liga de Verano / Invierno) desde la web del club: lógica
 * pura. Lo que lee la web y lo que escribe la base está en `src/server/liga-import.ts`.
 */

export interface WebLigaCategory {
  id: string;
  name: string;
}

export interface WebLigaTeam {
  id: string;
  categoryId: string;
  name: string;
  /** La web sólo publica el nombre del capitán (puede faltar). */
  captainName: string | null;
}

/**
 * NUEVO = se va a cargar · IMPORTADO = ya se importó antes (mismo id de la web) · EXISTE = ya hay un
 * equipo con ese nombre cargado a mano · SIN_CAPITAN = falta elegir quién es el capitán.
 */
export type LigaRowStatus = "NUEVO" | "IMPORTADO" | "EXISTE" | "SIN_CAPITAN";

export interface LigaPlanRow {
  externalId: string;
  /** Nombre con el que queda el equipo (con la categoría entre paréntesis si se repite en otra). */
  name: string;
  category: string;
  captainName: string | null;
  captainKey: string;
  status: LigaRowStatus;
}

/** Largo máximo del nombre de un equipo. */
export const TEAM_NAME_MAX = 120;

/**
 * Identifica al capitán de un equipo de la web: su nombre (sin orden, mayúsculas ni tildes), así la
 * misma persona que capitanea dos equipos es un solo cliente; sin nombre, el equipo mismo.
 */
export function captainKeyOf(team: Pick<WebLigaTeam, "id" | "captainName">): string {
  const k = team.captainName ? personKey(team.captainName) : "";
  return k ? `n:${k}` : `t:${team.id}`;
}

/**
 * Qué pasa con cada equipo de la web, en el orden de las categorías. El nombre de un equipo es único
 * dentro del torneo: si la web repite un nombre en otra categoría, el segundo lleva la categoría.
 */
export function planLigaImport(a: {
  categories: WebLigaCategory[];
  teams: WebLigaTeam[];
  /** Ids de la web ya importados en el torneo. */
  importedIds: ReadonlySet<string>;
  /** Nombres normalizados de los equipos ya cargados en el torneo. */
  existingNameKeys: ReadonlySet<string>;
  /** Si el capitán (clave) quedó resuelto: un cliente existente o uno a crear. */
  hasCaptain: (captainKey: string) => boolean;
}): LigaPlanRow[] {
  const rows: LigaPlanRow[] = [];
  const used = new Set<string>();
  for (const cat of a.categories)
    for (const t of a.teams.filter((x) => x.categoryId === cat.id)) {
      let name = t.name;
      if (used.has(normalizeName(name)))
        name = `${t.name.slice(0, TEAM_NAME_MAX - cat.name.length - 3)} (${cat.name})`;
      used.add(normalizeName(name));
      const captainKey = captainKeyOf(t);
      rows.push({
        externalId: t.id,
        name,
        category: cat.name,
        captainName: t.captainName,
        captainKey,
        status: a.importedIds.has(t.id)
          ? "IMPORTADO"
          : a.existingNameKeys.has(normalizeName(name))
            ? "EXISTE"
            : a.hasCaptain(captainKey)
              ? "NUEVO"
              : "SIN_CAPITAN",
      });
    }
  return rows;
}

export function summarizeLigaPlan(rows: LigaPlanRow[]) {
  const count = (s: LigaRowStatus) => rows.filter((r) => r.status === s).length;
  return {
    nuevos: count("NUEVO"),
    importados: count("IMPORTADO"),
    existentes: count("EXISTE"),
    sinCapitan: count("SIN_CAPITAN"),
  };
}
