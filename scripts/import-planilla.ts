/**
 * Importa la planilla actual del club (docs/migracion/planilla-*.json): profesores, clientes de
 * fijos, series semanales y catálogo del buffet. Usa los servicios normales (con reporte de
 * conflictos) y es idempotente: volver a correrlo no duplica nada.
 *
 *   npm run import:planilla -- docs/migracion/planilla-ejemplo.json [--dry-run] [--from YYYY-MM-DD]
 *       [--coach-grupal "<nombre>"] [--permitir-a-definir]
 */
import fs from "node:fs";
import path from "node:path";
import {
  hhmmToMin,
  isValidDateStr,
  todayInClub,
  WEEKDAY_NAMES,
  minToHHmm,
} from "../src/domain/time";
import { db } from "../src/server/db";
import type { SessionUser } from "../src/server/auth";
import { upsertCatalogItem } from "../src/server/buffet";
import { createCoach } from "../src/server/coaches";
import { createClient } from "../src/server/clients";
import { createSeries } from "../src/server/recurring";

export interface PlanillaSeries {
  nombre: string;
  tipo: "FIJO" | "CLASE_PARTICULAR" | "CLASE_GRUPAL";
  cancha: number;
  weekday: number;
  desde: string;
  hasta: string;
  semanas?: number;
  /** Profesor de la serie (clases grupales y particulares). */
  profesor?: string;
}
export interface Planilla {
  profesores?: string[];
  series: PlanillaSeries[];
  buffet?: { item: string; precio: number }[];
}

export type SeriesStatus =
  "creada" | "existente" | "conflictos" | "error" | "nueva (dry-run)" | "sin profesor";
export interface ImportSummary {
  dryRun: boolean;
  coachesCreated: string[];
  clientsCreated: string[];
  series: {
    nombre: string;
    tipo: string;
    detalle: string;
    status: SeriesStatus;
    message?: string;
  }[];
  buffetCreated: number;
  buffetExisting: number;
  warnings: string[];
  /** Series grupales sin profesor asignado (ni `profesor` ni --coach-grupal). */
  missingGroupCoach: string[];
}

export const PLACEHOLDER_COACH = "A definir";
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export async function importPlanilla(
  actor: SessionUser,
  data: Planilla,
  opts: {
    dryRun?: boolean;
    from?: string;
    now?: Date;
    /** Profesor por defecto de las clases grupales (--coach-grupal). */
    coachGrupal?: string;
    /** Permite crear el profesor placeholder "A definir" (--permitir-a-definir). */
    permitirADefinir?: boolean;
  } = {},
): Promise<ImportSummary> {
  const dryRun = !!opts.dryRun;
  const from = opts.from ?? todayInClub(opts.now);
  if (!isValidDateStr(from)) throw new Error(`Fecha --from inválida: ${from}`);
  const summary: ImportSummary = {
    dryRun,
    coachesCreated: [],
    clientsCreated: [],
    series: [],
    buffetCreated: 0,
    buffetExisting: 0,
    warnings: [],
    missingGroupCoach: [],
  };

  const groupCoachName = (s: PlanillaSeries): string | null =>
    s.profesor?.trim() ||
    opts.coachGrupal?.trim() ||
    (opts.permitirADefinir ? PLACEHOLDER_COACH : null);
  summary.missingGroupCoach = data.series
    .filter((s) => s.tipo === "CLASE_GRUPAL" && !groupCoachName(s))
    .map(
      (s) =>
        `${s.nombre} (${WEEKDAY_NAMES[s.weekday] ?? "?"} ${s.desde}–${s.hasta}, cancha ${s.cancha})`,
    );
  if (summary.missingGroupCoach.length && !dryRun) {
    // No se crea nada: sin profesor real las clases grupales quedarían mal asignadas.
    throw new Error(
      `Faltan profesores para ${summary.missingGroupCoach.length} series de clases grupales:\n  - ${summary.missingGroupCoach.join("\n  - ")}\n` +
        `Indicá "profesor" en cada serie del JSON, usá --coach-grupal "<nombre>" o, si querés cargarlas ` +
        `con el profesor "${PLACEHOLDER_COACH}", agregá --permitir-a-definir.`,
    );
  }

  const coaches = new Map((await db.coach.findMany()).map((c) => [norm(c.name), c.id]));
  const clients = new Map((await db.client.findMany()).map((c) => [norm(c.name), c.id]));
  const courts = new Map((await db.court.findMany()).map((c) => [c.number, c.id]));

  const pendingCoaches = new Set<string>();
  const pendingClients = new Set<string>();

  async function coachId(name: string): Promise<string | null> {
    const k = norm(name);
    const hit = coaches.get(k);
    if (hit) return hit;
    if (dryRun) {
      if (!pendingCoaches.has(k)) summary.coachesCreated.push(name);
      pendingCoaches.add(k);
      return null;
    }
    summary.coachesCreated.push(name);
    const id = (await createCoach(actor, { name: name.trim() })).id;
    coaches.set(k, id);
    return id;
  }
  async function clientId(name: string): Promise<string | null> {
    const k = norm(name);
    const hit = clients.get(k);
    if (hit) return hit;
    if (dryRun) {
      if (!pendingClients.has(k)) summary.clientsCreated.push(name);
      pendingClients.add(k);
      return null;
    }
    summary.clientsCreated.push(name);
    const id = (await createClient(actor, { name: name.trim() })).id;
    clients.set(k, id);
    return id;
  }

  for (const p of data.profesores ?? []) await coachId(p);

  for (const s of data.series) {
    const startMin = hhmmToMin(s.desde);
    const endMin = hhmmToMin(s.hasta);
    const detalle = `${WEEKDAY_NAMES[s.weekday] ?? "?"} ${startMin !== null ? minToHHmm(startMin) : s.desde}–${endMin !== null ? minToHHmm(endMin) : s.hasta} · cancha ${s.cancha}`;
    const push = (status: SeriesStatus, message?: string) =>
      summary.series.push({ nombre: s.nombre, tipo: s.tipo, detalle, status, message });
    try {
      const courtId = courts.get(s.cancha);
      if (!courtId) throw new Error(`No existe la cancha ${s.cancha}`);
      if (startMin === null || endMin === null) throw new Error("Horario inválido");

      let client: string | null = null;
      let coach: string | null = null;
      let extra: Record<string, unknown> = {};
      if (s.tipo === "FIJO") {
        client = await clientId(s.nombre);
      } else if (s.tipo === "CLASE_PARTICULAR") {
        coach = await coachId(s.profesor?.trim() || s.nombre); // el bloque es del profesor; sin alumno
      } else {
        const name = groupCoachName(s);
        if (!name) {
          push("sin profesor", "falta el profesor (campo `profesor` o --coach-grupal)");
          continue;
        }
        coach = await coachId(name);
        if (
          name === PLACEHOLDER_COACH &&
          !summary.warnings.some((w) => w.includes(PLACEHOLDER_COACH))
        )
          summary.warnings.push(
            `Series cargadas con el profesor "${PLACEHOLDER_COACH}" (--permitir-a-definir): asignar el real en Fijos > editar serie.`,
          );
        const training = norm(s.nombre).includes("entrenamiento");
        extra = { capacity: 8, notes: s.nombre, billing: training ? "MENSUAL" : "POR_CLASE" };
      }

      // Idempotencia: misma serie activa ya cargada
      if ((client || s.tipo !== "FIJO") && courtId) {
        const dup = await db.recurringSeries.findFirst({
          where: {
            type: s.tipo,
            courtId,
            weekday: s.weekday,
            startMin,
            endMin,
            active: true,
            // Sólo los fijos se distinguen por cliente: en las clases la serie guarda la ficha del profesor.
            ...(s.tipo === "FIJO" ? { clientId: client } : { coachId: coach }),
          },
        });
        if (dup) {
          push("existente");
          continue;
        }
      }
      if (dryRun && ((s.tipo === "FIJO" && !client) || (s.tipo !== "FIJO" && !coach))) {
        push("nueva (dry-run)", "incluye clientes/profesores nuevos: conflictos sin verificar");
        continue;
      }
      const report = await createSeries(actor, {
        type: s.tipo,
        courtId,
        weekday: s.weekday,
        startMin,
        endMin,
        validFrom: from,
        clientId: client,
        coachId: coach,
        previewOnly: dryRun,
        ...extra,
      });
      if (report.conflicts.length && !report.applied) {
        push(
          "conflictos",
          `${report.conflicts.length} fechas en conflicto (ej. ${report.conflicts[0].date}); no se creó`,
        );
      } else if (dryRun) push("nueva (dry-run)");
      else push("creada", `${report.created} turnos`);
    } catch (e) {
      push("error", e instanceof Error ? e.message : String(e));
    }
  }

  for (const b of data.buffet ?? []) {
    if (dryRun) {
      const exists = await db.buffetItem.findUnique({
        where: { key: b.item.trim().toLowerCase() },
      });
      if (exists) summary.buffetExisting++;
      else summary.buffetCreated++;
      continue;
    }
    const r = await upsertCatalogItem(actor, b.item, b.precio);
    if (r.created) summary.buffetCreated++;
    else summary.buffetExisting++;
  }
  return summary;
}

function printSummary(s: ImportSummary) {
  const count = (st: SeriesStatus) => s.series.filter((x) => x.status === st).length;
  console.log(s.dryRun ? "== SIMULACRO (no se escribió nada) ==" : "== Importación terminada ==");
  console.log(
    `Profesores nuevos: ${s.coachesCreated.length}${s.coachesCreated.length ? ` (${s.coachesCreated.join(", ")})` : ""}`,
  );
  console.log(`Clientes nuevos: ${s.clientsCreated.length}`);
  console.log(
    `Series: ${s.series.length} (creadas ${count("creada")}, nuevas dry-run ${count("nueva (dry-run)")}, ya existentes ${count("existente")}, con conflictos ${count("conflictos")}, errores ${count("error")})`,
  );
  console.log(`Buffet: ${s.buffetCreated} artículos nuevos, ${s.buffetExisting} ya cargados`);
  if (s.missingGroupCoach.length) {
    console.log(`Series de clases grupales SIN profesor (${s.missingGroupCoach.length}):`);
    for (const m of s.missingGroupCoach) console.log(`  - ${m}`);
    console.log(
      '  Indicá "profesor" en el JSON, --coach-grupal "<nombre>" o --permitir-a-definir.',
    );
  }
  for (const x of s.series.filter((x) => ["conflictos", "error"].includes(x.status)))
    console.log(`  [${x.status}] ${x.nombre} (${x.tipo}) ${x.detalle}: ${x.message}`);
  for (const w of s.warnings) console.log(`AVISO: ${w}`);
}

async function main() {
  const args = process.argv.slice(2);
  const flagValue = (name: string) => {
    const i = args.indexOf(name);
    return i > -1 ? args[i + 1] : undefined;
  };
  const valueArgs = new Set(
    ["--from", "--coach-grupal"].map((f) => args.indexOf(f) + 1).filter((i) => i > 0),
  );
  const file = args.find((a, i) => !a.startsWith("--") && !valueArgs.has(i));
  if (!file) {
    console.error("Uso: npm run import:planilla -- <archivo.json> [--dry-run] [--from YYYY-MM-DD]");
    process.exit(1);
  }
  const from = flagValue("--from");
  const data = JSON.parse(fs.readFileSync(path.resolve(file), "utf8")) as Planilla;
  const admin = await db.user.findFirst({
    where: { role: "ADMIN", active: true },
    orderBy: { createdAt: "asc" },
  });
  if (!admin) throw new Error("No hay un usuario ADMIN activo (correr db:seed primero).");
  const actor: SessionUser = {
    id: admin.id,
    username: admin.username,
    name: admin.name,
    role: "ADMIN",
  };
  printSummary(
    await importPlanilla(actor, data, {
      dryRun: args.includes("--dry-run"),
      from,
      coachGrupal: flagValue("--coach-grupal"),
      permitirADefinir: args.includes("--permitir-a-definir"),
    }),
  );
}

if (require.main === module) {
  main()
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(() => db.$disconnect());
}
