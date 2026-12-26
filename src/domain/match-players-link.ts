import { cleanName, MATCH_MAX_PLAYERS, matchesNameQuery, normalizeName } from "./names";

/** Categoría de una inscripción (cualquiera de los datos puede faltar). */
export interface EntryCategory {
  category: string | null;
  modality: string | null;
  level: string | null;
}

/** Un jugador inscripto en el torneo, con las categorías de sus inscripciones. */
export interface LinkCandidate {
  clientId: string;
  name: string;
  categories: EntryCategory[];
}

export type NameResolution =
  | { status: "ok"; clientId: string; name: string; approx?: true }
  | { status: "none" }
  | { status: "ambiguous"; candidates: { clientId: string; name: string }[] };

export interface ParsedPlayers {
  names: string[];
  /** Separadores poco habituales o textos raros (se reportan, no frenan). */
  warnings: string[];
}

/**
 * Parte el texto de jugadores de un partido: «Ana / Beto vs Caro / Dani». Separadores admitidos:
 * « vs » entre parejas y «/» entre jugadores; también « - » y «,» (se avisa de que no son los
 * habituales). Limpia cada nombre y descarta los vacíos.
 */
export function parseMatchPlayers(text: string): ParsedPlayers {
  const warnings: string[] = [];
  const raw = cleanName(text);
  if (/\s-\s|,/.test(raw)) warnings.push("separador no habitual («-» o «,»)");
  const names = raw
    .split(/\s+vs\.?\s+|\s*\/\s*|\s+-\s+|\s*,\s*/i)
    .map(cleanName)
    .filter(Boolean);
  if (names.some((n) => /\bvs\.?\b/i.test(n))) warnings.push("«vs» pegado a un nombre");
  return { names, warnings };
}

function uniqueByClient<T extends { clientId: string }>(xs: T[]): T[] {
  return [...new Map(xs.map((x) => [x.clientId, x])).values()];
}

/** Distancia de Damerau-Levenshtein (variante OSA): inserciones, borrados, cambios y transposiciones. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/**
 * ¿El texto (tipeo) se parece a ese nombre? Se compara contra el nombre completo y contra cada
 * palabra o par de palabras seguidas (apellidos compuestos): distancia ≤1 hasta 5 letras y ≤2 con
 * más. Textos de menos de 4 letras nunca coinciden de forma aproximada.
 */
export function fuzzyNameMatch(query: string, name: string): boolean {
  const q = normalizeName(query);
  if (q.replace(/ /g, "").length < 4) return false;
  const limit = q.length <= 5 ? 1 : 2;
  const words = normalizeName(name).split(" ");
  const k = q.split(" ").length;
  const targets = new Set([words.join(" ")]);
  for (const size of new Set([k, 1, 2]))
    for (let i = 0; i + size <= words.length; i++) targets.add(words.slice(i, i + size).join(" "));
  return [...targets].some((t) => editDistance(q, t) <= limit);
}

function resolveIn(name: string, pool: LinkCandidate[], fuzzy = false): NameResolution {
  const key = normalizeName(name);
  const pick = (found: LinkCandidate[]): NameResolution | null => {
    const u = uniqueByClient(found);
    if (u.length === 1) return { status: "ok", clientId: u[0].clientId, name: u[0].name };
    if (u.length > 1)
      return {
        status: "ambiguous",
        candidates: u.map((c) => ({ clientId: c.clientId, name: c.name })),
      };
    return null;
  };
  if (fuzzy) {
    const r = pick(pool.filter((c) => fuzzyNameMatch(name, c.name)));
    return r?.status === "ok" ? { ...r, approx: true } : (r ?? { status: "none" });
  }
  const exact = pool.filter((c) => normalizeName(c.name) === key);
  const byExact = pick(exact);
  if (byExact) return byExact;
  const byQuery = pool.filter((c) => matchesNameQuery(c.name, name));
  if (byQuery.length) return pick(byQuery)!;
  // Apellido único: la última palabra del nombre coincide con lo escrito.
  const bySurname = pool.filter((c) => normalizeName(c.name).split(" ").at(-1) === key);
  return pick(bySurname) ?? { status: "none" };
}

export interface CategoryHints {
  modality?: "SINGLE" | "DOBLE" | "DOBLE_MIXTO";
  level?: "PRIMERA" | "INTERMEDIA" | "SEGUNDA" | "TERCERA";
}

/**
 * Pistas de modalidad y nivel en un texto libre de categoría, tolerante: «1ra», «Primera»,
 * «Single Primera», «Dobles Int.», «doble mixto 2da». Lo que no se reconoce queda sin definir.
 */
export function categoryHints(text: string | null | undefined): CategoryHints {
  const t = normalizeName(text ?? "");
  const h: CategoryHints = {};
  if (/\bmixto/.test(t)) h.modality = "DOBLE_MIXTO";
  else if (/\bdobles?\b/.test(t)) h.modality = "DOBLE";
  else if (/\bsingles?\b/.test(t)) h.modality = "SINGLE";
  if (/\b(1|1ra|1era|primera|primer)\b/.test(t)) h.level = "PRIMERA";
  else if (/\b(int|inter|intermedia)\b\.?/.test(t)) h.level = "INTERMEDIA";
  else if (/\b(2|2da|segunda)\b/.test(t)) h.level = "SEGUNDA";
  else if (/\b(3|3ra|3era|tercera)\b/.test(t)) h.level = "TERCERA";
  return h;
}

/** ¿La inscripción es compatible con las pistas del label? Sin pistas, nunca (no desambigua). */
export function categoryMatchesLabel(e: EntryCategory, label: string | null | undefined): boolean {
  const want = categoryHints(label);
  if (!want.modality && !want.level) return false;
  const text = categoryHints(e.category);
  const modality = e.modality ?? text.modality;
  const level = e.level ?? text.level;
  if (want.modality && modality !== want.modality) return false;
  if (want.level && level !== want.level) return false;
  return true;
}

/**
 * Resuelve un nombre contra los inscriptos: primero igualdad normalizada, luego coincidencia por
 * palabras (`matchesNameQuery`) y por apellido único. Si hay etiqueta de categoría, se busca primero
 * entre los inscriptos de esa categoría y, si no hay ninguno, entre todos.
 */
export function resolvePlayerName(
  name: string,
  candidates: LinkCandidate[],
  label?: string | null,
  /** Último paso, sólo contra `candidates`: tipeos (ver `fuzzyNameMatch`). Los exactos van primero. */
  fuzzy = false,
): NameResolution {
  const inCategory = candidates.filter((c) =>
    c.categories.some((k) => categoryMatchesLabel(k, label)),
  );
  if (inCategory.length) {
    const r = resolveIn(name, inCategory);
    if (r.status !== "none") return r;
  }
  const r = resolveIn(name, candidates);
  if (r.status !== "none" || !fuzzy) return r;
  if (inCategory.length) {
    const f = resolveIn(name, inCategory, true);
    if (f.status !== "none") return f;
  }
  return resolveIn(name, candidates, true);
}

export type LinkResult =
  | { ok: true; clientIds: string[]; names: string[]; warnings: string[]; approx: string[] }
  | { ok: false; reason: string; warnings: string[]; unresolved: string[] };

/** Decide si un partido se puede vincular: todos sus nombres resueltos, 2 a 4, sin repetidos. */
export function linkMatchPlayers(
  text: string,
  candidates: LinkCandidate[],
  label?: string | null,
): LinkResult {
  const { names, warnings } = parseMatchPlayers(text);
  if (names.length < 2)
    return {
      ok: false,
      reason: `NO RESUELTO: hay menos de 2 nombres («${text}»)`,
      warnings,
      unresolved: [],
    };
  if (names.length > MATCH_MAX_PLAYERS)
    return {
      ok: false,
      reason: `NO RESUELTO: ${names.length} nombres (máximo ${MATCH_MAX_PLAYERS})`,
      warnings,
      unresolved: [],
    };
  const problems: string[] = [];
  const unresolved: string[] = [];
  const approx: string[] = [];
  const clientIds: string[] = [];
  const resolved: string[] = [];
  for (const n of names) {
    const r = resolvePlayerName(n, candidates, label, true);
    if (r.status === "ok") {
      clientIds.push(r.clientId);
      resolved.push(r.name);
      if (r.approx) approx.push(`${n} -> ${r.name}`);
    } else if (r.status === "none") {
      unresolved.push(n);
      problems.push(`«${n}»: sin coincidencias entre los inscriptos`);
    } else problems.push(`«${n}»: ambiguo (${r.candidates.map((c) => c.name).join(" | ")})`);
  }
  if (problems.length)
    return { ok: false, reason: `NO RESUELTO: ${problems.join("; ")}`, warnings, unresolved };
  if (new Set(clientIds).size !== clientIds.length)
    return {
      ok: false,
      reason: "NO RESUELTO: el mismo jugador aparece repetido",
      warnings,
      unresolved: [],
    };
  return {
    ok: true,
    clientIds,
    names: resolved,
    approx,
    warnings: [...warnings, ...approx.map((a) => `aprox: ${a}`)],
  };
}
