import { randomBytes } from "node:crypto";
import { afterAll, beforeAll } from "vitest";
import {
  SCHEMA_PREFIX,
  assertTestDbIsNotDev,
  createSchema,
  dropSchema,
  schemaUrl,
} from "./test-db";

/**
 * Crea un schema de Postgres propio por archivo de test (en la rama `test` de Neon) y aplica las
 * migraciones. Corre antes de importar `@/server/db`, por eso DATABASE_URL se fija a nivel de módulo.
 */
assertTestDbIsNotDev();
const schema = `${SCHEMA_PREFIX}${randomBytes(6).toString("hex")}`;
process.env.DATABASE_URL = schemaUrl(schema);
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.DB_LOCK_NAMESPACE = schema; // cada archivo serializa sus escrituras por separado
process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-123456";

beforeAll(async () => {
  await createSchema(schema);
});

afterAll(async () => {
  await dropSchema(schema);
});
