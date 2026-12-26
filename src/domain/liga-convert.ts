import { normalizeName } from "./names";

/**
 * Pasar a una liga los partidos ya cargados en otros torneos por equipos: lógica pura (qué equipo de
 * la liga corresponde a cada partido). Lo que lee y escribe la base está en `src/server/liga-convert.ts`.
 */

export interface LigaTeamRef {
  id: string;
  name: string;
  category: string | null;
}

/**
 * Equipos de la liga sugeridos para un partido viejo: el local es el que se llama igual que el equipo
 * del partido; el visitante sale del texto del rival («vs Punto Final», «Voleadoras vs Punto Final»):
 * el equipo cuyo nombre coincide o, si no, el único (el de nombre más largo) que aparece en el texto,
 * preferentemente de la misma categoría que el local. Sin coincidencia clara no se sugiere nada.
 */
export function suggestLigaTeams(
  teams: LigaTeamRef[],
  match: { teamName: string | null; rival: string | null },
): { homeId: string | null; awayId: string | null } {
  const key = (s: string) => normalizeName(s);
  const home = match.teamName
    ? (teams.find((t) => key(t.name) === key(match.teamName!)) ?? null)
    : null;
  let away: LigaTeamRef | null = null;
  const text = match.rival ? key(match.rival).replace(/^vs\.? /, "") : "";
  if (text) {
    const others = teams.filter((t) => t.id !== home?.id);
    const exact = others.filter((t) => key(t.name) === text);
    const inText = others.filter((t) => ` ${text} `.includes(` ${key(t.name)} `));
    const longest = Math.max(0, ...inText.map((t) => key(t.name).length));
    let candidates = exact.length ? exact : inText.filter((t) => key(t.name).length === longest);
    const sameCategory = candidates.filter((t) => home && t.category === home.category);
    if (sameCategory.length) candidates = sameCategory;
    if (candidates.length === 1) away = candidates[0];
  }
  return { homeId: home?.id ?? null, awayId: away?.id ?? null };
}
