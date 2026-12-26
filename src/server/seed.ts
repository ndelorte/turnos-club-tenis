import type { PrismaClient } from "@prisma/client";
import { isGuessablePassword } from "@/domain/password";
import { DEFAULT_OPENING_HOURS } from "@/domain/schedule";
import { hashPassword } from "./auth";
import { SETTING_DEFAULTS } from "./settings";
import { extendHorizon } from "./recurring";

export interface SeedOptions {
  /** Si false, no crea usuarios de ejemplo (útil en tests). */
  users?: boolean;
}

/** Idempotente: se puede correr varias veces sin duplicar. */
export async function seedDatabase(prisma: PrismaClient, opts: SeedOptions = {}) {
  for (let n = 1; n <= 4; n++) {
    await prisma.court.upsert({
      where: { number: n },
      update: {},
      create: { number: n, name: `Cancha ${n}` },
    });
  }
  for (const h of DEFAULT_OPENING_HOURS) {
    await prisma.openingHours.upsert({ where: { weekday: h.weekday }, update: {}, create: h });
  }
  for (const [key, value] of Object.entries(SETTING_DEFAULTS)) {
    await prisma.setting.upsert({ where: { key }, update: {}, create: { key, value } });
  }
  if (opts.users !== false) {
    const users = [
      { username: "admin", name: "Administrador", role: "ADMIN", password: "admin123" },
      { username: "recepcion", name: "Recepción", role: "RECEPCION", password: "recepcion123" },
    ];
    for (const u of users) {
      const exists = await prisma.user.findUnique({ where: { username: u.username } });
      if (!exists) {
        await prisma.user.create({
          data: {
            username: u.username,
            name: u.name,
            role: u.role,
            passwordHash: await hashPassword(u.password),
            mustChangePassword: true,
          },
        });
      }
    }
  }
  await extendHorizon();
}

/**
 * Producción: crea (si no existe) un único ADMIN con la contraseña que se indique, sin usuarios de
 * ejemplo. Rechaza contraseñas cortas o conocidas. El resto de los usuarios se crean desde la app.
 */
export async function seedProductionAdmin(
  prisma: PrismaClient,
  username: string,
  password: string,
) {
  // Misma regla que el alta de usuarios de la app (el login normaliza a minúsculas).
  if (!/^[a-z0-9._-]{3,}$/.test(username))
    throw new Error(
      "El usuario debe tener al menos 3 caracteres y sólo admite minúsculas, números, punto, guión y guión bajo (sin espacios).",
    );
  if (password.length < 12 || isGuessablePassword(password, username))
    throw new Error(
      "La contraseña del administrador debe tener al menos 12 caracteres y no ser fácil de adivinar.",
    );
  await seedDatabase(prisma, { users: false });
  const exists = await prisma.user.findUnique({ where: { username } });
  if (exists) return false;
  await prisma.user.create({
    data: {
      username,
      name: "Administrador",
      role: "ADMIN",
      passwordHash: await hashPassword(password),
      mustChangePassword: true,
    },
  });
  return true;
}
