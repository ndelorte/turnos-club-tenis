import type { z } from "zod";
import { validation } from "./errors";

/** Valida con Zod y lanza AppError VALIDATION con el primer mensaje legible. */
export function parseInput<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success)
    throw validation(r.error.issues[0]?.message ?? "Datos inválidos.", r.error.issues);
  return r.data;
}
