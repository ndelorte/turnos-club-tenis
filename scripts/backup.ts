/**
 * Backup lógico de la base Postgres: una foto consistente de todas las tablas (una única transacción
 * REPEATABLE READ, segura incluso con la app en uso) en backups/turnos-AAAAMMDD-HHMMSS.json.gz.
 * No depende de pg_dump. Se restaura con `npm run restore -- <archivo>` sobre una base vacía.
 * Uso: npm run backup [-- --keep 30]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { Prisma, PrismaClient } from "@prisma/client";

export const SNAPSHOT_VERSION = 1;
/** Estado transitorio de seguridad (intentos de login): no se respalda ni se restaura. */
const EXCLUDED = new Set(["LoginThrottle"]);

export type Row = Record<string, unknown>;
export interface Snapshot {
  version: number;
  createdAt: string;
  /** Huella del modelo de datos: un backup sólo se restaura en una base con el mismo esquema. */
  schemaHash: string;
  tables: Record<string, Row[]>;
}
export interface Delegate {
  findMany(args?: object): Promise<Row[]>;
  createMany(args: { data: Row[] }): Promise<{ count: number }>;
  count(): Promise<number>;
}
export type Client = PrismaClient | Prisma.TransactionClient;

export const delegate = (c: Client, model: string): Delegate =>
  (c as unknown as Record<string, Delegate>)[model[0].toLowerCase() + model.slice(1)];

const models = () => Prisma.dmmf.datamodel.models.filter((m) => !EXCLUDED.has(m.name));

/** Modelos con sus dependencias (claves foráneas) primero: orden válido para insertar. */
export function restoreOrder(): string[] {
  const all = models();
  const names = new Set(all.map((m) => m.name));
  const deps = new Map(
    all.map((m) => [
      m.name,
      m.fields
        .filter((f) => f.kind === "object" && (f.relationFromFields?.length ?? 0) > 0)
        .map((f) => f.type)
        .filter((t) => t !== m.name && names.has(t)),
    ]),
  );
  const out: string[] = [];
  const visiting = new Set<string>();
  const visit = (n: string) => {
    if (out.includes(n)) return;
    if (visiting.has(n)) throw new Error(`Dependencia circular entre modelos: ${n}`);
    visiting.add(n);
    for (const d of deps.get(n) ?? []) visit(d);
    visiting.delete(n);
    out.push(n);
  };
  all.forEach((m) => visit(m.name));
  return out;
}

export function schemaHash(): string {
  const shape = models()
    .map((m) => ({
      name: m.name,
      fields: m.fields.map(
        (f) => `${f.name}:${f.type}${f.isList ? "[]" : ""}${f.isRequired ? "" : "?"}`,
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return crypto.createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 16);
}

export function backupFileName(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `turnos-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.json.gz`;
}

/** Foto consistente de todas las tablas (una sola transacción REPEATABLE READ). */
export async function exportSnapshot(prisma: PrismaClient, now = new Date()): Promise<Snapshot> {
  const byName = new Map(models().map((m) => [m.name, m]));
  return prisma.$transaction(
    async (tx) => {
      const tables: Record<string, Row[]> = {};
      for (const name of restoreOrder()) {
        const m = byName.get(name)!;
        const keys = m.primaryKey?.fields ?? m.fields.filter((f) => f.isId).map((f) => f.name);
        tables[name] = await delegate(tx, name).findMany({
          orderBy: keys.map((k) => ({ [k]: "asc" })),
        });
      }
      return {
        version: SNAPSHOT_VERSION,
        createdAt: now.toISOString(),
        schemaHash: schemaHash(),
        tables,
      };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: 300_000,
      maxWait: 30_000,
    },
  );
}

export async function backupDatabase(
  prisma: PrismaClient,
  dir: string,
  opts: { now?: Date; keep?: number } = {},
): Promise<string> {
  fs.mkdirSync(dir, { recursive: true });
  const now = opts.now ?? new Date();
  const target = path.resolve(dir, backupFileName(now));
  if (fs.existsSync(target)) throw new Error(`Ya existe el backup ${target}`);
  const snapshot = await exportSnapshot(prisma, now);
  // Se escribe a un temporal y se renombra: un corte a mitad no deja un backup a medias.
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, zlib.gzipSync(JSON.stringify(snapshot)));
  fs.renameSync(tmp, target);
  if (opts.keep && opts.keep > 0) {
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^turnos-\d{8}-\d{6}\.json\.gz$/.test(f))
      .sort();
    for (const old of files.slice(0, Math.max(0, files.length - opts.keep))) {
      fs.rmSync(path.join(dir, old));
    }
  }
  return target;
}

async function main() {
  const keepIdx = process.argv.indexOf("--keep");
  const keep = keepIdx > -1 ? Number(process.argv[keepIdx + 1]) : 0;
  // Conexión directa (sin pooler) si está disponible.
  const prisma = new PrismaClient({
    datasourceUrl: process.env.DIRECT_URL ?? process.env.DATABASE_URL,
  });
  try {
    const file = await backupDatabase(prisma, path.resolve(process.cwd(), "backups"), { keep });
    console.log(`Backup creado: ${file}`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
