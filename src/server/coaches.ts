import { z } from "zod";
import { normalizeName } from "@/domain/names";
import { db, writeTx, type DbLike } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAdmin, assertAuthenticated } from "./auth";
import { suggestPrice } from "@/domain/pricing";
import { todayInClub } from "@/domain/time";
import { getTariffs } from "./settings";
import { notFound } from "./errors";
import { parseInput } from "./validate";

const coachSchema = z.object({
  name: z.string().trim().min(1, "Ingresá el nombre del profesor.").max(120),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .nullable()
    .transform((v) => v || null),
  /** Sin costo de cancha (ej. los dueños): sólo ADMIN. */
  freeCourt: z.boolean().optional(),
});

export async function listCoaches(actor: SessionUser, opts: { includeInactive?: boolean } = {}) {
  assertAuthenticated(actor);
  return db.coach.findMany({
    where: opts.includeInactive ? {} : { active: true },
    orderBy: { name: "asc" },
  });
}

/**
 * Ficha de cliente del profesor (se crea o se reutiliza por nombre la primera vez). Ahí se le carga
 * la deuda de las canchas de sus clases; la ficha muestra el distintivo «Profe».
 */
export async function ensureCoachClient(tx: DbLike, coachId: string): Promise<string> {
  const coach = await tx.coach.findUnique({ where: { id: coachId } });
  if (!coach) throw notFound("El profesor");
  if (coach.clientId && (await tx.client.findUnique({ where: { id: coach.clientId } }))) {
    return coach.clientId;
  }
  const same = (await tx.client.findMany({ where: { active: true } })).find(
    (c) => normalizeName(c.name) === normalizeName(coach.name),
  );
  const client = same
    ? await tx.client.update({ where: { id: same.id }, data: { isCoach: true } })
    : await tx.client.create({
        data: { name: coach.name, phone: coach.phone, isCoach: true },
      });
  await tx.coach.update({ where: { id: coach.id }, data: { clientId: client.id } });
  return client.id;
}

export async function createCoach(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const data = parseInput(coachSchema, input);
  if (data.freeCourt) assertAdmin(actor);
  return writeTx(async (tx) => {
    const c = await tx.coach.create({ data });
    await ensureCoachClient(tx, c.id);
    await audit(tx, actor.id, "COACH_CREATE", "Coach", c.id, { name: c.name });
    return (await tx.coach.findUnique({ where: { id: c.id } }))!;
  });
}

export async function updateCoach(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const { id, active, ...rest } = parseInput(
    coachSchema.partial().extend({ id: z.string().min(1), active: z.boolean().optional() }),
    input,
  );
  const prev = await db.coach.findUnique({ where: { id } });
  if (!prev) throw notFound("El profesor");
  const freeChanged = rest.freeCourt !== undefined && rest.freeCourt !== prev.freeCourt;
  if (freeChanged) assertAdmin(actor);
  const patch = Object.fromEntries(
    Object.entries({ ...rest, active }).filter(([, v]) => v !== undefined),
  );
  return writeTx(async (tx) => {
    const c = await tx.coach.update({ where: { id }, data: patch });
    await audit(tx, actor.id, "COACH_UPDATE", "Coach", id, patch);
    if (freeChanged) await repriceCoachClasses(tx, actor.id, id, c.freeCourt);
    // Ídem a la inversa: renombrar al profesor renombra su ficha de cliente.
    const shared = {
      ...(typeof patch.name === "string" ? { name: patch.name } : {}),
      ...("phone" in patch ? { phone: patch.phone as string | null } : {}),
    };
    if (c.clientId && Object.keys(shared).length)
      await tx.client.updateMany({ where: { id: c.clientId, isCoach: true }, data: shared });
    return c;
  });
}

/**
 * Al marcar (o desmarcar) a un profesor como «sin costo de cancha», sus clases particulares futuras sin
 * pagos y sus series pasan a $0 (o vuelven a la tarifa). Los turnos con pagos y los pasados no se tocan.
 */
async function repriceCoachClasses(tx: DbLike, actorId: string, coachId: string, free: boolean) {
  const tariffs = await getTariffs(tx);
  const priceOf = (r: { startMin: number; endMin: number; lights: boolean }) =>
    free ? 0 : suggestPrice({ tariffs, type: "CLASE_PARTICULAR", ...r }).price;
  const bookings = await tx.booking.findMany({
    where: {
      coachId,
      type: "CLASE_PARTICULAR",
      status: "CONFIRMADO",
      date: { gte: todayInClub() },
      payments: { none: { voided: false } },
    },
  });
  for (const b of bookings) {
    const price = priceOf(b);
    if (price !== b.price) await tx.booking.update({ where: { id: b.id }, data: { price } });
  }
  const series = await tx.recurringSeries.findMany({
    where: { coachId, type: "CLASE_PARTICULAR", active: true },
  });
  for (const s of series) {
    const price = priceOf(s);
    if (price !== s.price)
      await tx.recurringSeries.update({ where: { id: s.id }, data: { price } });
  }
  await audit(tx, actorId, "COACH_FREE_COURT", "Coach", coachId, {
    free,
    bookings: bookings.length,
    series: series.length,
  });
}
