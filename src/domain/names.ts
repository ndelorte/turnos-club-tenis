/** Clave de comparación de nombres: sin espacios sobrantes, mayúsculas ni tildes ("Torneo Octubre " = "torneo octubre"). */
export function normalizeName(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Texto para guardar: recorta y colapsa espacios, conserva mayúsculas y tildes. */
export function cleanName(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * ¿El nombre coincide con lo que se va escribiendo? Cada palabra escrita tiene que ser el comienzo
 * de alguna palabra del nombre, en cualquier orden y sin importar mayúsculas ni tildes: «sol»,
 * «mar» y «soler mart» encuentran a «Martín Soler». Sin texto no coincide nada.
 */
export function matchesNameQuery(name: string, query: string): boolean {
  const words = normalizeName(query).split(" ").filter(Boolean);
  if (!words.length) return false;
  const parts = normalizeName(name).split(" ");
  return words.every((w) => parts.some((p) => p.startsWith(w)));
}

/** Jugadores por partido de torneo mensual: 2 en single, 4 (dos parejas) en dobles. */
export const MATCH_MAX_PLAYERS = 4;

/**
 * Texto de jugadores de un partido a partir de los lugares elegidos (vacíos = sin elegir). En dobles,
 * los lugares 1-2 y 3-4 son las parejas: «Ana / Beto vs Caro / Dani». En single, «Ana / Beto».
 */
export function matchPlayersText(slots: string[], doubles: boolean): string {
  const clean = (xs: string[]) => xs.map((x) => x.trim()).filter(Boolean);
  if (!doubles) return clean(slots).join(" / ");
  const pairs = [clean(slots.slice(0, 2)), clean(slots.slice(2, 4))]
    .filter((p) => p.length)
    .map((p) => p.join(" / "));
  return pairs.join(" vs ");
}
