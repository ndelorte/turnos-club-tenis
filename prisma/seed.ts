import { PrismaClient } from "@prisma/client";
import { seedDatabase, seedProductionAdmin } from "../src/server/seed";

const prisma = new PrismaClient();

/**
 * Desarrollo: canchas, horarios, tarifas y usuarios de ejemplo (admin/recepcion).
 * Producción (NODE_ENV=production o SEED_ADMIN_PASSWORD definida): sólo crea el administrador con
 * SEED_ADMIN_USERNAME (default "admin") y SEED_ADMIN_PASSWORD (obligatoria, mínimo 12 caracteres).
 */
async function main() {
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (password || process.env.NODE_ENV === "production") {
    if (!password)
      throw new Error("En producción definí SEED_ADMIN_PASSWORD (mínimo 12 caracteres).");
    const created = await seedProductionAdmin(
      prisma,
      process.env.SEED_ADMIN_USERNAME ?? "admin",
      password,
    );
    console.log(
      created
        ? "Seed OK: base inicial y administrador creado."
        : "Seed OK: el administrador ya existía.",
    );
    return;
  }
  await seedDatabase(prisma);
  console.log("Seed OK: canchas, horarios, tarifas, plantillas y usuarios admin/recepcion.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
