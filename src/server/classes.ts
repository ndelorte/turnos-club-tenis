import { z } from "zod";
import { sumActive } from "@/domain/payments";
import { addDays, isValidDateStr, startOfWeek, todayInClub } from "@/domain/time";
import { hasParticipants } from "@/domain/types";
import { db, writeTx } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAuthenticated } from "./auth";
import { notFound, validation } from "./errors";
import { loadFees, toView, type BookingView, type ServiceOpts } from "./bookings";
import { parseInput } from "./validate";

const participantSchema = z.object({
  bookingId: z.string().min(1),
  clientId: z.string().min(1),
  /** ONE: sólo esta clase. SERIES_FUTURE: esta y las siguientes de la misma serie. */
  scope: z.enum(["ONE", "SERIES_FUTURE"]).default("ONE"),
});

export interface ParticipantReport {
  added: number;
  removed: number;
  /** Fechas salteadas (cupo lleno, ya inscripto o con pagos). */
  skipped: { date: string; reason: "CUPO_LLENO" | "YA_INSCRIPTO" | "CON_PAGOS" | "NO_INSCRIPTO" }[];
}

async function targets(
  tx: Parameters<Parameters<typeof writeTx>[0]>[0],
  bookingId: string,
  scope: "ONE" | "SERIES_FUTURE",
) {
  const b = await tx.booking.findUnique({ where: { id: bookingId } });
  if (!b) throw notFound("La clase");
  if (!hasParticipants(b.type))
    throw validation("Sólo las clases grupales y los partidos de Interparque tienen jugadores.");
  if (b.status !== "CONFIRMADO") throw validation("La clase no está confirmada.");
  if (b.seriesId) {
    const s = await tx.recurringSeries.findUnique({
      where: { id: b.seriesId },
      select: { groupId: true },
    });
    if (s?.groupId)
      throw validation("Los alumnos de un grupo se administran desde la pestaña Clases.");
  }
  if (scope === "SERIES_FUTURE" && b.seriesId) {
    return tx.booking.findMany({
      where: { seriesId: b.seriesId, date: { gte: b.date }, status: "CONFIRMADO" },
      orderBy: { date: "asc" },
    });
  }
  return [b];
}

/** Inscribe un alumno sin exceder el cupo (transaccional). */
export async function addParticipant(
  actor: SessionUser,
  input: unknown,
): Promise<ParticipantReport> {
  assertAuthenticated(actor);
  const d = parseInput(participantSchema, input);
  return writeTx(async (tx) => {
    const client = await tx.client.findUnique({ where: { id: d.clientId } });
    if (!client) throw notFound("El cliente");
    const list = await targets(tx, d.bookingId, d.scope);
    const report: ParticipantReport = { added: 0, removed: 0, skipped: [] };
    const series = list[0]?.seriesId
      ? await tx.recurringSeries.findUnique({ where: { id: list[0].seriesId } })
      : null;
    if (d.scope === "ONE" && series) {
      if (series.billing === "MENSUAL")
        throw validation(
          "Esta clase se cobra por mes: inscribí al alumno en la serie (aplicar a las próximas clases).",
        );
    }
    if (d.scope === "SERIES_FUTURE" && list[0]?.seriesId) {
      // Roster de la serie: las ocurrencias futuras que se generen después heredan al alumno.
      await tx.seriesParticipant.upsert({
        where: { seriesId_clientId: { seriesId: list[0].seriesId, clientId: d.clientId } },
        update: {},
        create: { seriesId: list[0].seriesId, clientId: d.clientId },
      });
    }
    for (const b of list) {
      const current = await tx.bookingParticipant.findMany({ where: { bookingId: b.id } });
      if (current.some((p) => p.clientId === d.clientId)) {
        report.skipped.push({ date: b.date, reason: "YA_INSCRIPTO" });
        continue;
      }
      if (b.capacity != null && current.length >= b.capacity) {
        report.skipped.push({ date: b.date, reason: "CUPO_LLENO" });
        continue;
      }
      const p = await tx.bookingParticipant.create({
        data: { bookingId: b.id, clientId: d.clientId },
      });
      await audit(tx, actor.id, "PARTICIPANT_ADD", "BookingParticipant", p.id, {
        bookingId: b.id,
        clientId: d.clientId,
      });
      report.added++;
    }
    // Serie mensual sin lugar en ninguna clase: no queda en el roster (se le cobraría la cuota sin
    // poder asistir). El throw revierte el upsert. En series por clase el roster funciona como lista
    // de espera y no genera deuda.
    if (
      d.scope === "SERIES_FUTURE" &&
      series?.billing === "MENSUAL" &&
      report.added === 0 &&
      report.skipped.some((s) => s.reason === "CUPO_LLENO") &&
      !report.skipped.some((s) => s.reason === "YA_INSCRIPTO")
    ) {
      throw validation(
        "Las clases están completas: no hay cupo en ninguna de las próximas fechas.",
      );
    }
    if (d.scope === "ONE" && report.skipped.length) {
      const why = report.skipped[0].reason;
      throw validation(
        why === "CUPO_LLENO"
          ? "La clase ya completó su cupo."
          : "El alumno ya está inscripto en esta clase.",
      );
    }
    return report;
  });
}

/** Quita un alumno. No se quita si tiene pagos activos (primero hay que anularlos). */
export async function removeParticipant(
  actor: SessionUser,
  input: unknown,
): Promise<ParticipantReport> {
  assertAuthenticated(actor);
  const d = parseInput(participantSchema, input);
  return writeTx(async (tx) => {
    const list = await targets(tx, d.bookingId, d.scope);
    const report: ParticipantReport = { added: 0, removed: 0, skipped: [] };
    if (d.scope === "SERIES_FUTURE" && list[0]?.seriesId) {
      await tx.seriesParticipant.deleteMany({
        where: { seriesId: list[0].seriesId, clientId: d.clientId },
      });
      // También de las ocurrencias canceladas por el sistema (edición de serie), que pueden
      // revivirse: si no, el alumno reaparecería en ellas (y en una serie mensual se le cobraría).
      // Igual que la baja normal: los pagos anulados quedan en el turno (historial) y el alumno se
      // quita; con pagos activos la fila no es revivible, así que no hace falta tocarla.
      const stale = await tx.bookingParticipant.findMany({
        where: {
          clientId: d.clientId,
          payments: { none: { voided: false } },
          booking: {
            seriesId: list[0].seriesId,
            date: { gte: list[0].date },
            status: "CANCELADO",
            cancelSource: "SYSTEM",
          },
        },
      });
      for (const p of stale) {
        await tx.payment.updateMany({
          where: { participantId: p.id },
          data: { participantId: null, bookingId: p.bookingId },
        });
        await tx.bookingParticipant.delete({ where: { id: p.id } });
      }
    }
    for (const b of list) {
      const p = await tx.bookingParticipant.findUnique({
        where: { bookingId_clientId: { bookingId: b.id, clientId: d.clientId } },
        include: { payments: true },
      });
      if (!p) {
        report.skipped.push({ date: b.date, reason: "NO_INSCRIPTO" });
        continue;
      }
      if (sumActive(p.payments) > 0) {
        report.skipped.push({ date: b.date, reason: "CON_PAGOS" });
        continue;
      }
      // Los pagos anulados quedan en el historial: se desvinculan del alumno sin borrarse.
      await tx.payment.updateMany({
        where: { participantId: p.id },
        data: { participantId: null, bookingId: b.id },
      });
      await tx.bookingParticipant.delete({ where: { id: p.id } });
      await audit(tx, actor.id, "PARTICIPANT_REMOVE", "BookingParticipant", p.id, {
        bookingId: b.id,
        clientId: d.clientId,
      });
      report.removed++;
    }
    if (d.scope === "ONE" && report.skipped.length) {
      throw validation(
        report.skipped[0].reason === "CON_PAGOS"
          ? "El alumno tiene pagos registrados. Anulalos primero."
          : "El alumno no está inscripto.",
      );
    }
    return report;
  });
}

const include = {
  client: true,
  coach: true,
  court: true,
  series: { include: { priceChanges: true, studentPlans: true, group: true } },
  tournament: true,
  team: true,
  awayTeam: { include: { captain: true } },
  payments: { orderBy: { paidAt: "asc" as const } },
  participants: { include: { client: true, payments: true } },
};

/** Clases (particulares y grupales) confirmadas en un rango, opcionalmente de un profesor. */
export async function listClasses(
  actor: SessionUser,
  filters: { from?: string; to?: string; coachId?: string } = {},
  opts: ServiceOpts = {},
): Promise<BookingView[]> {
  assertAuthenticated(actor);
  const from = filters.from && isValidDateStr(filters.from) ? filters.from : todayInClub(opts.now);
  const to = filters.to && isValidDateStr(filters.to) ? filters.to : addDays(from, 13);
  const rows = await db.booking.findMany({
    where: {
      type: { in: ["CLASE_PARTICULAR", "CLASE_GRUPAL"] },
      status: "CONFIRMADO",
      date: { gte: from, lte: to },
      ...(filters.coachId ? { coachId: filters.coachId } : {}),
    },
    include,
    orderBy: [{ date: "asc" }, { startMin: "asc" }],
  });
  const fees = await loadFees(rows);
  return rows.map((r) => toView(r, fees));
}

/** Clases de la semana (lun–dom) de un profesor. */
export async function coachWeek(actor: SessionUser, coachId: string, anyDateInWeek: string) {
  const monday = startOfWeek(anyDateInWeek);
  return listClasses(actor, { from: monday, to: addDays(monday, 6), coachId });
}
