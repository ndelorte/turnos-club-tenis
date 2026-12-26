import bcrypt from "bcryptjs";
import { isGuessablePassword } from "@/domain/password";
import type { Role } from "@/domain/types";
import { db, writeTx } from "./db";
import { AppError, forbidden, validation } from "./errors";
import { audit } from "./audit";

export interface SessionUser {
  id: string;
  username: string;
  name: string;
  role: Role;
}

const ROUNDS = process.env.NODE_ENV === "test" ? 4 : 10;

export const hashPassword = (plain: string) => bcrypt.hash(plain, ROUNDS);

/** Regla única para alta, restablecimiento y cambio de contraseña. */
export function assertPasswordAllowed(password: string, username: string) {
  if (password.length < 8) throw validation("La contraseña debe tener al menos 8 caracteres.");
  if (isGuessablePassword(password, username)) {
    throw validation(
      "Esa contraseña es fácil de adivinar. No uses sólo números, tu usuario ni palabras como «admin» o «tenis».",
    );
  }
}

/**
 * Hash de un texto al azar descartado (no abre ninguna cuenta). Se compara contra él cuando el
 * usuario no existe: así la respuesta tarda lo mismo y no se delata.
 */
const DECOY_HASH = "$2a$10$/MNVSd38VfvIEqmraA7YsOt1Fwli7urudYMMtxBtMqrulZZ9GNMrC";

/** Valida usuario/contraseña. Mensaje genérico para no filtrar si el usuario existe. */
export async function authenticate(username: string, password: string): Promise<SessionUser> {
  const user = await db.user.findUnique({ where: { username: username.trim().toLowerCase() } });
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DECOY_HASH);
  if (!user || !ok || !user.active) {
    throw new AppError("INVALID_CREDENTIALS", "Usuario o contraseña incorrectos.");
  }
  return { id: user.id, username: user.username, name: user.name, role: user.role as Role };
}

/** Recarga el usuario desde la DB (rol vigente, activo). null si no existe o está inactivo. */
export async function loadSessionUser(userId: string): Promise<SessionUser | null> {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user || !user.active) return null;
  return { id: user.id, username: user.username, name: user.name, role: user.role as Role };
}

export function assertAuthenticated(actor: SessionUser | null | undefined): SessionUser {
  if (!actor) throw new AppError("UNAUTHENTICATED", "Tenés que iniciar sesión.");
  return actor;
}

/** Chequeo de rol puro: lo usan todos los servicios (el rol se verifica SIEMPRE en el servidor). */
export function assertRole(actor: SessionUser | null | undefined, ...roles: Role[]): SessionUser {
  const user = assertAuthenticated(actor);
  if (!roles.includes(user.role)) throw forbidden();
  return user;
}

/** Armar/editar torneos: ADMIN y coordinadora de torneos (recepción sólo los ve). */
export const assertTournamentManager = (actor: SessionUser | null | undefined) =>
  assertRole(actor, "ADMIN", "COORD_TORNEOS");

export const assertAdmin = (actor: SessionUser | null | undefined) => assertRole(actor, "ADMIN");

export async function changeOwnPassword(
  actor: SessionUser,
  currentPassword: string,
  newPassword: string,
) {
  assertAuthenticated(actor);
  const user = await db.user.findUnique({ where: { id: actor.id } });
  if (!user || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw new AppError("INVALID_CREDENTIALS", "La contraseña actual es incorrecta.");
  }
  assertPasswordAllowed(newPassword, user.username);
  await writeTx(async (tx) => {
    await tx.user.update({
      where: { id: actor.id },
      data: { passwordHash: await hashPassword(newPassword), mustChangePassword: false },
    });
    await audit(tx, actor.id, "PASSWORD_CHANGE", "User", actor.id);
  });
}

export async function mustChangePassword(userId: string): Promise<boolean> {
  const u = await db.user.findUnique({
    where: { id: userId },
    select: { mustChangePassword: true },
  });
  return !!u?.mustChangePassword;
}
