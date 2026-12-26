/**
 * Actualización segura de la base: 1) backup (si falla, se aborta), 2) `prisma migrate deploy`,
 * 3) chequeo de integridad (cantidad de filas antes/después de las tablas con dinero y turnos).
 * Si alguna cantidad baja, se avisa y se imprimen las instrucciones para restaurar el backup.
 *
 *   npm run db:migrate:safe
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { backupDatabase, delegate } from "./backup";

export const CHECKED_TABLES = [
  "Booking",
  "Payment",
  "BuffetSale",
  "RecurringSeries",
  "Client",
] as const;
export type Counts = Record<(typeof CHECKED_TABLES)[number], number>;

/** Cuenta filas (la tabla puede no existir todavía en una base nueva -> 0; cualquier otro error se propaga). */
export async function countRows(prisma: PrismaClient): Promise<Counts> {
  const out = {} as Counts;
  for (const t of CHECKED_TABLES) {
    try {
      out[t] = await delegate(prisma, t).count();
    } catch (e) {
      if ((e as { code?: string }).code !== "P2021") throw e; // P2021: la tabla no existe
      out[t] = 0;
    }
  }
  return out;
}

/** Tablas cuya cantidad de filas bajó después de migrar. */
export function droppedTables(before: Counts, after: Counts): string[] {
  return CHECKED_TABLES.filter((t) => after[t] < before[t]).map(
    (t) => `${t}: ${before[t]} -> ${after[t]}`,
  );
}

export function restoreInstructions(backupFile: string): string {
  return [
    "",
    "!! La migración PERDIÓ datos. Para recuperarlos (elegí una):",
    "   A. Consola de Neon > Restore: volver la rama al instante previo a esta actualización (es inmediato).",
    `   B. Desde el backup: ${backupFile}`,
    "      1. Detené la app.",
    "      2. Creá una rama/base vacía, apuntá DATABASE_URL y DIRECT_URL ahí y corré `npx prisma migrate deploy`",
    "         con la versión ANTERIOR de la app (el backup sólo se restaura con el mismo esquema).",
    `      3. npm run restore -- "${backupFile}"`,
    "   Avisá del problema antes de volver a intentar la actualización.",
  ].join("\n");
}

async function main() {
  const prisma = new PrismaClient({
    datasourceUrl: process.env.DIRECT_URL ?? process.env.DATABASE_URL,
  });
  let backupFile: string;
  try {
    console.log("1/3 Backup previo…");
    backupFile = await backupDatabase(prisma, path.resolve(process.cwd(), "backups"));
    console.log(`    OK: ${backupFile}`);
  } catch (e) {
    console.error("No se pudo hacer el backup: se ABORTA la actualización (no se tocó la base).");
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  }
  const before = await countRows(prisma);
  await prisma.$disconnect();

  console.log("2/3 Aplicando migraciones (prisma migrate deploy)…");
  try {
    execFileSync("npx", ["prisma", "migrate", "deploy"], { stdio: "inherit" });
  } catch {
    console.error("\nLa migración falló.");
    console.error(restoreInstructions(backupFile));
    process.exit(1);
  }

  console.log("3/3 Chequeo de integridad…");
  const after = new PrismaClient({
    datasourceUrl: process.env.DIRECT_URL ?? process.env.DATABASE_URL,
  });
  const counts = await countRows(after);
  await after.$disconnect();
  const dropped = droppedTables(before, counts);
  if (dropped.length) {
    console.error(`Se perdieron filas: ${dropped.join(", ")}`);
    console.error(restoreInstructions(backupFile));
    process.exit(1);
  }
  console.log(
    "    OK: " + CHECKED_TABLES.map((t) => `${t} ${before[t]} -> ${counts[t]}`).join(" · "),
  );
  console.log("Actualización terminada.");
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
