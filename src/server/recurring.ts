import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { findConflicts } from "@/domain/overlap";
import { sumActive } from "@/domain/payments";
import { suggestPrice } from "@/domain/pricing";
import { priceForMonth } from "@/domain/monthly";
import { expandSeries, horizonDate } from "@/domain/recurrence";
import { checkWeekdayWithinHours } from "@/domain/schedule";
import {
  SLOT_ERROR_MESSAGES,
  addDays,
  compareDates,
  isValidDateStr,
  isValidMonth,
  monthOf,
  todayInClub,
  validateSlot,
} from "@/domain/time";
import { SERIES_TYPES, TRAINING_PLANS, type TrainingPlanKey } from "@/domain/types";
import { db, writeTx, type DbLike, type Tx } from "./db";
import { type FreedBooking, notifyFreedSlots } from "./slot-alerts";
import { audit } from "./audit";
import { type SessionUser, assertAdmin, assertAuthenticated } from "./auth";
import { AppError, notFound, validation } from "./errors";
import { getDefaultMonthlyPrice, getOpeningHours, getPlanPrice, getTariffs } from "./settings";
import { ensureCoachClient } from "./coaches";
import { parseInput } from "./validate";
import {
  coachPaysNothing,
  conflictsError,
  findDbConflicts,
  type ConflictInfo,
  type ServiceOpts,
} from "./bookings";

const dateStr = z.string().refine(isValidDateStr, "Fecha inválida.");
const optId = z
  .string()
  .optional()
  .nullable()
  .transform((v) => v || null);

export interface DateConflict {
  date: string;
  conflicts: ConflictInfo[];
}

export interface SeriesReport {
  seriesId: string | null;
  /** Fechas totales que generaría la serie dentro del horizonte. */
  totalDates: number;
  created: number;
  conflicts: DateConflict[];
  /**
   * Con conflictos: canchas que sí están libres en ese día y horario durante TODA la serie (para
   * ofrecer cambiar de cancha en vez de saltear fechas).
   */
  alternativeCourts?: { id: string; name: string }[];
  /** true si se escribió algo; false = sólo reporte (hay conflictos sin confirmar o previewOnly). */
  applied: boolean;
}

const MAX_YEARS_AHEAD = 3;

function horizonFor(today: string, upTo?: string): string {
  const base = horizonDate(today);
  const cap = addDays(today, 365 * MAX_YEARS_AHEAD);
  const target = upTo && upTo > base ? upTo : base;
  return target > cap ? cap : target;
}

const BILLING_VALUES = ["POR_CLASE", "MENSUAL"] as const;

/**
 * Opciones de las operaciones de serie. `tx` ejecuta todo dentro de una transacción ya abierta (las
 * operaciones de grupo se hacen en una sola, todo o nada); `viaGroup` las habilita para series de un
 * grupo (el resto debe editarlas desde Clases).
 */
export type SeriesOpts = ServiceOpts & { tx?: Tx; viaGroup?: boolean };

const inTx = <T>(opts: SeriesOpts, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  opts.tx ? fn(opts.tx) : writeTx(fn);

export const createSeriesSchema = z.object({
  type: z.enum(SERIES_TYPES),
  courtId: z.string().min(1, "Elegí una cancha."),
  weekday: z.number().int().min(0).max(6),
  startMin: z.number().int(),
  endMin: z.number().int(),
  validFrom: dateStr,
  validUntil: dateStr.optional().nullable(),
  clientId: optId,
  coachId: optId,
  capacity: z.number().int().min(1).max(100).optional().nullable(),
  price: z.number().int().min(0).optional().nullable(),
  /** Con luz (sólo fijos): define la tarifa. */
  lights: z.boolean().optional().default(false),
  /** Cobro de clases grupales: por clase (default) o cuota MENSUAL por alumno. */
  billing: z.enum(BILLING_VALUES).optional(),
  /** Cuota mensual por alumno (sólo ADMIN; si no, se usa el precio por defecto de Config). */
  monthlyPrice: z.number().int().min(0).optional().nullable(),
  /** Plan de entrenamiento: fija la cuota mensual según Config (RECEPCION también puede elegirlo). */
  plan: z
    .enum(TRAINING_PLANS.map((p) => p.key) as [TrainingPlanKey, ...TrainingPlanKey[]])
    .optional()
    .nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  /** Crear salteando las fechas con conflicto. */
  skipConflicts: z.boolean().optional(),
  /** Sólo calcular el reporte de conflictos. */
  previewOnly: z.boolean().optional(),
});

function assertSeriesShape(
  d: {
    type: string;
    clientId?: string | null;
    coachId?: string | null;
    capacity?: number | null;
    startMin: number;
    endMin: number;
    weekday: number;
    validFrom: string;
    validUntil?: string | null;
    notes?: string | null;
  },
  hours: Awaited<ReturnType<typeof getOpeningHours>>,
) {
  const slotErr = validateSlot(d.startMin, d.endMin);
  if (slotErr) throw validation(SLOT_ERROR_MESSAGES[slotErr]);
  const h = checkWeekdayWithinHours(hours, d.weekday, d.startMin, d.endMin);
  if (h === "CLOSED_DAY") throw validation("El club está cerrado ese día de la semana.");
  if (h === "OUTSIDE_HOURS") throw validation("El turno queda fuera del horario de apertura.");
  if (d.validUntil && d.validUntil < d.validFrom)
    throw validation("La fecha de fin no puede ser anterior a la de inicio.");
  if (d.type === "CLASE_GRUPAL") {
    if (!d.coachId) throw validation("Elegí el profesor de la clase.");
    if (!d.capacity) throw validation("Indicá el cupo de la clase grupal.");
  } else if (d.type === "CLASE_PARTICULAR") {
    if (!d.coachId) throw validation("Elegí el profesor de la clase.");
  } else if (d.type === "ANULADA") {
    if (!d.notes) throw validation("Indicá el motivo de la anulación.");
  }
  // El cliente de un fijo es opcional: la grilla marca «Sin cliente» hasta que se asigne.
}

async function priceFor(
  tx: DbLike,
  s: {
    type: string;
    startMin: number;
    endMin: number;
    lights?: boolean;
    coachId?: string | null;
  },
) {
  if (await coachPaysNothing(tx, s.type, s.coachId)) return { price: 0, warning: null };
  return suggestPrice({
    tariffs: await getTariffs(tx),
    type: s.type,
    startMin: s.startMin,
    endMin: s.endMin,
    lights: !!s.lights,
  });
}

/** Conflictos de una lista de fechas contra los turnos CONFIRMADOS existentes. */
async function conflictsForDates(
  tx: DbLike,
  p: { courtId: string; startMin: number; endMin: number },
  dates: string[],
  excludeIds: string[] = [],
): Promise<DateConflict[]> {
  if (!dates.length) return [];
  const rows = await tx.booking.findMany({
    where: {
      courtId: p.courtId,
      status: "CONFIRMADO",
      date: { in: dates },
      ...(excludeIds.length ? { id: { notIn: excludeIds } } : {}),
    },
    include: { client: true, coach: true },
  });
  const out: DateConflict[] = [];
  for (const date of dates) {
    const hit = findConflicts({ ...p, date }, rows);
    if (hit.length)
      out.push({
        date,
        conflicts: hit.map((r) => ({
          id: r.id,
          startMin: r.startMin,
          endMin: r.endMin,
          type: r.type,
          label: r.client?.name ?? r.coach?.name ?? r.type,
        })),
      });
  }
  return out;
}

export async function createSeries(
  actor: SessionUser,
  input: unknown,
  opts: SeriesOpts = {},
): Promise<SeriesReport> {
  assertAuthenticated(actor);
  const d = parseInput(createSeriesSchema, input);
  if (d.type === "ANULADA") {
    assertAdmin(actor); // cancha fuera de servicio recurrente: sólo ADMIN, sin cliente ni profesor
    d.clientId = null;
    d.coachId = null;
  }
  // Un turno fijo se repite y se cobra semana a semana: necesita un cliente registrado.
  if (d.type === "FIJO" && !d.clientId)
    throw validation("Los turnos fijos necesitan un cliente registrado.");
  const today = todayInClub(opts.now);
  const hours = await getOpeningHours();
  assertSeriesShape(d, hours);
  if (d.billing === "MENSUAL" && d.type !== "CLASE_GRUPAL")
    throw validation("La cuota mensual sólo aplica a clases grupales (entrenamiento).");
  if (d.validFrom < today && actor.role !== "ADMIN")
    throw validation("La serie no puede empezar en el pasado.");

  return inTx(opts, async (tx) => {
    const court = await tx.court.findUnique({ where: { id: d.courtId } });
    if (!court) throw notFound("La cancha");
    if (!court.active) throw validation("La cancha está inactiva.");
    if (d.clientId && !(await tx.client.findUnique({ where: { id: d.clientId } })))
      throw notFound("El cliente");
    if (d.coachId && !(await tx.coach.findUnique({ where: { id: d.coachId } })))
      throw notFound("El profesor");
    // Clase particular: la cancha siempre queda a cargo del profesor; el alumno pasa a las notas.
    if (d.type === "CLASE_PARTICULAR" && d.coachId) {
      if (d.clientId) {
        const student = await tx.client.findUnique({ where: { id: d.clientId } });
        d.notes = [`Alumno: ${student!.name}`, d.notes].filter(Boolean).join(" · ");
      }
      d.clientId = await ensureCoachClient(tx, d.coachId);
    }

    const target = horizonFor(today);
    const dates = expandSeries({
      weekday: d.weekday,
      validFrom: d.validFrom,
      validUntil: d.validUntil,
      to: target,
    });
    if (!dates.length) throw validation("La serie no genera ninguna fecha en el período indicado.");
    const conflicts = await conflictsForDates(tx, d, dates);
    if (d.previewOnly || (conflicts.length && !d.skipConflicts)) {
      const alternativeCourts: { id: string; name: string }[] = [];
      if (conflicts.length) {
        const others = await tx.court.findMany({
          where: { active: true, id: { not: d.courtId } },
          orderBy: { number: "asc" },
        });
        for (const c of others)
          if (!(await conflictsForDates(tx, { ...d, courtId: c.id }, dates)).length)
            alternativeCourts.push({ id: c.id, name: c.name });
      }
      return {
        seriesId: null,
        totalDates: dates.length,
        created: 0,
        conflicts,
        alternativeCourts,
        applied: false,
      };
    }
    const skip = new Set(conflicts.map((c) => c.date));
    const monthly = d.billing === "MENSUAL";
    // MENSUAL: el precio por clase no se usa (se cobra la cuota por alumno).
    const price =
      monthly || d.type === "ANULADA"
        ? 0
        : actor.role === "ADMIN" && d.price != null
          ? d.price
          : (await priceFor(tx, d)).price;
    const monthlyPrice = monthly
      ? actor.role === "ADMIN" && d.monthlyPrice != null
        ? d.monthlyPrice
        : d.plan
          ? await getPlanPrice(d.plan, tx)
          : await getDefaultMonthlyPrice(tx)
      : null;

    const series = await tx.recurringSeries.create({
      data: {
        type: d.type,
        courtId: d.courtId,
        weekday: d.weekday,
        startMin: d.startMin,
        endMin: d.endMin,
        validFrom: d.validFrom,
        validUntil: d.validUntil ?? null,
        clientId: d.clientId,
        coachId: d.coachId,
        capacity: d.type === "CLASE_GRUPAL" ? d.capacity : null,
        price,
        lights: d.lights,
        billing: monthly ? "MENSUAL" : "POR_CLASE",
        monthlyPrice,
        plan: monthly ? (d.plan ?? null) : null,
        notes: d.notes || null,
        materializedUntil: d.validUntil && d.validUntil < target ? d.validUntil : target,
        createdById: actor.id,
      },
    });
    if (monthly) {
      await tx.seriesPriceChange.create({
        data: {
          seriesId: series.id,
          effectiveFrom: monthOf(d.validFrom),
          monthlyPrice: monthlyPrice ?? 0,
          createdById: actor.id,
        },
      });
    }
    let created = 0;
    for (const date of dates) {
      if (skip.has(date)) continue;
      await tx.booking.create({ data: occurrenceData(series, date, actor.id) });
      created++;
    }
    await audit(tx, actor.id, "SERIES_CREATE", "RecurringSeries", series.id, {
      type: d.type,
      created,
      skippedConflicts: conflicts.map((c) => c.date),
      price,
    });
    return { seriesId: series.id, totalDates: dates.length, created, conflicts, applied: true };
  });
}

type SeriesRow = Awaited<ReturnType<typeof db.recurringSeries.findUniqueOrThrow>>;

function occurrenceData(
  s: Pick<
    SeriesRow,
    | "id"
    | "type"
    | "courtId"
    | "startMin"
    | "endMin"
    | "clientId"
    | "coachId"
    | "capacity"
    | "price"
    | "lights"
    | "notes"
  >,
  date: string,
  userId: string,
): Prisma.BookingUncheckedCreateInput {
  return {
    courtId: s.courtId,
    date,
    startMin: s.startMin,
    endMin: s.endMin,
    type: s.type,
    status: "CONFIRMADO",
    clientId: s.clientId,
    coachId: s.coachId,
    seriesId: s.id,
    capacity: s.type === "CLASE_GRUPAL" ? s.capacity : null,
    price: s.price,
    lights: s.lights,
    notes: s.notes,
    // Anulada: el motivo (notas de la serie) es el nombre que se ve en la grilla.
    label: s.type === "ANULADA" ? s.notes : null,
    createdById: userId,
  };
}

/**
 * Copia el roster de alumnos de la serie a ocurrencias de CLASE_GRUPAL recién creadas o revividas,
 * sin superar el cupo ni duplicar. Si el roster excede el cupo deja constancia en AuditLog.
 */
export async function fillRoster(
  tx: DbLike,
  series: { id: string; type: string; capacity: number | null },
  bookingIds: string[],
  auditUserId: string,
) {
  if (series.type !== "CLASE_GRUPAL" || !bookingIds.length) return;
  const roster = await tx.seriesParticipant.findMany({
    where: { seriesId: series.id },
    orderBy: { createdAt: "asc" },
  });
  if (!roster.length) return;
  const bookings = await tx.booking.findMany({
    where: { id: { in: bookingIds } },
    include: { participants: true },
  });
  const overflow: string[] = [];
  for (const b of bookings) {
    const present = new Set(b.participants.map((p) => p.clientId));
    let count = present.size;
    let full = false;
    for (const r of roster) {
      if (present.has(r.clientId)) continue;
      if (series.capacity != null && count >= series.capacity) {
        full = true;
        continue;
      }
      await tx.bookingParticipant.create({ data: { bookingId: b.id, clientId: r.clientId } });
      count++;
    }
    if (full) overflow.push(b.date);
  }
  if (overflow.length) {
    await audit(tx, auditUserId, "SERIES_MATERIALIZE_SKIP", "RecurringSeries", series.id, {
      reason: "ROSTER_OVER_CAPACITY",
      dates: overflow,
    });
  }
}

/** Cancelaciones hechas por el sistema (edición/baja de serie): sus filas se pueden regenerar. */
const SYSTEM = "SYSTEM";

type RevivableRow = {
  id: string;
  status: string;
  cancelSource: string | null;
  payments: { amount: number; voided: boolean }[];
  participants: { payments: { amount: number; voided: boolean }[] }[];
};

/** Fila CANCELADA por el sistema y sin pagos activos: se puede reutilizar (el @@unique impide otra). */
function isRevivable(r: RevivableRow): boolean {
  return r.status === "CANCELADO" && r.cancelSource === SYSTEM && activePaid(r) === 0;
}

function reviveData(
  s: Pick<
    SeriesRow,
    | "courtId"
    | "startMin"
    | "endMin"
    | "type"
    | "clientId"
    | "coachId"
    | "capacity"
    | "price"
    | "lights"
    | "notes"
  >,
): Prisma.BookingUncheckedUpdateInput {
  return {
    courtId: s.courtId,
    startMin: s.startMin,
    endMin: s.endMin,
    clientId: s.clientId,
    coachId: s.coachId,
    capacity: s.type === "CLASE_GRUPAL" ? s.capacity : null,
    price: s.price,
    lights: s.lights,
    notes: s.notes,
    status: "CONFIRMADO",
    cancelReason: null,
    cancelSource: null,
  };
}

/**
 * Extiende las series activas hasta hoy + 26 semanas (o `upTo` si es mayor). Idempotente:
 * nunca duplica (consulta lo existente y además rige @@unique([seriesId, date])) y nunca pisa
 * un turno existente (las fechas en conflicto se saltean y quedan en AuditLog).
 * Las filas canceladas por el sistema (edición de serie) se reutilizan; las canceladas o
 * liberadas por un usuario nunca se revierten.
 */
/**
 * Series a extender: las ya generadas hasta su fin de vigencia no tienen nada pendiente (evita abrir
 * una transacción por cada serie vencida en cada carga de la grilla).
 */
export function needsExtension<T extends { materializedUntil: string; validUntil: string | null }>(
  candidates: T[],
): T[] {
  return candidates.filter((s) => !s.validUntil || s.materializedUntil < s.validUntil);
}

export async function extendHorizon(
  opts: ServiceOpts & { upTo?: string; seriesId?: string } = {},
): Promise<{ created: number; skipped: number }> {
  const today = todayInClub(opts.now);
  const target = horizonFor(today, opts.upTo);
  const candidates = await db.recurringSeries.findMany({
    where: {
      active: true,
      materializedUntil: { lt: target },
      ...(opts.seriesId ? { id: opts.seriesId } : {}),
    },
    select: { id: true, materializedUntil: true, validUntil: true },
  });
  const due = needsExtension(candidates);
  let created = 0;
  let skipped = 0;
  for (const { id } of due) {
    const r = await writeTx(async (tx) => {
      const s = await tx.recurringSeries.findUnique({ where: { id }, include: { court: true } });
      if (!s || !s.active || !s.createdById || s.materializedUntil >= target)
        return { created: 0, skipped: 0 };
      // Cancha desactivada: no se generan turnos ocultos (que además sumarían deuda al cliente).
      if (!s.court.active) return { created: 0, skipped: 0 };
      // Al reactivar la cancha no se generan fechas pasadas: se retoma desde hoy.
      const next = addDays(s.materializedUntil, 1);
      const from = next < today ? today : next;
      const end = s.validUntil && s.validUntil < target ? s.validUntil : target;
      const dates = expandSeries({
        weekday: s.weekday,
        validFrom: s.validFrom,
        validUntil: s.validUntil,
        from,
        to: end,
      });
      const existing = new Map(
        (
          await tx.booking.findMany({
            where: { seriesId: id, date: { in: dates } },
            include: { payments: true, participants: { include: { payments: true } } },
          })
        ).map((b) => [b.date, b]),
      );
      const todo = dates.filter((x) => {
        const row = existing.get(x);
        return !row || isRevivable(row);
      });
      const conflicts = new Set((await conflictsForDates(tx, s, todo)).map((c) => c.date));
      let c = 0;
      const touched: string[] = [];
      for (const date of todo) {
        if (conflicts.has(date)) continue;
        const row = existing.get(date);
        if (row) {
          await tx.booking.update({ where: { id: row.id }, data: reviveData(s) });
          touched.push(row.id);
        } else {
          const nb = await tx.booking.create({ data: occurrenceData(s, date, s.createdById!) });
          touched.push(nb.id);
        }
        c++;
      }
      await fillRoster(tx, s, touched, s.createdById!);
      await tx.recurringSeries.update({ where: { id }, data: { materializedUntil: end } });
      if (conflicts.size) {
        await audit(tx, s.createdById!, "SERIES_MATERIALIZE_SKIP", "RecurringSeries", id, {
          dates: [...conflicts],
        });
      }
      return { created: c, skipped: conflicts.size };
    });
    created += r.created;
    skipped += r.skipped;
  }
  return { created, skipped };
}

// ------------------------------------------------------------- liberar fecha

async function loadSeriesBooking(tx: DbLike, id: string) {
  const b = await tx.booking.findUnique({
    where: { id },
    include: { payments: true, participants: { include: { payments: true } } },
  });
  if (!b) throw notFound("El turno");
  if (!b.seriesId) throw validation("El turno no pertenece a una serie.");
  return b;
}

function activePaid(b: {
  payments: { amount: number; voided: boolean }[];
  participants: { payments: { amount: number; voided: boolean }[] }[];
}) {
  return sumActive([...b.payments, ...b.participants.flatMap((p) => p.payments)]);
}

/** Las series de un grupo se editan desde Clases (así todos sus días y canchas quedan en sintonía). */
function assertNotGrouped(s: { groupId: string | null }, opts: SeriesOpts) {
  if (s.groupId && !opts.viaGroup)
    throw validation(
      "Este horario pertenece a un grupo de clases: editalo desde la pestaña Clases.",
    );
}

/**
 * Mismo día en las otras canchas/horarios del grupo de clases (una clase en varias canchas se libera,
 * se cancela o se repone entera). Vacío si el turno no es de un grupo.
 */
export async function groupSiblings(
  tx: DbLike,
  b: { id: string; seriesId: string | null; date: string },
) {
  if (!b.seriesId) return [];
  const s = await tx.recurringSeries.findUnique({
    where: { id: b.seriesId },
    select: { groupId: true },
  });
  if (!s?.groupId) return [];
  return tx.booking.findMany({
    where: {
      id: { not: b.id },
      date: b.date,
      series: { groupId: s.groupId, id: { not: b.seriesId } },
    },
    include: { payments: true, participants: { include: { payments: true } } },
  });
}

/** Libera una fecha puntual: la cancha queda libre y la serie sigue. */
export async function releaseDate(actor: SessionUser, bookingId: string) {
  assertAuthenticated(actor);
  return writeTx(async (tx) => {
    const b = await loadSeriesBooking(tx, bookingId);
    if (b.type === "ANULADA") assertAdmin(actor);
    if (b.status !== "CONFIRMADO") throw validation("Sólo se pueden liberar fechas confirmadas.");
    if (activePaid(b) > 0)
      throw validation(
        "La fecha tiene pagos registrados. Cancelá el turno o anulá los pagos primero.",
      );
    await tx.booking.update({ where: { id: b.id }, data: { status: "LIBERADO" } });
    const freed: FreedBooking[] = [b];
    for (const o of await groupSiblings(tx, b)) {
      if (o.status !== "CONFIRMADO" || activePaid(o) > 0) continue;
      await tx.booking.update({ where: { id: o.id }, data: { status: "LIBERADO" } });
      freed.push(o);
    }
    await notifyFreedSlots(tx, freed, { actorId: actor.id });
    await audit(tx, actor.id, "SERIES_RELEASE_DATE", "Booking", b.id, {
      seriesId: b.seriesId,
      date: b.date,
    });
    return { id: b.id };
  });
}

/** Revierte la liberación si la cancha sigue libre. */
export async function revertRelease(actor: SessionUser, bookingId: string) {
  assertAuthenticated(actor);
  return writeTx(async (tx) => {
    const b = await loadSeriesBooking(tx, bookingId);
    if (b.status !== "LIBERADO") throw validation("La fecha no está liberada.");
    const court = await tx.court.findUnique({ where: { id: b.courtId } });
    if (!court?.active) throw validation("La cancha está inactiva.");
    const conflicts = await findDbConflicts(tx, b, b.id);
    if (conflicts.length) throw conflictsError(conflicts);
    await tx.booking.update({ where: { id: b.id }, data: { status: "CONFIRMADO" } });
    for (const o of await groupSiblings(tx, b)) {
      if (o.status !== "LIBERADO") continue;
      const clash = await findDbConflicts(tx, o, o.id);
      if (clash.length) throw conflictsError(clash);
      await tx.booking.update({ where: { id: o.id }, data: { status: "CONFIRMADO" } });
    }
    await audit(tx, actor.id, "SERIES_REVERT_RELEASE", "Booking", b.id, {
      seriesId: b.seriesId,
      date: b.date,
    });
    return { id: b.id };
  });
}

/**
 * Cambia la cuota mensual (historial): rige desde `from` (por defecto el mes actual) y no altera
 * meses anteriores. No se permite fijarla en un mes pasado que ya tiene pagos.
 */
async function changeMonthlyPrice(
  tx: Tx,
  userId: string,
  seriesId: string,
  monthlyPrice: number,
  from: string | undefined,
  today: string,
) {
  const thisMonth = monthOf(today);
  // Una serie que todavía no empezó no tiene meses anteriores a su inicio: el cambio rige desde ahí.
  const startMonth = monthOf(
    (await tx.recurringSeries.findUniqueOrThrow({ where: { id: seriesId } })).validFrom,
  );
  const wanted = from ?? thisMonth;
  const effectiveFrom = wanted < startMonth ? startMonth : wanted;
  if (effectiveFrom < thisMonth) {
    const paid = await tx.payment.count({ where: { seriesId, period: { gte: effectiveFrom } } });
    if (paid > 0)
      throw validation(
        "No se puede cambiar la cuota de un mes pasado que ya tiene pagos registrados.",
      );
  }
  const changes = await tx.seriesPriceChange.findMany({ where: { seriesId } });
  const current = priceForMonth(changes, effectiveFrom);
  const same = changes.find((c) => c.effectiveFrom === effectiveFrom);
  if (!same && current === monthlyPrice) return;
  await tx.seriesPriceChange.upsert({
    where: { seriesId_effectiveFrom: { seriesId, effectiveFrom } },
    update: { monthlyPrice, createdById: userId },
    create: { seriesId, effectiveFrom, monthlyPrice, createdById: userId },
  });
  const all = await tx.seriesPriceChange.findMany({ where: { seriesId } });
  await tx.recurringSeries.update({
    where: { id: seriesId },
    data: { monthlyPrice: priceForMonth(all, thisMonth) },
  });
  await audit(tx, userId, "SERIES_PRICE_CHANGE", "RecurringSeries", seriesId, {
    monthlyPrice,
    effectiveFrom,
  });
}

// ---------------------------------------------------------- editar desde fecha

export const editSeriesSchema = z.object({
  seriesId: z.string().min(1),
  /** Primera fecha afectada (>= hoy). */
  fromDate: dateStr,
  courtId: z.string().min(1).optional(),
  weekday: z.number().int().min(0).max(6).optional(),
  startMin: z.number().int().optional(),
  endMin: z.number().int().optional(),
  validUntil: dateStr.optional().nullable(),
  clientId: optId.optional(),
  coachId: optId.optional(),
  capacity: z.number().int().min(1).max(100).optional().nullable(),
  price: z.number().int().min(0).optional(),
  lights: z.boolean().optional(),
  /** Cuota mensual por alumno (sólo ADMIN; aplica a todos los meses, también a los ya cobrados). */
  monthlyPrice: z.number().int().min(0).optional(),
  /** Mes (AAAA-MM) desde el que rige la nueva cuota; por defecto el mes actual. */
  monthlyPriceFrom: z.string().refine(isValidMonth, "Mes inválido (AAAA-MM).").optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  skipConflicts: z.boolean().optional(),
  previewOnly: z.boolean().optional(),
});

export interface EditSeriesReport {
  applied: boolean;
  cancelled: number;
  created: number;
  updated: number;
  conflicts: DateConflict[];
  /** Fechas con pagos que se mantienen sin cambios. */
  keptPaid: string[];
  /** Fechas liberadas por el usuario: se respetan. */
  keptReleased: string[];
}

export async function editSeriesFrom(
  actor: SessionUser,
  input: unknown,
  opts: SeriesOpts = {},
): Promise<EditSeriesReport> {
  assertAuthenticated(actor);
  const d = parseInput(editSeriesSchema, input);
  // Sólo ADMIN puede cambiar el precio: para RECEPCION se ignora (se conserva/recalcula).
  const priceOverride = actor.role === "ADMIN" ? d.price : undefined;
  const today = todayInClub(opts.now);
  if (d.fromDate < today) throw validation("Sólo se puede editar una serie desde hoy en adelante.");
  const hours = await getOpeningHours();

  return inTx(opts, async (tx) => {
    const s = await tx.recurringSeries.findUnique({ where: { id: d.seriesId } });
    if (!s) throw notFound("La serie");
    if (s.type === "ANULADA") assertAdmin(actor);
    if (!s.active) throw validation("La serie está dada de baja.");
    assertNotGrouped(s, opts);
    if (s.type === "FIJO" && d.clientId === null)
      throw validation("Los turnos fijos necesitan un cliente registrado.");

    const next = {
      type: s.type,
      courtId: d.courtId ?? s.courtId,
      weekday: d.weekday ?? s.weekday,
      startMin: d.startMin ?? s.startMin,
      endMin: d.endMin ?? s.endMin,
      validFrom: s.validFrom,
      validUntil: d.validUntil !== undefined ? d.validUntil : s.validUntil,
      clientId: d.clientId !== undefined ? d.clientId : s.clientId,
      coachId: d.coachId !== undefined ? d.coachId : s.coachId,
      capacity: d.capacity !== undefined ? d.capacity : s.capacity,
      notes: d.notes !== undefined ? d.notes || null : s.notes,
      lights: d.lights !== undefined ? d.lights : s.lights,
    };
    assertSeriesShape(next, hours);
    const court = await tx.court.findUnique({ where: { id: next.courtId } });
    if (!court || !court.active) throw validation("La cancha elegida no está disponible.");
    if (d.clientId && !(await tx.client.findUnique({ where: { id: d.clientId } })))
      throw notFound("El cliente");
    if (d.coachId && !(await tx.coach.findUnique({ where: { id: d.coachId } })))
      throw notFound("El profesor");

    const shapeChanged =
      next.weekday !== s.weekday ||
      next.startMin !== s.startMin ||
      next.endMin !== s.endMin ||
      next.lights !== s.lights;
    const price =
      s.billing === "MENSUAL"
        ? 0
        : priceOverride !== undefined
          ? priceOverride
          : shapeChanged
            ? (await priceFor(tx, next)).price
            : s.price;

    const rows = await tx.booking.findMany({
      where: { seriesId: s.id, date: { gte: d.fromDate } },
      include: { payments: true, participants: { include: { payments: true } } },
    });
    if (next.type === "CLASE_GRUPAL" && d.capacity !== undefined && next.capacity != null) {
      const maxEnrolled = Math.max(
        0,
        ...rows.filter((r) => r.status !== "CANCELADO").map((r) => r.participants.length),
      );
      if (next.capacity < maxEnrolled)
        throw validation(
          `No se puede reducir el cupo a ${next.capacity}: hay clases con ${maxEnrolled} alumnos inscriptos.`,
        );
    }
    // Clasificación de las filas existentes desde la fecha de edición.
    const keptPaid = rows.filter((r) => r.status === "CONFIRMADO" && activePaid(r) > 0);
    const keptReleased = rows.filter((r) => r.status === "LIBERADO"); // decisión explícita del usuario
    const replaceable = rows.filter((r) => r.status === "CONFIRMADO" && activePaid(r) === 0);
    const revivable = rows.filter(isRevivable);
    const frozen = new Set<string>([
      ...keptPaid.map((r) => r.date),
      ...keptReleased.map((r) => r.date),
      // canceladas por un usuario (o con pagos) no se regeneran
      ...rows.filter((r) => r.status === "CANCELADO" && !isRevivable(r)).map((r) => r.date),
    ]);

    const target = horizonFor(today);
    const reach = s.materializedUntil > target ? s.materializedUntil : target;
    const end = next.validUntil && next.validUntil < reach ? next.validUntil : reach;
    const from = d.fromDate > s.validFrom ? d.fromDate : s.validFrom;
    const dates = expandSeries({
      weekday: next.weekday,
      validFrom: s.validFrom,
      validUntil: next.validUntil,
      from,
      to: end,
    }).filter((x) => !frozen.has(x));

    const conflicts = await conflictsForDates(
      tx,
      next,
      dates,
      replaceable.map((r) => r.id),
    );
    const report: EditSeriesReport = {
      applied: false,
      cancelled: replaceable.length,
      created: 0,
      updated: 0,
      conflicts,
      keptPaid: keptPaid.map((r) => r.date),
      keptReleased: keptReleased.map((r) => r.date),
    };
    if (d.previewOnly || (conflicts.length && !d.skipConflicts)) return report;

    const skip = new Set(conflicts.map((c) => c.date));
    for (const r of replaceable) {
      await tx.booking.update({
        where: { id: r.id },
        data: { status: "CANCELADO", cancelReason: "edición de serie", cancelSource: SYSTEM },
      });
    }
    await tx.recurringSeries.update({
      where: { id: s.id },
      data: {
        courtId: next.courtId,
        weekday: next.weekday,
        startMin: next.startMin,
        endMin: next.endMin,
        validUntil: next.validUntil ?? null,
        clientId: next.clientId,
        coachId: next.coachId,
        capacity: next.type === "CLASE_GRUPAL" ? next.capacity : null,
        notes: next.notes,
        lights: next.lights,
        price,
        // Todo lo generado/mantenido llega hasta `end`.
        materializedUntil: end,
      },
    });
    if (s.billing === "MENSUAL" && actor.role === "ADMIN" && d.monthlyPrice !== undefined) {
      await changeMonthlyPrice(tx, actor.id, s.id, d.monthlyPrice, d.monthlyPriceFrom, today);
    }
    const fresh = { ...s, ...next, capacity: next.capacity ?? null, price };
    const byDate = new Map([...replaceable, ...revivable].map((r) => [r.date, r]));
    const touched: string[] = [];
    for (const date of dates) {
      if (skip.has(date)) continue;
      const old = byDate.get(date);
      if (old) {
        await tx.booking.update({ where: { id: old.id }, data: reviveData(fresh) });
        touched.push(old.id);
        report.updated++;
      } else {
        const nb = await tx.booking.create({ data: occurrenceData(fresh, date, actor.id) });
        touched.push(nb.id);
        report.created++;
      }
    }
    await fillRoster(tx, fresh, touched, actor.id);
    report.cancelled = replaceable.filter(
      (r) => !dates.includes(r.date) || skip.has(r.date),
    ).length;
    report.applied = true;
    // Las fechas que cambiaron de horario o cancha pueden haber dejado lugar donde estaban.
    await notifyFreedSlots(tx, replaceable, { actorId: actor.id, now: opts.now });
    await audit(tx, actor.id, "SERIES_EDIT", "RecurringSeries", s.id, {
      fromDate: d.fromDate,
      changes: { ...d, seriesId: undefined },
      cancelled: report.cancelled,
      created: report.created,
      updated: report.updated,
      keptPaid: report.keptPaid,
      keptReleased: report.keptReleased,
      skippedConflicts: conflicts.map((c) => c.date),
    });
    return report;
  });
}

// ------------------------------------------------------------------ dar de baja

export async function endSeries(
  actor: SessionUser,
  input: { seriesId: string; effectiveFrom: string },
  opts: SeriesOpts = {},
) {
  assertAuthenticated(actor);
  const today = todayInClub(opts.now);
  if (!isValidDateStr(input.effectiveFrom)) throw validation("Fecha inválida.");
  if (input.effectiveFrom < today) throw validation("La baja rige desde hoy en adelante.");
  return inTx(opts, async (tx) => {
    const s = await tx.recurringSeries.findUnique({ where: { id: input.seriesId } });
    if (!s) throw notFound("La serie");
    if (s.type === "ANULADA") assertAdmin(actor);
    if (!s.active) throw validation("La serie ya está dada de baja.");
    assertNotGrouped(s, opts);
    const rows = await tx.booking.findMany({
      where: { seriesId: s.id, date: { gte: input.effectiveFrom }, status: { not: "CANCELADO" } },
      include: { payments: true, participants: { include: { payments: true } } },
    });
    const kept = rows.filter((r) => activePaid(r) > 0);
    const toCancel = rows.filter((r) => activePaid(r) === 0);
    for (const r of toCancel) {
      await tx.booking.update({
        where: { id: r.id },
        data: { status: "CANCELADO", cancelReason: "baja de serie", cancelSource: SYSTEM },
      });
    }
    await notifyFreedSlots(
      tx,
      toCancel.filter((r) => r.status === "CONFIRMADO"),
      { actorId: actor.id, now: opts.now },
    );
    const lastDate = addDays(input.effectiveFrom, -1);
    const fullyEnded = compareDates(lastDate, s.validFrom) < 0;
    await tx.recurringSeries.update({
      where: { id: s.id },
      data: {
        validUntil: fullyEnded ? s.validUntil : lastDate,
        active: fullyEnded ? false : true,
        materializedUntil:
          s.materializedUntil > lastDate && !fullyEnded ? lastDate : s.materializedUntil,
      },
    });
    await audit(tx, actor.id, "SERIES_END", "RecurringSeries", s.id, {
      effectiveFrom: input.effectiveFrom,
      cancelled: toCancel.length,
      keptPaid: kept.map((r) => r.date),
    });
    return { cancelled: toCancel.length, keptPaid: kept.map((r) => r.date), ended: fullyEnded };
  });
}

// ---------------------------------------------------------------------- lecturas

export interface SeriesFilters {
  status?: "ACTIVAS" | "FINALIZADAS" | "TODAS";
  type?: string;
  courtId?: string;
  weekday?: number;
}

export async function listSeries(
  actor: SessionUser,
  filters: SeriesFilters = {},
  opts: ServiceOpts = {},
) {
  assertAuthenticated(actor);
  const today = todayInClub(opts.now);
  const rows = await db.recurringSeries.findMany({
    where: {
      offGrid: false,
      ...(filters.type ? { type: filters.type } : {}),
      ...(filters.courtId ? { courtId: filters.courtId } : {}),
      ...(filters.weekday !== undefined ? { weekday: filters.weekday } : {}),
    },
    include: { court: true, client: true, coach: true },
    orderBy: [{ weekday: "asc" }, { startMin: "asc" }],
  });
  const withState = rows.map((s) => ({
    ...s,
    finished: !s.active || (s.validUntil !== null && s.validUntil < today),
  }));
  const status = filters.status ?? "ACTIVAS";
  return withState.filter((s) =>
    status === "TODAS" ? true : status === "ACTIVAS" ? !s.finished : s.finished,
  );
}

export type SeriesListItem = Awaited<ReturnType<typeof listSeries>>[number];

export async function getSeries(actor: SessionUser, id: string) {
  assertAuthenticated(actor);
  const s = await db.recurringSeries.findUnique({
    where: { id },
    include: { court: true, client: true, coach: true },
  });
  if (!s) throw notFound("La serie");
  const bookings = await db.booking.findMany({
    where: { seriesId: id },
    orderBy: { date: "asc" },
    include: { payments: true, participants: { include: { payments: true } } },
  });
  return {
    series: s,
    occurrences: bookings.map((b) => ({
      id: b.id,
      date: b.date,
      status: b.status,
      price: b.price,
      paid: activePaid(b),
      cancelReason: b.cancelReason,
    })),
  };
}

export type { Tx, AppError };
