import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getIronSession, type SessionOptions } from "iron-session";
import type { Role } from "@/domain/types";
import { assertRole, loadSessionUser, type SessionUser } from "./auth";
import { AppError } from "./errors";

export interface SessionData {
  userId?: string;
}

export const SESSION_COOKIE = "ot_session";

export function sessionOptions(): SessionOptions {
  const password = process.env.SESSION_SECRET ?? "";
  if (password.length < 32) {
    throw new Error("SESSION_SECRET debe tener al menos 32 caracteres (ver .env.example).");
  }
  return {
    password,
    cookieName: SESSION_COOKIE,
    ttl: 60 * 60 * 12,
    cookieOptions: {
      httpOnly: true,
      sameSite: "lax",
      // `secure` sólo si se sirve por HTTPS: siempre en Vercel; en otro entorno, con COOKIE_SECURE=true.
      secure: process.env.COOKIE_SECURE === "true" || !!process.env.VERCEL,
    },
  };
}

export async function getSession() {
  return getIronSession<SessionData>(await cookies(), sessionOptions());
}

export async function startSession(userId: string) {
  const session = await getSession();
  session.userId = userId;
  await session.save();
}

export async function endSession() {
  const session = await getSession();
  session.destroy();
}

/** Usuario de la sesión actual (o null). Recarga desde DB: un usuario desactivado pierde acceso ya. */
export async function getCurrentUser(): Promise<SessionUser | null> {
  const session = await getSession();
  if (!session.userId) return null;
  return loadSessionUser(session.userId);
}

/** Para Server Actions / route handlers: lanza AppError si no hay sesión. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) throw new AppError("UNAUTHENTICATED", "Tenés que iniciar sesión.");
  return user;
}

export async function requireRole(...roles: Role[]): Promise<SessionUser> {
  return assertRole(await requireUser(), ...roles);
}

/** Para páginas (Server Components): redirige en lugar de lanzar. */
export async function requirePageUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

export async function requirePageRole(...roles: Role[]): Promise<SessionUser> {
  const user = await requirePageUser();
  if (!roles.includes(user.role)) redirect("/");
  return user;
}
