import { DomainError } from "@/domain/types";
import { AppError } from "./errors";
import { requireUser } from "./session";
import type { SessionUser } from "./auth";

export type ActionResult<T = undefined> =
  { ok: true; data: T } | { ok: false; error: string; code: string; details?: unknown };

/**
 * Envoltorio de Server Actions: exige sesión, ejecuta el servicio con el actor y convierte los
 * errores conocidos en un resultado serializable. El chequeo de rol vive en los servicios.
 */
export async function run<T>(fn: (actor: SessionUser) => Promise<T>): Promise<ActionResult<T>> {
  try {
    const actor = await requireUser();
    return { ok: true, data: await fn(actor) };
  } catch (e) {
    if (e instanceof AppError)
      return { ok: false, error: e.message, code: e.code, details: e.details };
    if (e instanceof DomainError) return { ok: false, error: e.message, code: e.code };
    console.error(e);
    return { ok: false, error: "Ocurrió un error inesperado.", code: "INTERNAL" };
  }
}
