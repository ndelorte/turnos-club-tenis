import { UNFILLED_CANCEL_REASON, hasPlayers, unfilledCancelDue } from "@/domain/unfilled-blocks";
import { clubNow, formatDateShort, minToHHmm } from "@/domain/time";
import { canSeeNotifications } from "@/domain/types";
import { db, writeTx } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAuthenticated } from "./auth";
import type { ServiceOpts } from "./bookings";
import { notifyFreedSlots } from "./slot-alerts";

export const NOTIFY_ROLE = "COORD_TORNEOS";
const KIND_SIN_RIVALES = "TORNEO_SIN_RIVALES";

/**
 * Cancela los bloques de torneo mensual del día que a las 6:00 siguen sin jugadores y deja un aviso
 * para la coordinadora de torneos. Lo corre el cron diario; es idempotente (un bloque ya cancelado o
 * con jugadores no se toca). Sólo mira hoy: no cancela retroactivamente días pasados.
 */
export async function cancelUnfilledMonthlyBlocks(opts: ServiceOpts = {}) {
  const club = clubNow(opts.now);
  if (!unfilledCancelDue(club.date, club)) return { cancelled: [] as string[] };
  return writeTx(async (tx) => {
    const rows = await tx.booking.findMany({
      where: {
        date: club.date,
        status: "CONFIRMADO",
        type: "TORNEO_SINGLE_DOBLE",
        tournament: { format: "MENSUAL" },
      },
      include: {
        court: { select: { name: true } },
        tournament: { select: { name: true } },
        _count: { select: { participants: true, payments: true } },
      },
      orderBy: [{ startMin: "asc" }, { courtId: "asc" }],
    });
    const cancelled: string[] = [];
    for (const b of rows) {
      // Con jugadores o con algún cobro cargado, no se cancela solo: lo decide una persona.
      if (hasPlayers(b.players, b._count.participants) || b._count.payments > 0) continue;
      await tx.booking.update({
        where: { id: b.id },
        data: { status: "CANCELADO", cancelReason: UNFILLED_CANCEL_REASON, cancelSource: "USER" },
      });
      // Sin usuario del sistema: queda a nombre de quien bajó el bloque, marcado como automático.
      await audit(tx, b.createdById, "BOOKING_CANCEL", "Booking", b.id, {
        reason: UNFILLED_CANCEL_REASON,
        auto: true,
        paidAtCancel: 0,
        voidedPayments: 0,
      });
      const what = [b.tournament?.name, b.label].filter(Boolean).join(" · ");
      await tx.notification.upsert({
        where: { kind_bookingId: { kind: KIND_SIN_RIVALES, bookingId: b.id } },
        update: {},
        create: {
          role: NOTIFY_ROLE,
          kind: KIND_SIN_RIVALES,
          bookingId: b.id,
          date: b.date,
          message: `Se canceló ${b.court.name} ${formatDateShort(b.date)} ${minToHHmm(
            b.startMin,
          )}–${minToHHmm(b.endMin)}${what ? ` (${what})` : ""}: a las 6:00 seguía sin rivales.`,
        },
      });
      cancelled.push(b.id);
    }
    // Sin actor: el que bajó el bloque también puede querer enterarse de que quedó lugar.
    await notifyFreedSlots(
      tx,
      rows.filter((b) => cancelled.includes(b.id)),
      { now: opts.now },
    );
    return { cancelled };
  });
}

/** Avisos para el usuario: los de su rol y los suyos propios (alertas de lugar libre). */
const forUser = (actor: SessionUser) => ({ OR: [{ role: actor.role }, { userId: actor.id }] });

/** Avisos del usuario (los últimos 50), con si ya los leyó. */
export async function listNotifications(actor: SessionUser) {
  assertAuthenticated(actor);
  if (!canSeeNotifications(actor.role)) return [];
  const rows = await db.notification.findMany({
    where: forUser(actor),
    include: { reads: { where: { userId: actor.id }, select: { readAt: true } } },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return rows.map((n) => ({
    id: n.id,
    message: n.message,
    date: n.date,
    createdAt: n.createdAt.toISOString(),
    read: n.reads.length > 0,
  }));
}

/** `null` = el rol no ve avisos (no se muestra la campanita). */
export async function unreadNotificationCount(actor: SessionUser): Promise<number | null> {
  assertAuthenticated(actor);
  if (!canSeeNotifications(actor.role)) return null;
  return db.notification.count({
    where: { ...forUser(actor), reads: { none: { userId: actor.id } } },
  });
}

/** Marca como leídos todos los avisos del usuario (sólo para él). */
export async function markNotificationsRead(actor: SessionUser) {
  assertAuthenticated(actor);
  if (!canSeeNotifications(actor.role)) return { marked: 0 };
  const unread = await db.notification.findMany({
    where: { ...forUser(actor), reads: { none: { userId: actor.id } } },
    select: { id: true },
  });
  if (unread.length)
    await db.notificationRead.createMany({
      data: unread.map((n) => ({ notificationId: n.id, userId: actor.id })),
      skipDuplicates: true,
    });
  return { marked: unread.length };
}
