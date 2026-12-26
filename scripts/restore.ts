/**
 * Restaura un backup (`npm run backup`) en una base VACÍA con el mismo esquema (migraciones
 * aplicadas, sin datos). Se niega a escribir sobre una base con datos.
 * Uso: npm run restore -- backups/turnos-AAAAMMDD-HHMMSS.json.gz
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  SNAPSHOT_VERSION,
  delegate,
  restoreOrder,
  schemaHash,
  type Row,
  type Snapshot,
} from "./backup";

const CHUNK = 500;

export function readSnapshot(file: string): Snapshot {
  const snap = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8")) as Snapshot;
  if (snap.version !== SNAPSHOT_VERSION)
    throw new Error(`Versión de backup no soportada: ${snap.version}`);
  return snap;
}

/** Los backups guardan las fechas como texto ISO: se vuelven a convertir según el tipo de la columna. */
function revive(model: string, rows: Row[]): Row[] {
  const dates = Prisma.dmmf.datamodel.models
    .find((m) => m.name === model)!
    .fields.filter((f) => f.kind === "scalar" && f.type === "DateTime")
    .map((f) => f.name);
  return rows.map((r) => {
    const out = { ...r };
    for (const k of dates) if (typeof out[k] === "string") out[k] = new Date(out[k] as string);
    return out;
  });
}

export async function restoreSnapshot(
  prisma: PrismaClient,
  file: string,
): Promise<Record<string, number>> {
  const snap = readSnapshot(file);
  if (snap.schemaHash !== schemaHash())
    throw new Error(
      "El backup es de otra versión del modelo de datos. Aplicá las migraciones de esa versión de la app antes de restaurar.",
    );
  const order = restoreOrder();
  for (const m of order) {
    if ((await delegate(prisma, m).count()) > 0)
      throw new Error(
        `La base de destino no está vacía (${m} tiene datos). Restaurá sobre una base nueva con las migraciones aplicadas.`,
      );
  }
  const counts: Record<string, number> = {};
  await prisma.$transaction(
    async (tx) => {
      for (const m of order) {
        const rows = revive(m, snap.tables[m] ?? []);
        for (let i = 0; i < rows.length; i += CHUNK)
          await delegate(tx, m).createMany({ data: rows.slice(i, i + CHUNK) });
        counts[m] = rows.length;
      }
    },
    { timeout: 300_000, maxWait: 30_000 },
  );
  for (const m of order) {
    const n = await delegate(prisma, m).count();
    if (n !== counts[m])
      throw new Error(`Restauración incompleta: ${m} tiene ${n} y debía tener ${counts[m]}.`);
  }
  return counts;
}

async function main() {
  const file = process.argv[2];
  if (!file) {
    console.error("Uso: npm run restore -- backups/turnos-AAAAMMDD-HHMMSS.json.gz");
    process.exit(1);
  }
  const prisma = new PrismaClient({
    datasourceUrl: process.env.DIRECT_URL ?? process.env.DATABASE_URL,
  });
  try {
    const counts = await restoreSnapshot(prisma, path.resolve(process.cwd(), file));
    console.log("Restauración terminada:");
    for (const [m, n] of Object.entries(counts)) if (n) console.log(`  ${m}: ${n}`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
