/**
 * Crea y siembra una base limpia para los tests e2e: el schema fijo `e2e` dentro de la rama `test`
 * de Neon (se recrea en cada corrida). Nunca toca la base de desarrollo.
 */
import { createSchema, dropSchema, testBaseUrl } from "../helpers/test-db";
import { E2E_SCHEMA } from "./e2e-env";

async function main() {
  // El servidor e2e recibe DATABASE_URL = schema `e2e` de la rama test: se exige que sea exactamente eso.
  const target = new URL(process.env.DATABASE_URL ?? "");
  if (
    target.hostname.replace("-pooler", "") !== testBaseUrl().hostname.replace("-pooler", "") ||
    target.searchParams.get("schema") !== E2E_SCHEMA
  )
    throw new Error("Los e2e sólo pueden correr en el schema `e2e` de la rama de tests.");
  await dropSchema(E2E_SCHEMA);
  const url = await createSchema(E2E_SCHEMA);
  process.env.DATABASE_URL = url;
  process.env.DIRECT_URL = url;
  const { PrismaClient } = await import("@prisma/client");
  const { seedDatabase } = await import("../../src/server/seed");
  const prisma = new PrismaClient();
  await seedDatabase(prisma);
  await prisma.$disconnect();
  console.log("e2e DB lista");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
