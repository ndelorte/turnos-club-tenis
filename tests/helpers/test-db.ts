import { PrismaClient } from "@prisma/client";
import { migrationStatements } from "./migrate";

/** Conexión directa (sin pooler) a la rama `test` de Neon: usa search_path, que el pooler no respeta. */
export function testBaseUrl(): URL {
  const raw = process.env.TEST_DIRECT_URL;
  if (!raw)
    throw new Error("Falta TEST_DIRECT_URL en .env (rama `test` de Neon, conexión directa).");
  const u = new URL(raw);
  // Neon suspende la rama sin uso y el primer arranque puede tardar más que los 5 s de Prisma.
  if (!u.searchParams.has("connect_timeout")) u.searchParams.set("connect_timeout", "30");
  return u;
}

/** Los tests vacían y recrean tablas: jamás pueden apuntar a la base de desarrollo o producción. */
export function assertTestDbIsNotDev(): void {
  const test = testBaseUrl().hostname.replace("-pooler", "");
  for (const k of ["DATABASE_URL", "DIRECT_URL"]) {
    const v = process.env[k];
    if (v && new URL(v).hostname.replace("-pooler", "") === test)
      throw new Error(
        `TEST_DIRECT_URL apunta a la misma base que ${k}. Los tests no pueden correr ahí.`,
      );
  }
}

/** URL de un schema propio dentro de la base de tests. */
export function schemaUrl(schema: string, connectionLimit = 3): string {
  const u = testBaseUrl();
  u.searchParams.set("schema", schema);
  u.searchParams.set("connection_limit", String(connectionLimit));
  return u.toString();
}

export const SCHEMA_PREFIX = "t_";

export function adminClient(): PrismaClient {
  const u = testBaseUrl();
  u.searchParams.set("connection_limit", "1");
  return new PrismaClient({ datasourceUrl: u.toString() });
}

/**
 * Crea un schema nuevo en la base de tests. Con `migrate`, le aplica las migraciones; si no, queda
 * vacío (sin tablas). Prisma califica sus propias consultas con el schema pero no fija el search_path:
 * el SQL crudo de las migraciones lo necesita, y SET LOCAL sólo vale dentro de una transacción.
 */
export async function createSchema(
  schema: string,
  opts: { migrate?: boolean } = {},
): Promise<string> {
  const admin = adminClient();
  await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  await admin.$disconnect();
  const url = schemaUrl(schema);
  if (opts.migrate ?? true) {
    const prisma = new PrismaClient({ datasourceUrl: url });
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", public`);
        for (const stmt of migrationStatements()) await tx.$executeRawUnsafe(stmt);
      },
      { timeout: 120_000, maxWait: 30_000 },
    );
    await prisma.$disconnect();
  }
  return url;
}

export async function dropSchema(schema: string): Promise<void> {
  const admin = adminClient();
  await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await admin.$disconnect();
}
