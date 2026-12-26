import { PrismaClient } from "@prisma/client";
import { AppError } from "./errors";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const db: PrismaClient = globalForPrisma.prisma ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;

export type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
export type DbLike = PrismaClient | Tx;

/**
 * ¿El error es la violación de la EXCLUDE constraint `Booking_no_overlap` (SQLSTATE 23P01)?
 * Prisma la entrega como un error "desconocido" sin `code` propio: el SQLSTATE y el nombre de la
 * restricción vienen dentro del mensaje.
 */
export function isOverlapViolation(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : "";
  return /23P01|Booking_no_overlap/.test(msg);
}

/** Fallas transitorias que se resuelven reintentando la transacción completa. */
function isRetryable(e: unknown): boolean {
  const code = (e as { code?: string }).code;
  const msg = e instanceof Error ? e.message : "";
  return code === "P2034" || /40001|40P01|could not serialize|deadlock detected/i.test(msg);
}

const LOCK_NAMESPACE = process.env.DB_LOCK_NAMESPACE ?? "turnos";
/**
 * Candado aparte para los intentos de login: una ráfaga de ingresos no pone en fila a las reservas
 * ni a los cobros. Uno solo para todos los usuarios, porque la poda toca filas de cualquiera.
 */
export const LOGIN_LOCK = `${LOCK_NAMESPACE}:login`;

/**
 * Transacción interactiva de escritura. Toma un candado consultivo transaccional al empezar, así
 * todas las escrituras de la aplicación quedan en fila (también entre instancias/procesos): dos
 * altas concurrentes nunca interleaven su "leer solapamientos -> escribir", ni dos cobros su "leer
 * saldo -> escribir pago". El candado se suelta solo al terminar la transacción.
 *
 * La clave del candado es `DB_LOCK_NAMESPACE` (por defecto "turnos"): en producción hay una sola; en
 * los tests cada archivo usa su propio schema y su propio espacio, así que no se bloquean entre sí.
 *
 * La EXCLUDE constraint de la base sigue siendo la garantía final: si igual dos turnos se pisaran
 * (INSERT que saltea el servicio), se traduce a AppError CONFLICT.
 *
 * NO es reentrante: llamar a writeTx desde dentro de otro writeTx se bloquea a sí misma. Los
 * helpers que corren dentro de una transacción reciben `tx` como parámetro y nunca llaman a writeTx.
 */
export async function writeTx<T>(
  fn: (tx: Tx) => Promise<T>,
  opts: { client?: PrismaClient; lock?: string } = {},
): Promise<T> {
  const client = opts.client ?? db;
  let attempt = 0;
  for (;;) {
    try {
      return await client.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${opts.lock ?? LOCK_NAMESPACE}))`;
          return fn(tx);
        },
        { maxWait: 10_000, timeout: 30_000 },
      );
    } catch (e) {
      if (isOverlapViolation(e)) {
        throw new AppError("CONFLICT", "La cancha ya está ocupada en ese horario.");
      }
      if (isRetryable(e) && attempt < 5) {
        attempt++;
        await new Promise((r) => setTimeout(r, 50 * attempt));
        continue;
      }
      throw e;
    }
  }
}
