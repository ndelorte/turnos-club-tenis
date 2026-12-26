import { db } from "@/server/db";
import { seedDatabase } from "@/server/seed";
import type { SessionUser } from "@/server/auth";

/** Por defecto los tests habilitan los 3 medios (el default del club es sólo EF + MP). */
export async function seedTestDb(opts: { methods?: string } = {}) {
  await seedDatabase(db);
  await db.setting.upsert({
    where: { key: "payment_methods_enabled" },
    update: { value: opts.methods ?? "EFECTIVO,TRANSFERENCIA,MERCADOPAGO" },
    create: {
      key: "payment_methods_enabled",
      value: opts.methods ?? "EFECTIVO,TRANSFERENCIA,MERCADOPAGO",
    },
  });
  const admin = await db.user.findUniqueOrThrow({ where: { username: "admin" } });
  const recep = await db.user.findUniqueOrThrow({ where: { username: "recepcion" } });
  const coordRow = await db.user.upsert({
    where: { username: "coordinadora" },
    update: {},
    create: {
      username: "coordinadora",
      name: "Coordinadora",
      passwordHash: recep.passwordHash,
      role: "COORD_TORNEOS",
    },
  });
  const asUser = (u: typeof admin): SessionUser => ({
    id: u.id,
    username: u.username,
    name: u.name,
    role: u.role as SessionUser["role"],
  });
  const courts = await db.court.findMany({ orderBy: { number: "asc" } });
  return { admin: asUser(admin), recep: asUser(recep), coord: asUser(coordRow), courts };
}
