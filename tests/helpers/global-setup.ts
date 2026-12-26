import { assertTestDbIsNotDev, adminClient, SCHEMA_PREFIX } from "./test-db";

/**
 * Antes de toda la corrida: verifica que la base de tests no sea la de desarrollo, deja instalada
 * `btree_gist` en `public` (una sola vez por base: las EXCLUDE constraints de cada schema la usan) y
 * borra schemas de corridas anteriores que hayan quedado huérfanos.
 */
export default async function setup() {
  assertTestDbIsNotDev();
  const admin = adminClient();
  try {
    await admin.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public`);
    const old = await admin.$queryRawUnsafe<{ schema_name: string }[]>(
      `SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE '${SCHEMA_PREFIX.replace("_", "\\_")}%'`,
    );
    for (const { schema_name } of old)
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema_name}" CASCADE`);
  } finally {
    await admin.$disconnect();
  }
}
