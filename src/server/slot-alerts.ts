import { z } from "zod";
import { availability, becameFree, clipWindow, type Occupied } from "@/domain/free-slots";
import { hoursForDate } from "@/domain/schedule";
import {
  GRID_MIN,
  WEEKDAY_NAMES,
  clubNow,
  formatDayMonth,
  minToHHmm,
  weekdayOf,
} from "@/domain/time";
import { db, type DbLike } from "./db";
import { NOTIFICATION_ROLES } from "@/domain/types";
import { type SessionUser, assertRole } from "./auth";
import { notFound, validation } from "./errors";
import { getOpeningHours } from "./settings";
import { parseInput } from "./validate";

export const KIND_LUGAR_LIBRE = "LUGAR_LIBRE";
/** Por usuario, para que la lista no crezca sin control. */
export const MAX_SLOT_ALERTS = 10;

const alertSchema = z
  .object({
    weekdays: z
      .array(z.number().int().min(0).max(6))
      .min(1, "Elegí al menos un día.")
      .transform((w) => [...new Set(w)].sort()),
    startMin: z.number().int().min(0).max(1440),
    endMin: z.number().int().min(0).max(1440),
  })
  .refine((a) => a.startMin < a.endMin, "La hora de fin tiene que ser posterior a la de inicio.")
  .refine(
    (a) => a.startMin % GRID_MIN === 0 && a.endMin % GRID_MIN === 0,
    "Los horarios van en punto o y media.",
  );

export async function createSlotAlert(actor: SessionUser, input: unknown) {
  assertRole(actor, ...NOTIFICATION_ROLES);
  const d = parseInput(alertSchema, input);
  const count = await db.slotAlert.count({ where: { userId: actor.id } });
  if (count >= MAX_SLOT_ALERTS) throw validation(`Podés tener hasta ${MAX_SLOT_ALERTS} alertas.`);
  return db.slotAlert.create({ data: { userId: actor.id, ...d } });
}

export async function listMySlotAlerts(actor: SessionUser) {
  assertRole(actor, ...NOTIFICATION_ROLES);
  const rows = await db.slotAlert.findMany({
    where: { userId: actor.id },
    orderBy: [{ startMin: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((a) => ({
    id: a.id,
    weekdays: a.weekdays,
    startMin: a.startMin,
    endMin: a.endMin,
  }));
}

/** Cada uno borra sólo sus alertas (es una preferencia, no un movimiento de dinero). */
export async function deleteSlotAlert(actor: SessionUser, id: string) {
  assertRole(actor, ...NOTIFICATION_ROLES);
  const r = await db.slotAlert.deleteMany({ where: { id, userId: actor.id } });
  if (!r.count) throw notFound("La alerta");
  return { id };
}

/** Cómo estaba un turno ANTES del cambio (confirmado, en esa cancha y horario). */
export interface FreedBooking extends Occupied {
  id: string;
  date: string;
}

/**
 * Después de cancelar, liberar, mover o acortar turnos (dentro de la misma transacción): avisa a
 * cada usuario con una alerta de ese día de la semana cuya franja pasó de no tener lugar a tenerlo.
 * `before` = esos turnos tal como estaban; el estado actual se lee de la base. Comparar antes y
 * después hace que pasar un turno de una cancha a otra no avise. No se avisa a quien hizo el cambio.
 */
export async function notifyFreedSlots(
  tx: DbLike,
  before: FreedBooking[],
  opts: { actorId?: string | null; now?: Date } = {},
) {
  if (!before.length) return 0;
  const alerts = await tx.slotAlert.findMany({
    where: {
      // Sólo quienes ven la campanita (si a alguien le cambian el rol, sus alertas dejan de avisar).
      user: { active: true, role: { in: [...NOTIFICATION_ROLES] } },
      ...(opts.actorId ? { userId: { not: opts.actorId } } : {}),
    },
  });
  if (!alerts.length) return 0;
  const club = clubNow(opts.now);
  const [hours, courts] = await Promise.all([
    getOpeningHours(tx),
    tx.court.findMany({ where: { active: true }, orderBy: { number: "asc" } }),
  ]);
  const courtIds = courts.map((c) => c.id);
  const courtName = new Map(courts.map((c) => [c.id, c.name]));
  const changed = new Set(before.map((b) => b.id));
  let sent = 0;
  for (const date of [...new Set(before.map((b) => b.date))].sort()) {
    if (date < club.date) continue;
    const wd = weekdayOf(date);
    const mine = alerts.filter((a) => a.weekdays.includes(wd));
    if (!mine.length) continue;
    const h = hoursForDate(hours, date);
    const after = await tx.booking.findMany({
      where: { date, status: "CONFIRMADO", courtId: { in: courtIds } },
      select: { id: true, courtId: true, startMin: true, endMin: true },
    });
    const prev: Occupied[] = [
      ...after.filter((b) => !changed.has(b.id)),
      ...before.filter((b) => b.date === date),
    ];
    for (const a of mine) {
      const w = clipWindow(a, h);
      if (!w) continue;
      if (date === club.date && w.endMin <= club.minutes) continue; // la franja ya pasó
      const now = availability(courtIds, after, w);
      if (!becameFree(availability(courtIds, prev, w), now)) continue;
      const when = `${WEEKDAY_NAMES[wd].toLowerCase()} ${formatDayMonth(date)} de ${minToHHmm(
        w.startMin,
      )} a ${minToHHmm(w.endMin)}`;
      const detail = now.continuous.length
        ? `${now.continuous.map((c) => courtName.get(c)).join(", ")} libre todo el bloque.`
        : "hay al menos una cancha libre en cada media hora, pero no la misma (habría que mover algún turno).";
      await tx.notification.create({
        data: {
          userId: a.userId,
          kind: KIND_LUGAR_LIBRE,
          date,
          message: `Se liberó lugar el ${when}: ${detail}`,
        },
      });
      sent++;
    }
  }
  return sent;
}
