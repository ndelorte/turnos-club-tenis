import { z } from "zod";
import { priceForMonth, studentFeeForMonth } from "@/domain/monthly";
import { findConflicts } from "@/domain/overlap";
import { paymentStatus, sumActive, groupTotalDue } from "@/domain/payments";
import { suggestPrice } from "@/domain/pricing";
import { assertValidBookingRange, isInPast } from "@/domain/schedule";
import { isValidDateStr, minToHHmm, monthOf } from "@/domain/time";
import {
  DomainError,
  INTERPARQUE_PLAYERS,
  bookingTypeLabel,
  hasParticipants,
} from "@/domain/types";
import { db, isOverlapViolation, writeTx, type DbLike, type Tx } from "./db";
import { type FreedBooking, notifyFreedSlots } from "./slot-alerts";
import { audit } from "./audit";
import { type SessionUser, assertAuthenticated, assertAdmin } from "./auth";
import { AppError, notFound, validation } from "./errors";
import { ensureCoachClient } from "./coaches";
import { getOpeningHours, getTariffs } from "./settings";
import { lightsOnFor } from "./lights";
import { parseInput } from "./validate";
import { extendHorizon, groupSiblings } from "./recurring";

export const MANUAL_TYPES = [
  "DIA",
  "CLASE_PARTICULAR",
  "CLASE_GRUPAL",
  "INTERPARQUE",
  "ANULADA",
] as const;

export interface ConflictInfo {
  id: string;
  startMin: number;
  endMin: number;
  type: string;
  label: string;
}

export interface ServiceOpts {
  /** Reloj inyectable para tests. */
  now?: Date;
}

const dateStr = z.string().refine(isValidDateStr, "Fecha inválida.");
const optId = z
  .string()
  .optional()
  .nullable()
  .transform((v) => v || null);

export const createBookingSchema = z.object({
  courtId: z.string().min(1, "Elegí una cancha."),
  date: dateStr,
  startMin: z.number().int(),
  endMin: z.number().int(),
  type: z.enum(MANUAL_TYPES),
  clientId: optId,
  coachId: optId,
  capacity: z.number().int().min(1).max(100).optional().nullable(),
  /** Con luz (sólo turno del día y fijo): define la tarifa. */
  lights: z.boolean().optional().default(false),
  /** Precio manual (cualquier rol); si no se manda, lo calcula el servidor con las tarifas. */
  price: z.number().int().min(0).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  /** Turno del día sin cliente registrado: nombre temporal que se ve en la reserva. */
  tempName: z.string().trim().max(80).optional().nullable(),
  /** Interparque: los (hasta 2) jugadores del partido; cada uno debe el fijo por jugador. */
  playerIds: z.array(z.string().min(1)).max(INTERPARQUE_PLAYERS).optional().default([]),
  /** Cualquier rol puede confirmar explícitamente un turno en el pasado. */
  confirmPast: z.boolean().optional(),
});
export type CreateBookingInput = z.input<typeof createBookingSchema>;

/** Qué ocupa la cancha, en el idioma del club (para los mensajes de conflicto). */
export function labelOf(b: {
  client?: { name: string } | null;
  coach?: { name: string } | null;
  tournament?: { name: string; format: string | null; master?: boolean } | null;
  label?: string | null;
  type: string;
}) {
  const kind = bookingTypeLabel(b.type, b.tournament?.format, b.tournament?.master);
  if (b.tournament) return `${kind}: ${b.tournament.name}`;
  const who = b.client?.name ?? b.coach?.name ?? b.label;
  return who ? `${kind} · ${who}` : kind;
}

export function conflictsError(conflicts: ConflictInfo[]) {
  const first = conflicts[0];
  const msg =
    conflicts.length === 1
      ? `La cancha ya está ocupada de ${minToHHmm(first.startMin)} a ${minToHHmm(first.endMin)} (${first.label}).`
      : `La cancha ya está ocupada en ${conflicts.length} turnos que se pisan con el horario elegido.`;
  return new AppError("CONFLICT", msg, { conflicts });
}

/** Busca solapamientos dentro de la transacción. `excludeId` para ediciones. */
export async function findDbConflicts(
  tx: DbLike,
  c: { courtId: string; date: string; startMin: number; endMin: number },
  excludeId?: string | string[],
): Promise<ConflictInfo[]> {
  const excluded =
    excludeId === undefined ? [] : Array.isArray(excludeId) ? excludeId : [excludeId];
  const rows = await tx.booking.findMany({
    where: {
      courtId: c.courtId,
      date: c.date,
      status: "CONFIRMADO",
      ...(excluded.length ? { id: { notIn: excluded } } : {}),
    },
    include: { client: true, coach: true, tournament: true },
  });
  return findConflicts(c, rows).map((r) => ({
    id: r.id,
    startMin: r.startMin,
    endMin: r.endMin,
    type: r.type,
    label: labelOf(r),
  }));
}

/** Traduce la EXCLUDE constraint anti-solapamiento (defensa en profundidad) a un CONFLICT amigable. */
export function mapOverlapError(e: unknown): never {
  if (isOverlapViolation(e)) {
    throw new AppError("CONFLICT", "La cancha ya está ocupada en ese horario.");
  }
  throw e;
}

/** ¿El profesor no paga la cancha (ej. los dueños)? Sus clases particulares valen $0. */
export async function coachPaysNothing(tx: DbLike, type: string, coachId?: string | null) {
  if (type !== "CLASE_PARTICULAR" || !coachId) return false;
  const c = await tx.coach.findUnique({ where: { id: coachId }, select: { freeCourt: true } });
  return !!c?.freeCourt;
}

async function suggestFor(
  tx: DbLike,
  p: {
    type: string;
    startMin: number;
    endMin: number;
    lights: boolean;
    coachId?: string | null;
    /** Con fecha, se tiene en cuenta la hora en que se prendió la luz ese día. */
    date?: string | null;
  },
) {
  if (await coachPaysNothing(tx, p.type, p.coachId)) return { price: 0, warning: null };
  const lightsOnMin = p.date ? await lightsOnFor(tx, p.date) : null;
  return suggestPrice({
    tariffs: await getTariffs(tx),
    type: p.type,
    startMin: p.startMin,
    endMin: p.endMin,
    lights: p.lights,
    lightsOnMin,
  });
}

export async function suggestBookingPrice(
  actor: SessionUser,
  input: {
    type: string;
    startMin: number;
    endMin: number;
    lights?: boolean;
    coachId?: string | null;
    date?: string | null;
  },
) {
  assertAuthenticated(actor);
  return suggestFor(db, { ...input, lights: !!input.lights });
}

export async function assertCourtActive(tx: DbLike, courtId: string) {
  const court = await tx.court.findUnique({ where: { id: courtId } });
  if (!court) throw notFound("La cancha");
  if (!court.active) throw validation("La cancha está inactiva.");
  return court;
}

export async function createBooking(actor: SessionUser, input: unknown, opts: ServiceOpts = {}) {
  assertAuthenticated(actor);
  const data = parseInput(createBookingSchema, input);
  const now = opts.now ?? new Date();

  const hours = await getOpeningHours();
  try {
    assertValidBookingRange({
      hours,
      date: data.date,
      startMin: data.startMin,
      endMin: data.endMin,
    });
  } catch (e) {
    if (e instanceof DomainError) throw validation(e.message);
    throw e;
  }
  if (isInPast(data.date, data.startMin, now)) {
    if (!data.confirmPast) {
      throw new AppError("VALIDATION", "El turno está en el pasado. Confirmá para crearlo igual.", {
        needsPastConfirmation: true,
      });
    }
  }

  if (data.type === "ANULADA") {
    // Cancha fuera de servicio: sólo ADMIN; el motivo es el nombre del bloque; no se cobra ni lleva cliente.
    assertAdmin(actor);
    if (!data.notes) throw validation("Indicá el motivo de la anulación.");
  } else if (data.type === "CLASE_GRUPAL") {
    if (!data.coachId) throw validation("Elegí el profesor de la clase.");
    if (!data.capacity) throw validation("Indicá el cupo de la clase grupal.");
  } else if (data.type === "CLASE_PARTICULAR") {
    // El alumno es opcional: la planilla del club registra el bloque del profesor.
    if (!data.coachId) throw validation("Elegí el profesor de la clase.");
  }
  // El cliente de un turno del día es opcional: la grilla marca «Sin cliente» hasta que se asigne.

  // Materializar fijos hasta esa fecha para que el chequeo de solapamiento los vea (fuera de la tx).
  await extendHorizon({ upTo: data.date, now });
  return writeTx(async (tx) => {
    await assertCourtActive(tx, data.courtId);
    let clientId = data.clientId;
    const client = clientId ? await tx.client.findUnique({ where: { id: clientId } }) : null;
    if (clientId && !client) throw notFound("El cliente");
    if (data.coachId && !(await tx.coach.findUnique({ where: { id: data.coachId } })))
      throw notFound("El profesor");
    // Clase particular: la cancha siempre queda a cargo del profesor; el alumno es sólo informativo.
    let studentLabel: string | null = null;
    // Nombre temporal: sólo para turnos del día sin cliente registrado (los fijos necesitan cliente).
    const tempName = data.tempName?.trim() || null;
    if (tempName && data.type !== "DIA")
      throw validation("El nombre temporal sólo se usa en turnos del día.");
    if (tempName && !clientId) studentLabel = tempName;
    if (data.type === "CLASE_PARTICULAR" && data.coachId) {
      studentLabel = client?.name ?? null;
      clientId = await ensureCoachClient(tx, data.coachId);
    }

    const conflicts = await findDbConflicts(tx, data);
    if (conflicts.length) throw conflictsError(conflicts);

    const voided = data.type === "ANULADA";
    const suggestion = voided ? { price: 0, warning: undefined } : await suggestFor(tx, data);
    // Cualquier rol puede fijar el precio a mano; queda registrado cuando difiere del sugerido.
    let price = suggestion.price;
    let overridden = false;
    if (!voided && data.price != null && data.price !== suggestion.price) {
      price = data.price;
      overridden = true;
    }

    try {
      const booking = await tx.booking.create({
        data: {
          courtId: data.courtId,
          date: data.date,
          startMin: data.startMin,
          endMin: data.endMin,
          type: data.type,
          clientId: voided ? null : clientId,
          label: voided ? data.notes : studentLabel,
          coachId: voided ? null : data.coachId,
          capacity:
            data.type === "CLASE_GRUPAL"
              ? data.capacity
              : data.type === "INTERPARQUE"
                ? INTERPARQUE_PLAYERS
                : null,
          lights: data.lights,
          price,
          notes: data.notes || null,
          createdById: actor.id,
        },
      });
      const playerIds = [...new Set(data.playerIds)];
      if (playerIds.length && data.type !== "INTERPARQUE")
        throw validation("Sólo los partidos de Interparque llevan jugadores al crearse.");
      if (playerIds.length) {
        const found = await tx.client.count({ where: { id: { in: playerIds } } });
        if (found !== playerIds.length) throw notFound("El jugador");
        await tx.bookingParticipant.createMany({
          data: playerIds.map((clientId) => ({ bookingId: booking.id, clientId })),
        });
      }
      await audit(tx, actor.id, "BOOKING_CREATE", "Booking", booking.id, {
        courtId: data.courtId,
        date: data.date,
        startMin: data.startMin,
        endMin: data.endMin,
        type: data.type,
        ...(playerIds.length ? { playerIds } : {}),
        price,
        ...(overridden ? { suggestedPrice: suggestion.price } : {}),
      });
      return { ...booking, priceWarning: suggestion.warning };
    } catch (e) {
      return mapOverlapError(e);
    }
  });
}

const updateSchema = z.object({
  id: z.string().min(1),
  courtId: z.string().min(1).optional(),
  date: dateStr.optional(),
  startMin: z.number().int().optional(),
  endMin: z.number().int().optional(),
  clientId: optId.optional(),
  coachId: optId.optional(),
  capacity: z.number().int().min(1).max(100).optional().nullable(),
  price: z.number().int().min(0).optional(),
  lights: z.boolean().optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  label: z.string().trim().max(80).optional().nullable(),
  players: z.string().trim().max(200).optional().nullable(),
  /** Resultado de un partido de torneo mensual. */
  result: z.string().trim().max(80).optional().nullable(),
});

/** Edita/reprograma un turno. Reglas de horario y conflicto idénticas al alta. Precio: cualquier rol (queda en auditoría). */
export async function updateBooking(actor: SessionUser, input: unknown, opts: ServiceOpts = {}) {
  assertAuthenticated(actor);
  const data = parseInput(updateSchema, input);
  const now = opts.now ?? new Date();

  const hours = await getOpeningHours();
  const existing = await db.booking.findUnique({ where: { id: data.id }, select: { date: true } });
  await extendHorizon({ upTo: data.date ?? existing?.date, now });
  return writeTx(async (tx) => {
    const cur = await tx.booking.findUnique({ where: { id: data.id } });
    if (!cur) throw notFound("El turno");
    if (cur.type === "ANULADA") assertAdmin(actor);
    if (cur.status !== "CONFIRMADO") throw validation("Sólo se pueden editar turnos confirmados.");
    if (data.capacity != null) {
      const enrolled = await tx.bookingParticipant.count({ where: { bookingId: cur.id } });
      if (data.capacity < enrolled)
        throw validation(
          `No se puede reducir el cupo a ${data.capacity}: hay ${enrolled} alumnos inscriptos.`,
        );
    }

    const next = {
      courtId: data.courtId ?? cur.courtId,
      date: data.date ?? cur.date,
      startMin: data.startMin ?? cur.startMin,
      endMin: data.endMin ?? cur.endMin,
    };
    if (cur.seriesId && next.date !== cur.date) {
      throw validation(
        "Para mover una fecha de un fijo, liberá esta fecha y creá un turno del día.",
      );
    }
    const moved =
      next.courtId !== cur.courtId ||
      next.date !== cur.date ||
      next.startMin !== cur.startMin ||
      next.endMin !== cur.endMin;
    if (moved) {
      try {
        assertValidBookingRange({ hours, ...next });
      } catch (e) {
        if (e instanceof DomainError) throw validation(e.message);
        throw e;
      }
      await assertCourtActive(tx, next.courtId);
      const conflicts = await findDbConflicts(tx, next, cur.id);
      if (conflicts.length) throw conflictsError(conflicts);
    }
    // Mismas reglas de cliente/profesor que en el alta (y referencias existentes: un id inválido
    // no debe terminar como "cancha ocupada" como un solapamiento).
    // Sólo se valida lo que la edición cambia (datos viejos/importados incompletos no bloquean).
    if (data.coachId === null && cur.type.startsWith("CLASE_"))
      throw validation("Elegí el profesor de la clase.");
    if (data.clientId && !(await tx.client.findUnique({ where: { id: data.clientId } })))
      throw notFound("El cliente");
    if (data.coachId && !(await tx.coach.findUnique({ where: { id: data.coachId } })))
      throw notFound("El profesor");
    const patch: Record<string, unknown> = { ...next };
    if (data.clientId !== undefined) patch.clientId = data.clientId;
    // Al asignar un cliente registrado a un turno del día, el nombre temporal deja de hacer falta.
    if (data.clientId && cur.type === "DIA" && data.label === undefined) patch.label = null;
    if (data.coachId !== undefined) patch.coachId = data.coachId;
    if (data.capacity !== undefined) patch.capacity = data.capacity;
    if (data.notes !== undefined) patch.notes = data.notes || null;
    if (data.label !== undefined) patch.label = data.label || null;
    if (data.players !== undefined) {
      if (!cur.tournamentId && data.players)
        throw validation("Sólo los partidos de torneo tienen jugadores.");
      patch.players = data.players || null;
    }
    if (data.result !== undefined) {
      if (!cur.tournamentId && cur.type !== "INTERPARQUE")
        throw validation("Sólo los partidos de torneo e Interparque tienen resultado.");
      patch.result = data.result || null;
    }
    if (data.lights !== undefined) patch.lights = data.lights;
    if (data.price !== undefined) patch.price = data.price;
    else if (next.startMin !== cur.startMin || next.endMin !== cur.endMin) {
      // Cambió la duración o el horario: si el precio seguía a la tarifa, se recalcula solo
      // (un precio puesto a mano se respeta).
      const before = await suggestFor(tx, cur);
      if (before.price === cur.price) {
        const after = await suggestFor(tx, { ...cur, ...next });
        patch.price = after.price;
      }
    }
    try {
      const updated = await tx.booking.update({ where: { id: cur.id }, data: patch });
      // Se fue a otro horario o se acortó: puede haber dejado lugar donde estaba.
      if (moved) await notifyFreedSlots(tx, [cur], { actorId: actor.id, now });
      let suggestedPrice: number | null = null;
      let priceWarning: "SIN_TARIFA" | null = null;
      if (moved || updated.lights !== cur.lights) {
        const sug = await suggestFor(tx, {
          date: updated.date,
          coachId: updated.coachId,
          type: updated.type,
          startMin: updated.startMin,
          endMin: updated.endMin,
          lights: updated.lights,
        });
        suggestedPrice = sug.price;
        priceWarning = sug.warning;
      }
      await audit(
        tx,
        actor.id,
        data.price !== undefined && data.price !== cur.price
          ? "BOOKING_PRICE_EDIT"
          : "BOOKING_UPDATE",
        "Booking",
        cur.id,
        {
          from: { ...pick(cur, ["courtId", "date", "startMin", "endMin", "price"]) },
          to: patch,
        },
      );
      return { ...updated, suggestedPrice, priceWarning };
    } catch (e) {
      return mapOverlapError(e);
    }
  });
}

function pick<T extends object, K extends keyof T>(o: T, keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((k) => [k, o[k]])) as Pick<T, K>;
}

const cancelSchema = z.object({
  id: z.string().min(1),
  reason: z.string().trim().max(300).optional().nullable(),
  /** Anular también los pagos del turno (sólo ADMIN). Si no, quedan como saldo a favor. */
  voidPayments: z.boolean().optional(),
});

export async function cancelBooking(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const data = parseInput(cancelSchema, input);
  if (data.voidPayments) assertAdmin(actor);
  return writeTx(async (tx) => {
    const cur = await tx.booking.findUnique({
      where: { id: data.id },
      include: { payments: true, participants: { include: { payments: true } } },
    });
    if (!cur) throw notFound("El turno");
    if (cur.type === "ANULADA") assertAdmin(actor);
    if (cur.status === "CANCELADO") throw validation("El turno ya está cancelado.");
    const allPayments = [...cur.payments, ...cur.participants.flatMap((p) => p.payments)];
    const paid = sumActive(allPayments);
    let voided = 0;
    if (data.voidPayments) {
      for (const p of allPayments.filter((x) => !x.voided)) {
        await tx.payment.update({
          where: { id: p.id },
          data: { voided: true, voidedById: actor.id, voidedAt: new Date() },
        });
        await audit(tx, actor.id, "PAYMENT_VOID", "Payment", p.id, {
          amount: p.amount,
          reason: "cancelación de turno",
          bookingId: cur.id,
        });
        voided += p.amount;
      }
    }
    await tx.booking.update({
      where: { id: cur.id },
      data: { status: "CANCELADO", cancelReason: data.reason || null, cancelSource: "USER" },
    });
    const freed: FreedBooking[] = cur.status === "CONFIRMADO" ? [cur] : [];
    // Clase de un grupo en varias canchas: se cancela entera (el mismo día en las otras canchas).
    for (const o of await groupSiblings(tx, cur)) {
      if (o.status === "CANCELADO") continue;
      await tx.booking.update({
        where: { id: o.id },
        data: { status: "CANCELADO", cancelReason: data.reason || null, cancelSource: "USER" },
      });
      if (o.status === "CONFIRMADO") freed.push(o);
    }
    await notifyFreedSlots(tx, freed, { actorId: actor.id });
    await audit(tx, actor.id, "BOOKING_CANCEL", "Booking", cur.id, {
      reason: data.reason ?? null,
      paidAtCancel: paid,
      voidedPayments: voided,
    });
    return { id: cur.id, paid, voided, creditLeft: paid - voided };
  });
}

// ------------------------------------------------------------------ intercambiar canchas

const swapSchema = z.object({ id: z.string().min(1), otherId: z.string().min(1) });

/**
 * Intercambia las canchas de dos turnos confirmados del mismo día (cada uno conserva su horario).
 * Con `check`, sólo informa si se puede (sin escribir). Se puede si cada turno entra en la cancha
 * del otro sin pisar a un tercero.
 */
export async function swapCourts(
  actor: SessionUser,
  input: unknown,
  opts: ServiceOpts & { check?: boolean } = {},
): Promise<{ possible: boolean; reason?: string }> {
  assertAuthenticated(actor);
  const d = parseInput(swapSchema, input);
  if (d.id === d.otherId) return { possible: false, reason: "Es el mismo turno." };
  return writeTx(async (tx) => {
    const [a, b] = await Promise.all([
      tx.booking.findUnique({ where: { id: d.id } }),
      tx.booking.findUnique({ where: { id: d.otherId } }),
    ]);
    if (!a || !b) throw notFound("El turno");
    const no = (reason: string) => {
      if (opts.check) return { possible: false, reason };
      throw validation(reason);
    };
    if (a.status !== "CONFIRMADO" || b.status !== "CONFIRMADO")
      return no("Sólo se pueden intercambiar turnos confirmados.");
    if (a.date !== b.date) return no("Los turnos deben ser del mismo día.");
    if (a.courtId === b.courtId) return no("Los turnos están en la misma cancha.");
    if ((a.type === "ANULADA" || b.type === "ANULADA") && actor.role !== "ADMIN")
      return no("Sólo un administrador mueve canchas fuera de servicio.");
    // Libera a los dos mientras se valida (la restricción sólo mira turnos confirmados).
    const ids = [a.id, b.id];
    const clash = [
      ...(await findDbConflicts(tx, { ...a, courtId: b.courtId }, ids)),
      ...(await findDbConflicts(tx, { ...b, courtId: a.courtId }, ids)),
    ];
    if (clash.length) return no("No se pueden intercambiar: hay otro turno en el medio.");
    if (opts.check) return { possible: true };
    await tx.booking.update({ where: { id: a.id }, data: { status: "LIBERADO" } });
    await tx.booking.update({ where: { id: b.id }, data: { status: "LIBERADO" } });
    await tx.booking.update({
      where: { id: a.id },
      data: { courtId: b.courtId, status: "CONFIRMADO" },
    });
    await tx.booking.update({
      where: { id: b.id },
      data: { courtId: a.courtId, status: "CONFIRMADO" },
    });
    await audit(tx, actor.id, "BOOKING_SWAP_COURTS", "Booking", a.id, {
      with: b.id,
      date: a.date,
      courts: { [a.id]: [a.courtId, b.courtId], [b.id]: [b.courtId, a.courtId] },
    });
    return { possible: true };
  });
}

// ------------------------------------------------------------------ lecturas

const bookingInclude = {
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

export function dueOf(b: { type: string; price: number; participants: unknown[] }): number {
  return hasParticipants(b.type) ? groupTotalDue(b.price, b.participants.length) : b.price;
}

export function paidOf(b: {
  payments: { amount: number; voided: boolean }[];
  participants: { payments: { amount: number; voided: boolean }[] }[];
}): number {
  return sumActive([...b.payments, ...b.participants.flatMap((p) => p.payments)]);
}

type Raw = Awaited<ReturnType<typeof getRaw>>;

interface FeePayment {
  id: string;
  amount: number;
  method: string;
  voided: boolean;
  paidAt: Date;
  notes: string | null;
  clientId: string | null;
  clientName: string | null;
}
/** Cuotas mensuales de entrenamiento por serie y mes ("seriesId:YYYY-MM"). */
export type FeeMap = Map<string, FeePayment[]>;

const feeKey = (seriesId: string, period: string) => `${seriesId}:${period}`;

/** Carga las cuotas mensuales de las series MENSUAL que aparecen en `rows`. */
export async function loadFees(
  rows: { date: string; series: { id: string; billing: string } | null }[],
  client: DbLike = db,
): Promise<FeeMap> {
  const monthly = rows.filter((r) => r.series?.billing === "MENSUAL");
  const map: FeeMap = new Map();
  if (!monthly.length) return map;
  const payments = await client.payment.findMany({
    where: {
      seriesId: { in: [...new Set(monthly.map((r) => r.series!.id))] },
      period: { in: [...new Set(monthly.map((r) => monthOf(r.date)))] },
    },
    include: { client: true },
    orderBy: { paidAt: "asc" },
  });
  for (const p of payments) {
    const key = feeKey(p.seriesId!, p.period!);
    map.set(key, [...(map.get(key) ?? []), { ...p, clientName: p.client?.name ?? null }]);
  }
  return map;
}

/** Lo que deben de inscripción los jugadores de un partido de torneo mensual. */
export interface PlayersOwed {
  /** Total adeudado (0 = al día). */
  amount: number;
  /** Jugadores del partido que deben, con cuántas inscripciones impagas tiene cada uno. */
  debtors: { name: string; count: number }[];
}

/**
 * Partidos de torneo mensual con jugadores cargados: lo que esos jugadores todavía deben de su
 * inscripción en el torneo (0 = al día) y quién. Se muestra en la planilla; el cobro es sobre la inscripción.
 */
export async function loadPlayersOwed(
  rows: {
    id: string;
    tournamentId: string | null;
    tournament: { entryFee: number; format: string | null } | null;
    participants: { clientId: string; client?: { name: string } | null }[];
  }[],
  client: DbLike = db,
): Promise<Map<string, PlayersOwed>> {
  const out = new Map<string, PlayersOwed>();
  const mine = rows.filter(
    (r) => r.tournamentId && r.tournament?.format === "MENSUAL" && r.participants.length,
  );
  if (!mine.length) return out;
  const entries = await client.tournamentEntry.findMany({
    where: { tournamentId: { in: [...new Set(mine.map((r) => r.tournamentId!))] } },
    include: { payments: true },
  });
  const idsOf = (raw: string | null): string[] => {
    try {
      const v = raw ? JSON.parse(raw) : [];
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  for (const r of mine) {
    const players = new Set(r.participants.map((p) => p.clientId));
    let amount = 0;
    const counts = new Map<string, number>();
    for (const e of entries) {
      if (e.tournamentId !== r.tournamentId) continue;
      const mineIds = idsOf(e.clientIds).filter((id) => players.has(id));
      if (!mineIds.length) continue;
      const pending = Math.max(0, (e.fee ?? r.tournament!.entryFee) - sumActive(e.payments));
      if (pending <= 0) continue;
      amount += pending;
      for (const id of mineIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const debtors = r.participants
      .filter((p) => counts.has(p.clientId))
      .map((p) => ({ name: p.client?.name ?? "Jugador", count: counts.get(p.clientId)! }));
    out.set(r.id, { amount, debtors });
  }
  return out;
}

/** Turnos de un día con su estado de pago derivado (por defecto sólo los CONFIRMADOS). */
export async function listDay(
  actor: SessionUser,
  date: string,
  opts: { withInactive?: boolean } = {},
) {
  assertAuthenticated(actor);
  if (!isValidDateStr(date)) throw validation("Fecha inválida.");
  const rows = await db.booking.findMany({
    where: { date, ...(opts.withInactive ? {} : { status: "CONFIRMADO" }) },
    include: bookingInclude,
    orderBy: [{ startMin: "asc" }],
  });
  const [fees, owed] = await Promise.all([loadFees(rows), loadPlayersOwed(rows)]);
  return rows.map((r) => toView(r, fees, owed));
}

export function toView(
  b: Raw,
  fees: FeeMap = new Map(),
  owed: Map<string, PlayersOwed> = new Map(),
) {
  const monthly = b.series?.billing === "MENSUAL" && b.type === "CLASE_GRUPAL";
  const period = monthOf(b.date);
  const monthlyPrice = b.series ? priceForMonth(b.series.priceChanges, period) : 0;
  const monthFees = monthly ? (fees.get(feeKey(b.series!.id, period)) ?? []) : [];
  const participants = b.participants.map((p) => {
    const paid = monthly
      ? sumActive(monthFees.filter((f) => f.clientId === p.clientId))
      : sumActive(p.payments);
    return {
      id: p.id,
      clientId: p.clientId,
      name: p.client.name,
      phone: p.client.phone,
      paid,
      due: monthly
        ? studentFeeForMonth(
            b.series!.priceChanges,
            b.series!.studentPlans.filter((x) => x.clientId === p.clientId),
            period,
          )
        : b.price,
    };
  });
  const due = monthly ? participants.reduce((a, p) => a + p.due, 0) : dueOf(b);
  const paid = monthly ? participants.reduce((a, p) => a + p.paid, 0) : paidOf(b);
  const payments = monthly
    ? monthFees
        .filter((f) => b.participants.some((p) => p.clientId === f.clientId))
        .map((f) => ({ ...f, participantName: f.clientName }))
    : [
        ...b.payments.map((p) => ({ ...p, participantName: null as string | null })),
        ...b.participants.flatMap((pt) =>
          pt.payments.map((p) => ({ ...p, participantName: pt.client.name as string | null })),
        ),
      ].sort((a, c) => a.paidAt.getTime() - c.paidAt.getTime());
  return {
    id: b.id,
    courtId: b.courtId,
    courtName: b.court.name,
    date: b.date,
    startMin: b.startMin,
    endMin: b.endMin,
    type: b.type,
    status: b.status,
    price: b.price,
    due,
    paid,
    paymentStatus: paymentStatus(due, paid),
    /** Medios con los que se pagó (pagos vigentes), para la etiqueta EF / MP de la grilla. */
    paidMethods: [...new Set(payments.filter((p) => !p.voided).map((p) => p.method))],
    capacity: b.capacity,
    participantCount: b.participants.length,
    notes: b.notes,
    label: b.label,
    players: b.players,
    result: b.result,
    /** Torneo por equipos: el equipo local (el capitán es el cliente del bloque). */
    teamName: b.team?.name ?? null,
    /** Liga: el otro equipo del partido y su capitán (los dos capitanes son los clientes del turno). */
    awayTeamName: b.awayTeam?.name ?? null,
    awayCaptainName: b.awayTeam?.captain.name ?? null,
    /** Liga por equipos: se juega toda en el club (sin localía ni club rival). */
    tournamentLiga: b.tournament?.liga ?? false,
    cancelReason: b.cancelReason,
    clientId: b.clientId,
    clientName: b.client?.name ?? null,
    clientPhone: b.client?.phone ?? null,
    coachId: b.coachId,
    coachName: b.coach?.name ?? null,
    seriesId: b.seriesId,
    groupId: b.series?.groupId ?? null,
    groupName: b.series?.group?.name ?? null,
    billing: (b.series?.billing ?? "POR_CLASE") as "POR_CLASE" | "MENSUAL",
    monthlyPrice: b.series?.billing === "MENSUAL" ? monthlyPrice : null,
    period,
    tournamentId: b.tournamentId,
    tournamentName: b.tournament?.name ?? null,
    tournamentColor: b.tournament?.color ?? null,
    /** MENSUAL | INTERPARQUE | EQUIPOS en partidos cargados desde la grilla (null en el resto). */
    tournamentFormat: b.tournament?.format ?? null,
    /** Torneo Master (formato MENSUAL con otros precios): se rotula «Torneo Master». */
    tournamentMaster: b.tournament?.master ?? false,
    /** Torneo mensual con jugadores en el partido: lo que deben de su inscripción (null si no aplica). */
    playersOwed: owed.get(b.id)?.amount ?? null,
    /** Quiénes deben la inscripción y cuántas cada uno (vacío si están al día o no aplica). */
    playersOwing: owed.get(b.id)?.debtors ?? [],
    // Pagos del turno + de sus alumnos (o cuotas del mes), para listar y anular.
    payments: payments.map((p) => ({
      id: p.id,
      amount: p.amount,
      method: p.method,
      voided: p.voided,
      paidAt: p.paidAt.toISOString(),
      notes: p.notes,
      participantName: p.participantName,
    })),
    participants,
  };
}

async function getRaw(tx: DbLike | Tx, id: string) {
  const b = await tx.booking.findUnique({ where: { id }, include: bookingInclude });
  if (!b) throw notFound("El turno");
  return b;
}

export type BookingView = ReturnType<typeof toView>;

export async function getBooking(actor: SessionUser, id: string): Promise<BookingView> {
  assertAuthenticated(actor);
  const raw = await getRaw(db, id);
  return toView(raw, await loadFees([raw]), await loadPlayersOwed([raw]));
}

/** Texto de un bloque en la grilla: clases = profesor (+ alumno); torneos = torneo · categoría · jugadores. */
export function blockLabel(b: {
  type: string;
  label?: string | null;
  players?: string | null;
  client?: { name: string } | null;
  coach?: { name: string } | null;
  tournament?: { name: string } | null;
}): string {
  if (b.tournament) return [b.tournament.name, b.label, b.players].filter(Boolean).join(" · ");
  if (b.type.startsWith("CLASE_"))
    return [b.coach?.name, b.client?.name].filter(Boolean).join(" · ") || b.type;
  return b.client?.name ?? b.coach?.name ?? b.type;
}

export interface RangeItem {
  id: string;
  courtId: string;
  date: string;
  startMin: number;
  endMin: number;
  type: string;
  label: string;
  tournamentColor: string | null;
  tournamentFormat: string | null;
  tournamentMaster: boolean;
}

/** Turnos CONFIRMADOS de un rango de fechas, en formato liviano (vista semanal). */
export async function listRange(
  actor: SessionUser,
  from: string,
  to: string,
): Promise<RangeItem[]> {
  assertAuthenticated(actor);
  if (!isValidDateStr(from) || !isValidDateStr(to) || to < from)
    throw validation("Rango de fechas inválido.");
  await extendHorizon({ upTo: to });
  const rows = await db.booking.findMany({
    where: { date: { gte: from, lte: to }, status: "CONFIRMADO" },
    include: { client: true, coach: true, tournament: true },
    orderBy: [{ date: "asc" }, { startMin: "asc" }],
  });
  return rows.map((b) => ({
    id: b.id,
    courtId: b.courtId,
    date: b.date,
    startMin: b.startMin,
    endMin: b.endMin,
    type: b.type,
    label: blockLabel(b),
    tournamentColor: b.tournament?.color ?? null,
    tournamentFormat: b.tournament?.format ?? null,
    tournamentMaster: b.tournament?.master ?? false,
  }));
}
