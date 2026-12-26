import { z } from "zod";
import { studentFeeForMonth, studentPlanForMonth } from "@/domain/monthly";
import { debt, isWaiver, paymentStatus, sumActive } from "@/domain/payments";
import {
  addDays,
  clubDateOf,
  isValidDateStr,
  isValidMonth,
  monthOf,
  monthsBetween,
  paidOnInstant,
  paymentInstantFor,
  todayInClub,
} from "@/domain/time";
import { PAYMENT_METHODS, PER_PARTICIPANT_TYPES, hasParticipants } from "@/domain/types";
import { db, writeTx, type DbLike, type Tx } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAuthenticated } from "./auth";
import type { ServiceOpts } from "./bookings";
import { notFound, validation } from "./errors";
import { cancelledLocalias, localiaEntries, localiaKey } from "./localia";
import { assertMethodEnabled } from "./settings";
import { parseInput } from "./validate";
import { formatARS } from "@/lib/format";

/** «Fecha de pago» opcional (YYYY-MM-DD): no puede ser futura; un día pasado entra en esa caja. */
export const paidOnSchema = z
  .string()
  .refine(isValidDateStr, "Fecha de pago inválida.")
  .optional()
  .nullable();

/** Instante del cobro con fecha elegida; rechaza fechas futuras. */
export function paidAtFor(paidOn: string, now: Date = new Date()): Date {
  if (paidOn > todayInClub(now)) throw validation("La fecha de pago no puede ser futura.");
  return paidOnInstant(paidOn, now);
}

/** ¿El cobro cae en un día pasado cuya caja ya se cerró? (se avisa: el cierre queda desfasado) */
export async function closedCashOn(tx: DbLike, paidAt: Date, now: Date = new Date()) {
  const day = clubDateOf(paidAt);
  if (day >= todayInClub(now)) return false;
  return !!(await tx.cashClose.findUnique({ where: { date: day } }));
}

const paymentSchema = z
  .object({
    amount: z
      .number()
      .int("El monto debe ser un número entero.")
      .min(1, "El monto debe ser mayor a 0."),
    method: z.enum(PAYMENT_METHODS),
    bookingId: z.string().min(1).optional().nullable(),
    participantId: z.string().min(1).optional().nullable(),
    tournamentEntryId: z.string().min(1).optional().nullable(),
    /** Cuota mensual de entrenamiento: seriesId + clientId (alumno) + period (YYYY-MM). */
    seriesId: z.string().min(1).optional().nullable(),
    clientId: z.string().min(1).optional().nullable(),
    period: z.string().optional().nullable(),
    notes: z.string().trim().max(300).optional().nullable(),
    /** Alquiler que se alargó: cobrar de más sube el precio del turno hasta lo cobrado (sólo turnos). */
    extra: z.boolean().optional(),
    /** Fecha de pago elegida (cobro de deuda desde la ficha o la búsqueda del cliente). */
    paidOn: paidOnSchema,
  })
  .refine(
    (p) =>
      [p.bookingId, p.participantId, p.tournamentEntryId, p.seriesId].filter(Boolean).length === 1,
    "El pago debe asociarse a un turno, un alumno, un inscripto o una cuota mensual.",
  )
  .refine(
    (p) =>
      p.seriesId ? !!p.clientId && !!p.period && isValidMonth(p.period) : !p.period && !p.clientId,
    "La cuota mensual requiere alumno y mes válido (AAAA-MM).",
  );

/**
 * Registra un pago (turno, alumno de clase grupal, inscripción de torneo o cuota mensual de un
 * alumno de entrenamiento).
 * No admite pagar más que el saldo: el control se hace dentro de la transacción (sin dobles
 * cobros) y sólo con medios de pago habilitados.
 */
export async function registerPayment(actor: SessionUser, input: unknown, opts: ServiceOpts = {}) {
  assertAuthenticated(actor);
  const d = parseInput(paymentSchema, input);
  return writeTx((tx) => registerPaymentTx(tx, actor, d, opts));
}

type PaymentInput = z.infer<typeof paymentSchema>;

/**
 * Varios cobros del mismo turno/alumno/inscripción en una sola operación, uno por medio (ej. una parte
 * en efectivo y otra en Mercado Pago). Todo o nada: si la suma supera el saldo, no se registra ninguno.
 * Todos quedan imputados al mismo destino (el titular del alquiler).
 */
export async function registerPayments(actor: SessionUser, input: unknown, opts: ServiceOpts = {}) {
  assertAuthenticated(actor);
  const { parts, ...target } = parseInput(splitSchema, input);
  return writeTx(async (tx) => {
    let last: Awaited<ReturnType<typeof registerPaymentTx>> | undefined;
    let extra = target.extra;
    if (extra && target.bookingId && parts.length > 1) {
      // Tiempo extra con varios montos: la suma es el nuevo total. Sólo se puede repartir si todavía
      // no hay nada pagado (si no, no se sabe a qué renglón descontarle lo ya cobrado).
      const b = await tx.booking.findUnique({
        where: { id: target.bookingId },
        include: { payments: true },
      });
      if (!b) throw notFound("El turno");
      const paid = sumActive(b.payments);
      const total = parts.reduce((a, p) => a + p.amount, 0);
      if (total > debt(b.price, paid)) {
        if (paid > 0)
          throw validation(
            `Ya hay ${formatARS(paid)} pagados: para tiempo extra cargá un solo monto con el nuevo total.`,
          );
        // Si el turno no se puede cobrar, el primer renglón falla y la transacción revierte esto.
        await setExtraPrice(tx, actor, b.id, b.price, total);
      }
      extra = false;
    }
    // Saldo al empezar el cobro: si una parte posterior no entra, el error se informa contra este
    // saldo (la suma supera lo pendiente) y no contra el que dejaron las partes anteriores.
    let initialDebt: number | undefined;
    for (const part of parts) {
      const d = parseInput(paymentSchema, { ...target, ...part, extra });
      last = await registerPaymentTx(tx, actor, d, opts, initialDebt);
      initialDebt ??= parts.length > 1 ? last.due - last.paid + part.amount : undefined;
    }
    return last!;
  });
}

/**
 * Hasta cuántos montos (uno por jugador, p. ej.) se cargan de una vez; el medio puede repetirse.
 * 6 = la localía de un equipo de 6 pagada en partes, una por jugador.
 */
export const MAX_PAYMENT_PARTS = 6;

const splitSchema = z.object({
  parts: z
    .array(
      z.object({
        amount: z.number().int("El monto debe ser un número entero.").min(1),
        method: z.enum(PAYMENT_METHODS),
      }),
    )
    .min(1, "Cargá al menos un monto.")
    .max(MAX_PAYMENT_PARTS, `Hasta ${MAX_PAYMENT_PARTS} montos por cobro.`),
  bookingId: z.string().min(1).optional().nullable(),
  participantId: z.string().min(1).optional().nullable(),
  tournamentEntryId: z.string().min(1).optional().nullable(),
  seriesId: z.string().min(1).optional().nullable(),
  clientId: z.string().min(1).optional().nullable(),
  period: z.string().optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
  extra: z.boolean().optional(),
  paidOn: paidOnSchema,
});

/** Tiempo extra: el precio del turno pasa a `to` (queda auditado como COBRO_EXTRA). */
async function setExtraPrice(
  tx: Tx,
  actor: SessionUser,
  bookingId: string,
  from: number,
  to: number,
) {
  await tx.booking.update({ where: { id: bookingId }, data: { price: to } });
  await audit(tx, actor.id, "BOOKING_UPDATE", "Booking", bookingId, {
    price: { from, to },
    reason: "COBRO_EXTRA",
  });
}

async function registerPaymentTx(
  tx: Tx,
  actor: SessionUser,
  d: PaymentInput,
  opts: ServiceOpts,
  /** Saldo que había al empezar un cobro en partes (sólo en las partes posteriores a la primera). */
  initialDebt?: number,
) {
  {
    await assertMethodEnabled(d.method, tx);
    let due: number;
    let paid: number;
    let bookingPrice: number | null = null;
    // Cobro de un turno de un día pasado: entra en la caja de ese día, no en la de hoy.
    let paidAt: Date | undefined;
    if (d.bookingId) {
      const b = await tx.booking.findUnique({
        where: { id: d.bookingId },
        include: { payments: true, series: true },
      });
      if (!b) throw notFound("El turno");
      if (b.status !== "CONFIRMADO")
        throw validation("Sólo se pueden registrar pagos en turnos confirmados.");
      if (b.type === "ANULADA") throw validation("Una cancha anulada no se cobra.");
      if (hasParticipants(b.type))
        throw validation("En clases grupales e Interparque el pago se registra por jugador.");
      if (b.tournamentId)
        throw validation("Los bloqueos de torneo no se cobran: usá la inscripción.");
      due = b.price;
      bookingPrice = b.price;
      paid = sumActive(b.payments);
      paidAt = paymentInstantFor(b.date, b.endMin, opts.now);
    } else if (d.participantId) {
      const p = await tx.bookingParticipant.findUnique({
        where: { id: d.participantId },
        include: { payments: true, booking: true },
      });
      if (!p) throw notFound("El alumno");
      if (p.booking.status !== "CONFIRMADO")
        throw validation("Sólo se pueden registrar pagos en clases confirmadas.");
      if (p.booking.seriesId) {
        const s = await tx.recurringSeries.findUnique({ where: { id: p.booking.seriesId } });
        if (s?.billing === "MENSUAL")
          throw validation("Esta clase se cobra por mes: usá «Cobrar mes».");
      }
      due = p.booking.price;
      paid = sumActive(p.payments);
      paidAt = paymentInstantFor(p.booking.date, p.booking.endMin, opts.now);
    } else if (d.seriesId) {
      const s = await tx.recurringSeries.findUnique({
        where: { id: d.seriesId },
        include: { priceChanges: true, studentPlans: { where: { clientId: d.clientId! } } },
      });
      if (!s) throw notFound("La serie");
      if (s.type !== "CLASE_GRUPAL" || s.billing !== "MENSUAL")
        throw validation("Esta serie no se cobra por mes.");
      if (d.period! < monthOf(s.validFrom) || (s.validUntil && d.period! > monthOf(s.validUntil)))
        throw validation("El mes elegido no corresponde a la vigencia de la serie.");
      if (!(await monthlyFeeEligibility(tx, s.id, d.clientId!, d.period!, todayInClub(opts.now))))
        throw validation("El alumno no participó de la serie en ese mes ni está inscripto.");
      // La cuota de ese mes (historial, con la frecuencia del alumno): cambiarla después no altera
      // meses anteriores.
      due = studentFeeForMonth(s.priceChanges, s.studentPlans, d.period!);
      paid = sumActive(
        await tx.payment.findMany({
          where: { seriesId: s.id, clientId: d.clientId!, period: d.period! },
        }),
      );
    } else {
      const e = await tx.tournamentEntry.findUnique({
        where: { id: d.tournamentEntryId! },
        include: { payments: true, tournament: true },
      });
      if (!e) throw notFound("El inscripto");
      if (e.tournament.status === "CANCELADO")
        throw validation("El torneo está cancelado: no se pueden registrar pagos.");
      if ((await cancelledLocalias(tx, [e])).has(e.id))
        throw validation("El partido está cancelado: la localía ya no se debe.");
      due = e.fee ?? e.tournament.entryFee;
      paid = sumActive(e.payments);
      // Localía: una por equipo y fecha; lo cobrado en otra inscripción de ese día también cuenta.
      const match =
        e.teamId && e.bookingId
          ? await tx.booking.findUnique({ where: { id: e.bookingId }, select: { date: true } })
          : null;
      if (match) {
        const group = await localiaEntries(tx, e.teamId!, match.date);
        if (group.length) {
          due = group[0].fee ?? e.tournament.entryFee;
          paid = sumActive(group.flatMap((x) => x.payments));
        }
      }
    }
    let amount = d.amount;
    if (amount > debt(due, paid) && d.extra && d.bookingId && bookingPrice !== null) {
      // Tiempo extra: lo cargado es el NUEVO TOTAL del turno; se cobra la diferencia con lo ya pagado.
      const newPrice = amount;
      if (newPrice <= paid)
        throw validation(
          `El nuevo total (${formatARS(newPrice)}) tiene que ser mayor a lo ya pagado (${formatARS(paid)}).`,
        );
      await setExtraPrice(tx, actor, d.bookingId, bookingPrice, newPrice);
      due = newPrice;
      amount = newPrice - paid;
    }
    if (amount > debt(due, paid)) {
      const left = initialDebt ?? due - paid;
      throw validation(
        left <= 0
          ? "Ya está todo pago."
          : `${initialDebt === undefined ? "El monto" : "La suma"} supera el saldo pendiente ($ ${left.toLocaleString("es-AR")}).`,
      );
    }
    // Fecha de pago elegida a mano: manda sobre la regla del turno pasado.
    if (d.paidOn) paidAt = paidAtFor(d.paidOn, opts.now);
    const pay = await tx.payment.create({
      data: {
        amount,
        method: d.method,
        bookingId: d.bookingId ?? null,
        participantId: d.participantId ?? null,
        tournamentEntryId: d.tournamentEntryId ?? null,
        seriesId: d.seriesId ?? null,
        clientId: d.seriesId ? d.clientId! : null,
        period: d.seriesId ? d.period! : null,
        notes: d.notes || null,
        createdById: actor.id,
        ...(paidAt ? { paidAt } : {}),
      },
    });
    await audit(tx, actor.id, "PAYMENT_CREATE", "Payment", pay.id, {
      amount: pay.amount,
      method: pay.method,
      bookingId: pay.bookingId,
      participantId: pay.participantId,
      tournamentEntryId: pay.tournamentEntryId,
      seriesId: pay.seriesId,
      clientId: pay.clientId,
      period: pay.period,
      paidAt: pay.paidAt.toISOString(),
      ...(d.paidOn ? { paidOn: d.paidOn } : {}),
    });
    return {
      id: pay.id,
      status: paymentStatus(due, paid + amount),
      paid: paid + amount,
      due,
      cashClosed: d.paidOn ? await closedCashOn(tx, pay.paidAt, opts.now) : false,
    };
  }
}

/** Anula un pago (cualquier rol). Nunca se borra: queda `voided` con auditoría. */
export async function voidPayment(actor: SessionUser, paymentId: string, reason?: string) {
  assertAuthenticated(actor);
  return writeTx(async (tx) => {
    const p = await tx.payment.findUnique({ where: { id: paymentId } });
    if (!p) throw notFound("El pago");
    if (p.voided) throw validation("El pago ya está anulado.");
    await tx.payment.update({
      where: { id: p.id },
      data: { voided: true, voidedById: actor.id, voidedAt: new Date() },
    });
    await audit(tx, actor.id, "PAYMENT_VOID", "Payment", p.id, {
      amount: p.amount,
      method: p.method,
      reason: reason ?? null,
    });
    if (p.tournamentEntryId && isWaiver(p))
      await revertWaiver(tx, actor.id, p.id, p.tournamentEntryId);
    return { id: p.id };
  });
}

/** Al anular el pago de $0 de una bonificación, la inscripción vuelve a su precio anterior. */
async function revertWaiver(tx: DbLike, actorId: string, paymentId: string, entryId: string) {
  const logs = await tx.auditLog.findMany({
    where: { action: "ENTRY_WAIVE", entity: "TournamentEntry", entityId: entryId },
    orderBy: { createdAt: "desc" },
  });
  const log = logs.find((l) => l.data?.includes(`"paymentId":"${paymentId}"`));
  if (!log?.data) return;
  const { prevFee } = JSON.parse(log.data) as { prevFee: number | null };
  await tx.tournamentEntry.update({ where: { id: entryId }, data: { fee: prevFee } });
  await audit(tx, actorId, "ENTRY_WAIVE_REVERT", "TournamentEntry", entryId, {
    paymentId,
    fee: prevFee,
  });
}

// ------------------------------------------------- entrenamiento mensual (por alumno)

/**
 * ¿Le corresponde al alumno la cuota de ese mes? Sí si participó de alguna clase confirmada (dictada) de la
 * serie en el mes, o si está en el roster y el mes es el actual o futuro. Lo usan igual el cobro
 * (`registerPayment`) y la deuda (`clientBalance`) para que nunca haya deuda imposible de pagar.
 */
export async function monthlyFeeEligibility(
  tx: DbLike,
  seriesId: string,
  clientId: string,
  period: string,
  today: string,
): Promise<boolean> {
  const participated = await tx.bookingParticipant.count({
    where: {
      clientId,
      booking: {
        seriesId,
        status: "CONFIRMADO",
        date: { gte: `${period}-01`, lte: `${period}-31` },
      },
    },
  });
  if (participated > 0) return true;
  if (period < monthOf(today)) return false;
  return !!(await tx.seriesParticipant.findUnique({
    where: { seriesId_clientId: { seriesId, clientId } },
  }));
}

export interface SeriesMonth {
  period: string;
  due: number;
  paid: number;
  status: ReturnType<typeof paymentStatus>;
}

export interface SeriesStudentMonths {
  clientId: string;
  name: string;
  /** false = ex alumno (ya no está en el roster) con clases o pagos en la ventana. */
  onRoster: boolean;
  /** Veces por semana que viene este mes (null = sin cargar: paga la cuota del grupo). */
  timesPerWeek: number | null;
  months: SeriesMonth[];
}

/** Cuotas por alumno del roster: los últimos 6 meses, el actual y el siguiente (adelantos). */
export async function seriesMonths(
  actor: SessionUser,
  seriesId: string,
  opts: ServiceOpts = {},
): Promise<SeriesStudentMonths[]> {
  assertAuthenticated(actor);
  const s = await db.recurringSeries.findUnique({
    where: { id: seriesId },
    include: {
      payments: true,
      priceChanges: true,
      studentPlans: true,
      roster: { include: { client: true } },
    },
  });
  if (!s) throw notFound("La serie");
  if (s.billing !== "MENSUAL") return [];
  const today = todayInClub(opts.now);
  const next = monthOf(addDays(today, 31));
  const last = s.validUntil && monthOf(s.validUntil) < next ? monthOf(s.validUntil) : next;
  let first = monthOf(addDays(today, -183));
  if (first < monthOf(s.validFrom)) first = monthOf(s.validFrom);
  const periods = first > last ? [] : monthsBetween(first, last);
  // Además del roster, los ex alumnos que participaron o pagaron en la ventana: si no, una deuda
  // de un alumno dado de baja no tendría dónde cobrarse.
  // Participaciones en clases confirmadas de cualquier alumno en la ventana: definen qué meses se deben,
  // con el mismo criterio que el cobro (`monthlyFeeEligibility`) y la deuda (`clientBalance`).
  const parts = periods.length
    ? await db.bookingParticipant.findMany({
        where: {
          booking: {
            seriesId: s.id,
            status: "CONFIRMADO",
            date: { gte: `${periods[0]}-01`, lte: `${periods.at(-1)}-31` },
          },
        },
        include: { booking: { select: { date: true } } },
      })
    : [];
  const participated = new Set(parts.map((p) => `${p.clientId}:${monthOf(p.booking.date)}`));
  const rosterIds = new Set(s.roster.map((r) => r.clientId));
  // Además del roster, los ex alumnos que participaron o pagaron en la ventana: si no, la deuda de
  // un alumno dado de baja no tendría dónde cobrarse.
  const extraIds = [
    ...new Set([
      ...parts.map((p) => p.clientId),
      ...s.payments
        .filter((p) => p.clientId && p.period && periods.includes(p.period))
        .map((p) => p.clientId!),
    ]),
  ].filter((id) => !rosterIds.has(id));
  const extraClients = extraIds.length
    ? await db.client.findMany({ where: { id: { in: extraIds } }, orderBy: { name: "asc" } })
    : [];
  const students = [
    ...s.roster.map((r) => ({ clientId: r.clientId, name: r.client.name, onRoster: true })),
    ...extraClients.map((c) => ({ clientId: c.id, name: c.name, onRoster: false })),
  ];
  const thisMonth = monthOf(today);
  return students.map((r) => {
    const plans = s.studentPlans.filter((p) => p.clientId === r.clientId);
    return {
      clientId: r.clientId,
      name: r.name,
      onRoster: r.onRoster,
      timesPerWeek: studentPlanForMonth(plans, thisMonth)?.timesPerWeek ?? null,
      months: periods.map((period) => {
        const eligible =
          participated.has(`${r.clientId}:${period}`) || (r.onRoster && period >= thisMonth);
        const due = eligible ? studentFeeForMonth(s.priceChanges, plans, period) : 0;
        const paid = sumActive(
          s.payments.filter((p) => p.clientId === r.clientId && p.period === period),
        );
        return { period, due, paid, status: paymentStatus(due, paid) };
      }),
    };
  });
}

// ----------------------------------------------------------------- deuda de cliente

/** Ventana de "próximos turnos sin pagar". */
export const UPCOMING_DAYS = 7;

export type DebtCategory = "TURNOS" | "CLASES" | "TORNEOS" | "BUFFET";

export interface BalanceItem {
  bookingId: string;
  date: string;
  startMin: number;
  endMin: number;
  type: string;
  status: string;
  due: number;
  paid: number;
  category: DebtCategory;
  /** Parte de este ítem que suma a `debt` (0 si es futuro, cancelado o está pago). */
  owed: number;
  /** A qué se imputa un cobro de este ítem (null si no se cobra: historial). */
  pay: PayTarget | null;
}

/** Destino de un cobro de deuda: turno, alumno de clase, cuota mensual, inscripción o venta a cuenta. */
export type PayTarget =
  | { bookingId: string }
  | { participantId: string }
  | { seriesId: string; clientId: string; period: string }
  | { tournamentEntryId: string }
  | { saleId: string };

export interface ClientBalance {
  /** Impago de turnos ya ocurridos o de hoy, meses de fijos iniciados, inscripciones y fiado de buffet. */
  debt: number;
  /** Impago de turnos de los próximos 7 días (informativo; no incluye toda la serie futura). */
  upcoming: number;
  /** Pagos vigentes sobre turnos cancelados/liberados y excedentes: saldo a favor del cliente. */
  credit: number;
  /** `debt` por categoría (la suma da `debt`). */
  breakdown: Record<DebtCategory, number>;
  items: BalanceItem[];
}

/** Ids de cliente guardados en `TournamentEntry.clientIds` (JSON; tolera valores corruptos). */
function entryClientIds(raw: string | null): string[] {
  if (!raw) return [];
  return [...raw.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

const pushTo = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
};

/**
 * Calcula el saldo de varios clientes con un número FIJO de consultas (sin N+1). Es la única
 * implementación de la deuda: `clientBalance` y `debtSummary` pasan por acá, así que nunca difieren.
 * `clientIds` undefined = todos los clientes con movimientos.
 */
async function computeBalances(
  clientIds: string[] | undefined,
  opts: ServiceOpts,
): Promise<Map<string, ClientBalance>> {
  const today = todayInClub(opts.now);
  const soon = addDays(today, UPCOMING_DAYS);
  const thisMonth = monthOf(today);
  const scoped = clientIds !== undefined;
  const ids = scoped ? [...new Set(clientIds)] : [];
  if (scoped && !ids.length) return new Map();
  // Columnas clientId opcionales (Booking/Payment/BuffetSale) vs obligatorias (participantes).
  const optClient = scoped ? { clientId: { in: ids } } : { clientId: { not: null } };
  const reqClient = scoped ? { clientId: { in: ids } } : {};

  const [ownAll, studentAll, feePayments, rosterAll, entries, fiados] = await Promise.all([
    db.booking.findMany({
      where: { ...optClient, type: { notIn: PER_PARTICIPANT_TYPES.slice() }, tournamentId: null },
      include: { payments: true },
    }),
    db.bookingParticipant.findMany({
      // Los jugadores de un partido de torneo no deben nada por el turno: deben su inscripción.
      where: { ...reqClient, booking: { tournamentId: null } },
      include: { payments: true, booking: { include: { series: true } } },
    }),
    db.payment.findMany({
      where: { ...optClient, seriesId: { not: null } },
    }),
    db.seriesParticipant.findMany({
      where: reqClient,
      select: { seriesId: true, clientId: true, series: { select: { billing: true } } },
    }),
    db.tournamentEntry.findMany({
      where: scoped
        ? { OR: ids.map((id) => ({ clientIds: { contains: `"${id}"` } })) }
        : { clientIds: { not: null } },
      include: { payments: true, tournament: true },
    }),
    db.buffetSale.findMany({
      where: { ...optClient, voided: false },
    }),
  ]);

  const own = new Map<string, typeof ownAll>();
  for (const b of ownAll) pushTo(own, b.clientId!, b);
  const student = new Map<string, typeof studentAll>();
  for (const p of studentAll) pushTo(student, p.clientId, p);
  const fees = new Map<string, typeof feePayments>();
  for (const p of feePayments) pushTo(fees, p.clientId!, p);
  const roster = new Map<string, typeof rosterAll>();
  for (const r of rosterAll) pushTo(roster, r.clientId, r);
  // Localía: la fecha del partido (primer bloque reservado) en vez de la del torneo.
  const matchDates = new Map(
    (
      await db.booking.findMany({
        where: { id: { in: entries.map((e) => e.bookingId).filter((x): x is string => !!x) } },
        select: { id: true, date: true },
      })
    ).map((b) => [b.id, b.date]),
  );
  // Localía: una por equipo y fecha. Si quedaron varias inscripciones de ese día, la más antigua
  // representa a la localía y suma los pagos de todas; las demás no se listan aparte.
  const cancelledLocalia = await cancelledLocalias(db, entries);
  const localiaPaid = new Map<string, number>();
  const hidden = new Set<string>();
  {
    const byKey = new Map<string, typeof entries>();
    for (const e of entries) {
      const date = e.teamId && e.bookingId ? matchDates.get(e.bookingId) : undefined;
      if (e.tournament.format === "EQUIPOS" && date) pushTo(byKey, localiaKey(e.teamId!, date), e);
    }
    for (const group of byKey.values()) {
      group.sort((a, b) =>
        a.createdAt.getTime() === b.createdAt.getTime()
          ? a.id.localeCompare(b.id)
          : a.createdAt.getTime() - b.createdAt.getTime(),
      );
      localiaPaid.set(group[0].id, sumActive(group.flatMap((x) => x.payments)));
      for (const x of group.slice(1)) hidden.add(x.id);
    }
  }
  const entryOf = new Map<string, typeof entries>();
  for (const e of entries)
    if (!hidden.has(e.id))
      for (const cid of new Set(entryClientIds(e.clientIds)))
        if (!scoped || ids.includes(cid)) pushTo(entryOf, cid, e);
  const fiadoOf = new Map<string, typeof fiados>();
  const boughtOf = new Map<string, typeof fiados>(); // compras de buffet ya cobradas (historial)
  for (const f of fiados) pushTo(f.paid ? boughtOf : fiadoOf, f.clientId!, f);

  const allIds = scoped
    ? ids
    : [
        ...new Set([
          ...own.keys(),
          ...student.keys(),
          ...fees.keys(),
          ...roster.keys(),
          ...entryOf.keys(),
          ...fiadoOf.keys(),
          ...boughtOf.keys(),
        ]),
      ];

  // Series con cuota mensual que aparecen en alguna ficha: una sola consulta con su historial de precios.
  const seriesIds = new Set<string>();
  for (const p of studentAll)
    if (p.booking.series?.billing === "MENSUAL" && p.booking.status === "CONFIRMADO")
      seriesIds.add(p.booking.series.id);
  for (const p of feePayments) seriesIds.add(p.seriesId!);
  for (const r of rosterAll) if (r.series.billing === "MENSUAL") seriesIds.add(r.seriesId);
  const seriesRows = seriesIds.size
    ? await db.recurringSeries.findMany({
        where: { id: { in: [...seriesIds] } },
        include: { priceChanges: true, studentPlans: { where: { clientId: { in: allIds } } } },
      })
    : [];
  const seriesById = new Map(seriesRows.map((x) => [x.id, x]));

  const out = new Map<string, ClientBalance>();
  for (const clientId of allIds) {
    const items: BalanceItem[] = [];
    const breakdown: Record<DebtCategory, number> = { TURNOS: 0, CLASES: 0, TORNEOS: 0, BUFFET: 0 };
    let debtSum = 0;
    let upcoming = 0;
    let credit = 0;
    const add = (
      b: {
        id: string;
        date: string;
        startMin: number;
        endMin: number;
        type: string;
        status: string;
      },
      due: number,
      paid: number,
      category: DebtCategory,
      pay: PayTarget,
    ) => {
      let owedNow = 0;
      if (b.status === "CONFIRMADO") {
        const owed = debt(due, paid);
        if (b.date <= today) owedNow = owed;
        else if (b.date <= soon) upcoming += owed;
        // pagó de más (p. ej. se bajó el precio después de cobrar): el excedente es saldo a favor
        credit += Math.max(0, paid - due);
      } else {
        credit += paid;
      }
      debtSum += owedNow;
      breakdown[category] += owedNow;
      items.push({
        bookingId: b.id,
        date: b.date,
        startMin: b.startMin,
        endMin: b.endMin,
        type: b.type,
        status: b.status,
        due,
        paid,
        category,
        owed: owedNow,
        pay,
      });
    };
    for (const b of own.get(clientId) ?? [])
      add(b, b.price, sumActive(b.payments), "TURNOS", { bookingId: b.id });
    // Clases de series con cuota mensual: no tienen deuda por clase (se cobra por mes, abajo).
    const studentAllOf = student.get(clientId) ?? [];
    for (const p of studentAllOf.filter((x) => x.booking.series?.billing !== "MENSUAL"))
      add(
        p.booking,
        p.booking.price,
        sumActive(p.payments),
        p.booking.type === "INTERPARQUE" ? "TURNOS" : "CLASES",
        { participantId: p.id },
      );

    // Entrenamiento mensual: una cuota por cada mes iniciado en el que el alumno participa de la serie.
    const monthlyParts = studentAllOf.filter(
      (p) => p.booking.series?.billing === "MENSUAL" && p.booking.status === "CONFIRMADO",
    );
    const myFees = fees.get(clientId) ?? [];
    const myRoster = roster.get(clientId) ?? [];
    const mySeries = new Set([
      ...monthlyParts.map((p) => p.booking.series!.id),
      ...myFees.map((p) => p.seriesId!),
      ...myRoster.filter((r) => r.series.billing === "MENSUAL").map((r) => r.seriesId),
    ]);
    for (const sid of mySeries) {
      const s = seriesById.get(sid);
      if (!s) continue;
      const billed = new Set(
        monthlyParts
          .filter((p) => p.booking.series!.id === s.id && p.booking.date <= `${thisMonth}-31`)
          .map((p) => monthOf(p.booking.date)),
      );
      const mine = myFees.filter((p) => p.seriesId === s.id);
      const onRoster = myRoster.some((r) => r.seriesId === s.id);
      const periods = new Set([...billed, ...mine.map((p) => p.period!)]);
      // Alumno en el roster de una serie vigente: el mes actual también se le cobra.
      const alive = s.active && (!s.validUntil || monthOf(s.validUntil) >= thisMonth);
      if (onRoster && alive && thisMonth >= monthOf(s.validFrom)) periods.add(thisMonth);
      for (const m of [...periods].sort()) {
        const paid = sumActive(mine.filter((p) => p.period === m));
        const future = m > thisMonth;
        // Meses futuros (adelantos): se muestran, pero no generan deuda ni saldo a favor.
        const fee = studentFeeForMonth(
          s.priceChanges,
          s.studentPlans.filter((p) => p.clientId === clientId),
          m,
        );
        const eligible = billed.has(m) || (onRoster && m >= thisMonth);
        const due = eligible ? fee : 0;
        const owed = future ? 0 : debt(due, paid);
        items.push({
          bookingId: `${s.id}:${m}`,
          date: `${m}-01`,
          startMin: 0,
          endMin: 0,
          type: `MENSUAL:${m}`,
          status: "CONFIRMADO",
          due,
          paid,
          category: "CLASES",
          owed,
          pay: { seriesId: s.id, clientId, period: m },
        });
        if (!future) {
          debtSum += owed;
          breakdown.CLASES += owed;
          credit += Math.max(0, paid - due);
        }
      }
    }

    // Inscripciones de torneo donde el cliente figura (clientIds). Un equipo comparte la deuda.
    for (const e of entryOf.get(clientId) ?? []) {
      const paid = localiaPaid.get(e.id) ?? sumActive(e.payments);
      const t = e.tournament;
      // Torneo cancelado, o localía sin ningún bloque confirmado del encuentro (partido cancelado): no se
      // debe, y lo ya cobrado queda como saldo a favor.
      const cancelled = t.status === "CANCELADO" || cancelledLocalia.has(e.id);
      // La localía de un equipo se debe desde el día del partido (como un turno); antes figura como «a
      // cobrar». La inscripción por jugador de un torneo mensual se debe desde que el jugador se anota,
      // igual que la inscripción de un equipo a una liga.
      const fee = e.fee ?? t.entryFee;
      const entryDate = (e.bookingId && matchDates.get(e.bookingId)) || t.startDate;
      const pending = cancelled ? 0 : debt(fee, paid);
      const dueYet = t.format !== "EQUIPOS" || (t.liga && !e.bookingId) || entryDate <= today;
      const owed = dueYet ? pending : 0;
      if (!dueYet && entryDate <= soon) upcoming += pending;
      items.push({
        bookingId: e.id,
        date: entryDate,
        startMin: 0,
        endMin: 0,
        // Inscripciones por categoría y localías de equipo: el detalle dice cuál es (y el descuento).
        // Liga: el partido lo pagan los dos equipos y cada equipo tiene además su inscripción.
        type: `${
          t.format !== "EQUIPOS" || (t.liga && !e.bookingId)
            ? "INSCRIPCION"
            : t.liga
              ? "PARTIDO"
              : "LOCALIA"
        }:${t.name}${
          (e.modality || e.teamId) && e.category ? ` · ${e.category}` : ""
        }${e.discountPct ? ` (${e.discountPct}% off)` : ""}`,
        status: cancelled ? "CANCELADO" : "CONFIRMADO",
        due: fee,
        paid,
        category: "TORNEOS",
        owed,
        pay: { tournamentEntryId: e.id },
      });
      if (cancelled) credit += paid;
      else {
        debtSum += owed;
        breakdown.TORNEOS += owed;
        credit += Math.max(0, paid - fee);
      }
    }

    // Buffet "a cuenta" (fiado) sin cobrar ni anular.
    for (const f of fiadoOf.get(clientId) ?? []) {
      items.push({
        bookingId: f.id,
        date: clubDateOf(f.createdAt),
        startMin: 0,
        endMin: 0,
        type: `BUFFET:${f.item}`,
        status: "CONFIRMADO",
        due: f.total,
        paid: 0,
        category: "BUFFET",
        owed: f.total,
        pay: { saleId: f.id },
      });
      debtSum += f.total;
      breakdown.BUFFET += f.total;
    }
    // Compras de buffet ya cobradas: sólo historial (no generan deuda).
    for (const f of boughtOf.get(clientId) ?? []) {
      items.push({
        bookingId: f.id,
        date: clubDateOf(f.paidAt ?? f.createdAt),
        startMin: 0,
        endMin: 0,
        type: `BUFFET_PAGO:${f.quantity} × ${f.item}`,
        status: "CONFIRMADO",
        due: f.total,
        paid: f.total,
        category: "BUFFET",
        owed: 0,
        pay: null,
      });
    }
    items.sort((a, b) => (a.date === b.date ? b.startMin - a.startMin : a.date < b.date ? 1 : -1));
    out.set(clientId, { debt: debtSum, upcoming, credit, breakdown, items });
  }
  return out;
}

/**
 * Deuda activa del cliente de un turno SIN contar ese mismo turno (aviso al cobrar; no cobra nada).
 * `null` si el turno no tiene cliente.
 */
export async function otherDebtForBooking(
  actor: SessionUser,
  bookingId: string,
  opts: ServiceOpts = {},
): Promise<{ clientName: string; debt: number } | null> {
  assertAuthenticated(actor);
  const b = await db.booking.findUnique({
    where: { id: bookingId },
    select: { clientId: true, client: { select: { name: true } } },
  });
  if (!b?.clientId) return null;
  const bal = await clientBalance(actor, b.clientId, opts);
  const debt = bal.items.filter((i) => i.bookingId !== bookingId).reduce((a, i) => a + i.owed, 0);
  return { clientName: b.client!.name, debt };
}

export async function clientBalance(
  actor: SessionUser,
  clientId: string,
  opts: ServiceOpts = {},
): Promise<ClientBalance> {
  assertAuthenticated(actor);
  return (await computeBalances([clientId], opts)).get(clientId)!;
}

/**
 * Deuda y saldo a favor de muchos clientes de una vez (listado de clientes, deudores). Mismo cálculo
 * que `clientBalance` (comparten `computeBalances`). Sin `clientIds` devuelve todos los clientes que
 * tienen algún movimiento; los ausentes del resultado valen { debt: 0, credit: 0 }.
 */
export async function debtSummary(
  actor: SessionUser,
  clientIds?: string[],
  opts: ServiceOpts = {},
): Promise<Record<string, { debt: number; credit: number }>> {
  assertAuthenticated(actor);
  const all = await computeBalances(clientIds, opts);
  return Object.fromEntries([...all].map(([id, b]) => [id, { debt: b.debt, credit: b.credit }]));
}
