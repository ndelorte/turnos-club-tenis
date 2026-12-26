import { LOGIN_LOCK, db, writeTx, type Tx } from "./db";

/**
 * Límite de intentos de login, persistente (la app corre en varias instancias). Dos topes en una
 * ventana de 10 minutos, cada uno bloquea 5 minutos:
 * - 5 intentos fallidos para un mismo usuario+IP;
 * - 30 para un mismo usuario desde cualquier IP (el que cambia de conexión no empieza de cero).
 *
 * El intento se anota ANTES de comparar la contraseña (`reserveLoginAttempt`) y se descuenta si era
 * correcta. Al revés, una ráfaga simultánea pasa entera antes de que se registre el primer fallo.
 */
export const MAX_FAILURES = 5;
export const MAX_USER_FAILURES = 30;
export const WINDOW_MS = 10 * 60_000;
export const BLOCK_MS = 5 * 60_000;
export const THROTTLE_MESSAGE = "Demasiados intentos, probá en unos minutos.";

const loginTx = <T>(fn: (tx: Tx) => Promise<T>) => writeTx(fn, { lock: LOGIN_LOCK });

const normalize = (username: string) => username.trim().toLowerCase();

export function loginKey(username: string, ip: string): string {
  return `${normalize(username)}|${ip}`;
}

/** Contador del usuario sumando todas las IP. */
export function userKey(username: string): string {
  return `usuario:${normalize(username)}`;
}

function parseFailures(raw: string): number[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
  } catch {
    return [];
  }
}

/** Milisegundos restantes de bloqueo de una clave (0 si puede intentar). */
export async function loginBlockedFor(key: string, now = Date.now()): Promise<number> {
  const row = await db.loginThrottle.findUnique({ where: { key } });
  return Math.max(0, (row?.blockedUntil?.getTime() ?? 0) - now);
}

export interface LoginAttempt {
  /** Si es false no hay que comparar la contraseña. */
  allowed: boolean;
  /** Este intento agotó alguno de los topes: si falla, ya queda bloqueado. */
  last: boolean;
  at: number;
}

/**
 * Pide permiso para un intento y lo deja anotado como fallido. Todo pasa en una sola transacción con
 * candado: de N intentos simultáneos sólo se permiten los que entran en el tope.
 */
export async function reserveLoginAttempt(
  username: string,
  ip: string,
  now = Date.now(),
): Promise<LoginAttempt> {
  const limits = [
    { key: loginKey(username, ip), max: MAX_FAILURES },
    { key: userKey(username), max: MAX_USER_FAILURES },
  ];
  const denied = { allowed: false, last: false, at: now };
  // Sin candado: quien ya está bloqueado e insiste no hace esperar a los demás ingresos.
  for (const { key } of limits) if ((await loginBlockedFor(key, now)) > 0) return denied;

  return loginTx(async (tx) => {
    const rows = [];
    for (const { key } of limits) rows.push(await tx.loginThrottle.findUnique({ where: { key } }));
    if (rows.some((r) => r?.blockedUntil && r.blockedUntil.getTime() > now)) return denied;
    let last = false;
    for (const [i, { key, max }] of limits.entries()) {
      const row = rows[i];
      // Un bloqueo vencido vuelve a empezar de cero.
      const previous = row && !row.blockedUntil ? parseFailures(row.failures) : [];
      const recent = [...previous.filter((t) => now - t < WINDOW_MS), now];
      if (recent.length >= max) last = true;
      await save(tx, key, recent, max, now);
    }
    // Poda: lo que no se tocó en la ventana más el bloqueo ya no puede influir.
    await tx.loginThrottle.deleteMany({
      where: { updatedAt: { lt: new Date(now - WINDOW_MS - BLOCK_MS) } },
    });
    return { allowed: true, last, at: now };
  });
}

/**
 * La contraseña era correcta: borra el contador de usuario+IP y descuenta sólo este intento del
 * contador del usuario, para que un ingreso legítimo no le regale intentos a quien ataca desde otra IP.
 */
export async function recordLoginSuccess(username: string, ip: string, at: number): Promise<void> {
  await loginTx(async (tx) => {
    await tx.loginThrottle.deleteMany({ where: { key: loginKey(username, ip) } });
    await discount(tx, userKey(username), MAX_USER_FAILURES, at);
  });
}

/** El intento no llegó a evaluarse (falló la base, por ejemplo): no cuenta para ningún tope. */
export async function releaseLoginAttempt(username: string, ip: string, at: number): Promise<void> {
  await loginTx(async (tx) => {
    await discount(tx, loginKey(username, ip), MAX_FAILURES, at);
    await discount(tx, userKey(username), MAX_USER_FAILURES, at);
  });
}

/** Levanta los bloqueos de un usuario en todas las IP (al restablecerle la contraseña). */
export async function clearLoginAttempts(username: string): Promise<void> {
  const prefix = loginKey(username, "");
  await loginTx(async (tx) => {
    const rows = await tx.loginThrottle.findMany({
      where: { key: { startsWith: prefix } },
      select: { key: true },
    });
    // En SQL el guión bajo es un comodín («ana_b» también trae a «ana.b»): se confirma acá.
    const keys = rows.map((r) => r.key).filter((k) => k.startsWith(prefix));
    await tx.loginThrottle.deleteMany({ where: { key: { in: [userKey(username), ...keys] } } });
  });
}

async function discount(tx: Tx, key: string, max: number, at: number) {
  const row = await tx.loginThrottle.findUnique({ where: { key } });
  const failures = row ? parseFailures(row.failures) : [];
  const i = failures.indexOf(at);
  if (i < 0) return;
  failures.splice(i, 1);
  if (failures.length) await save(tx, key, failures, max, at);
  else await tx.loginThrottle.delete({ where: { key } });
}

async function save(tx: Tx, key: string, failures: number[], max: number, now: number) {
  const data = {
    failures: JSON.stringify(failures),
    blockedUntil: failures.length >= max ? new Date(now + BLOCK_MS) : null,
    updatedAt: new Date(now), // mismo reloj que la poda y el bloqueo (no el automático de Prisma)
  };
  await tx.loginThrottle.upsert({ where: { key }, create: { key, ...data }, update: data });
}
