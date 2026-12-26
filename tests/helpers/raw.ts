import { db } from "@/server/db";

/**
 * Ejecuta SQL crudo en el schema de este archivo de test. Prisma califica sus propias consultas con el
 * schema pero no fija el search_path: el SQL crudo sin calificar iría a `public`.
 */
export function rawInSchema(sql: string): Promise<number> {
  const schema = new URL(process.env.DATABASE_URL!).searchParams.get("schema")!;
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", public`);
    return tx.$executeRawUnsafe(sql);
  });
}
