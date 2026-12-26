import { z } from "zod";
import { PAYMENT_METHODS, bookingTypeLabel, type PaymentMethod } from "@/domain/types";
import {
  clubDateOf,
  clubRange,
  datesInRange,
  diffDays,
  formatDayMonth,
  isValidDateStr,
} from "@/domain/time";
import { db, writeTx } from "./db";
import { audit } from "./audit";
import { assertAdmin, type SessionUser } from "./auth";
import { validation } from "./errors";
import { parseInput } from "./validate";
import { listExpenses, type ExpenseRow } from "./expenses";

export type ByMethod = Record<string, number>;

export interface Movement {
  kind: "CANCHAS" | "BUFFET";
  id: string;
  at: string;
  amount: number;
  method: string;
  voided: boolean;
  concept: string;
  userName: string;
}

export interface CashSummary {
  from: string;
  to: string;
  total: number;
  courts: { total: number; byMethod: ByMethod };
  buffet: { total: number; byMethod: ByMethod };
  byMethod: ByMethod;
  movements: Movement[];
  voidedCount: number;
  /** Gastos del período: se muestran aparte, NO se restan de las entradas (la resta está en Reportes). */
  expenses: { total: number; byMethod: ByMethod; items: ExpenseRow[] };
}

const add = (m: ByMethod, k: string, v: number) => {
  m[k] = (m[k] ?? 0) + v;
};

/**
 * Caja (ADMIN): total = pagos de canchas/clases/torneos + ventas de buffet COBRADAS y NO anuladas (por fecha y
 * medio de cobro) dentro del
 * rango [from, to] (días del club, inclusive). Las anuladas se listan pero no suman.
 */
export async function getCashSummary(
  actor: SessionUser,
  range: { from: string; to: string },
): Promise<CashSummary> {
  assertAdmin(actor);
  if (!isValidDateStr(range.from) || !isValidDateStr(range.to))
    throw validation("Fechas inválidas.");
  if (range.to < range.from) throw validation("La fecha final no puede ser anterior a la inicial.");
  const { from, to } = clubRange(range.from, range.to);

  const [payments, sales, expenseItems] = await Promise.all([
    db.payment.findMany({
      where: { paidAt: { gte: from, lt: to } },
      include: {
        createdBy: true,
        booking: { include: { client: true, coach: true } },
        participant: { include: { client: true, booking: true } },
        tournamentEntry: { include: { tournament: true } },
        client: true,
        series: { include: { coach: true } },
      },
      orderBy: { paidAt: "desc" },
    }),
    // Buffet por fecha y medio de COBRO (paidAt/paidMethod): lo «a cuenta» sin cobrar no es caja.
    db.buffetSale.findMany({
      where: { paid: true, paidAt: { gte: from, lt: to } },
      include: { createdBy: true, client: true },
      orderBy: { paidAt: "desc" },
    }),
    listExpenses(actor, range),
  ]);
  const expenses = { total: 0, byMethod: {} as ByMethod, items: expenseItems };
  for (const e of expenseItems) {
    if (e.voided) continue;
    expenses.total += e.amount;
    add(expenses.byMethod, e.method, e.amount);
  }

  const courts = { total: 0, byMethod: {} as ByMethod };
  const buffet = { total: 0, byMethod: {} as ByMethod };
  const byMethod: ByMethod = {};
  const movements: Movement[] = [];
  let voidedCount = 0;

  for (const p of payments) {
    const concept = p.booking
      ? [bookingTypeLabel(p.booking.type), formatDayMonth(p.booking.date), p.booking.client?.name]
          .filter(Boolean)
          .join(" · ")
      : p.participant
        ? `Clase grupal · ${formatDayMonth(p.participant.booking.date)} · ${p.participant.client.name}`
        : p.seriesId
          ? `Entrenamiento ${p.period} · ${p.client?.name ?? "alumno"}${p.series?.coach ? ` (${p.series.coach.name})` : ""}`
          : p.tournamentEntry
            ? `Inscripción ${p.tournamentEntry.tournament.name} · ${p.tournamentEntry.name}`
            : "Pago";
    movements.push({
      kind: "CANCHAS",
      id: p.id,
      at: p.paidAt.toISOString(),
      amount: p.amount,
      method: p.method,
      voided: p.voided,
      concept,
      userName: p.createdBy.name,
    });
    if (p.voided) {
      voidedCount++;
      continue;
    }
    courts.total += p.amount;
    add(courts.byMethod, p.method, p.amount);
    add(byMethod, p.method, p.amount);
  }
  for (const s of sales) {
    const method = s.paidMethod ?? s.method ?? "";
    movements.push({
      kind: "BUFFET",
      id: s.id,
      at: (s.paidAt ?? s.createdAt).toISOString(),
      amount: s.total,
      method,
      voided: s.voided,
      concept: `${s.quantity} × ${s.item}${s.client ? ` · a cuenta de ${s.client.name}` : ""}`,
      userName: s.createdBy.name,
    });
    if (s.voided) {
      voidedCount++;
      continue;
    }
    buffet.total += s.total;
    add(buffet.byMethod, method, s.total);
    add(byMethod, method, s.total);
  }
  movements.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return {
    from: range.from,
    to: range.to,
    total: courts.total + buffet.total,
    courts,
    buffet,
    byMethod,
    movements,
    voidedCount,
    expenses,
  };
}

// ---------------------------------------------------------------------------------------------
// Caja general: por día, lo automático (pagos + buffet cobrados) y, si el admin lo cargó, lo real.
// ---------------------------------------------------------------------------------------------

const MAX_GENERAL_DAYS = 400;

type PerMethod = Record<PaymentMethod, number>;
type RealPerMethod = Record<PaymentMethod, number | null>;

export interface GeneralDay {
  date: string;
  /** Lo que suma el sistema ese día (pagos + buffet cobrados, sin anulados). */
  auto: PerMethod;
  /** Lo que el admin contó de verdad; null = no se corrigió ese medio. */
  real: RealPerMethod;
  /** Lo que vale para la caja general: lo real si se cargó, si no lo automático. */
  effective: PerMethod;
  autoTotal: number;
  effectiveTotal: number;
  /** real − automático, sólo en los medios corregidos (faltante < 0, sobrante > 0). */
  difference: number;
  notes: string | null;
  updatedBy: string | null;
}

export interface GeneralCash {
  from: string;
  to: string;
  days: GeneralDay[];
  autoTotal: number;
  effectiveTotal: number;
  effective: PerMethod;
  difference: number;
}

const zeroPer = (): PerMethod => ({ EFECTIVO: 0, TRANSFERENCIA: 0, MERCADOPAGO: 0 });

/**
 * Caja general (ADMIN): un renglón por día del rango con el automático y el cierre real (si existe).
 * El automático es exactamente el de `getCashSummary`, así que ambas pantallas siempre coinciden.
 */
export async function getGeneralCash(
  actor: SessionUser,
  range: { from: string; to: string },
): Promise<GeneralCash> {
  assertAdmin(actor);
  if (!isValidDateStr(range.from) || !isValidDateStr(range.to))
    throw validation("Fechas inválidas.");
  if (range.to < range.from) throw validation("La fecha final no puede ser anterior a la inicial.");
  if (diffDays(range.from, range.to) >= MAX_GENERAL_DAYS)
    throw validation("El rango no puede superar los 400 días.");

  const [summary, closes] = await Promise.all([
    getCashSummary(actor, range),
    db.cashClose.findMany({
      where: { date: { gte: range.from, lte: range.to } },
      include: { updatedBy: true },
    }),
  ]);
  const autoByDay = new Map<string, PerMethod>();
  for (const m of summary.movements) {
    if (m.voided || !(PAYMENT_METHODS as readonly string[]).includes(m.method)) continue;
    const day = clubDateOf(new Date(m.at));
    const a = autoByDay.get(day) ?? zeroPer();
    a[m.method as PaymentMethod] += m.amount;
    autoByDay.set(day, a);
  }
  const closeByDay = new Map(closes.map((c) => [c.date, c]));

  const total = zeroPer();
  let autoTotal = 0;
  let difference = 0;
  const days = datesInRange(range.from, range.to).map((date): GeneralDay => {
    const auto = autoByDay.get(date) ?? zeroPer();
    const c = closeByDay.get(date);
    const real: RealPerMethod = {
      EFECTIVO: c?.realEfectivo ?? null,
      TRANSFERENCIA: c?.realTransferencia ?? null,
      MERCADOPAGO: c?.realMercadoPago ?? null,
    };
    const effective = zeroPer();
    let diff = 0;
    for (const m of PAYMENT_METHODS) {
      effective[m] = real[m] ?? auto[m];
      if (real[m] !== null) diff += real[m] - auto[m];
      total[m] += effective[m];
    }
    const dayAuto = PAYMENT_METHODS.reduce((n, m) => n + auto[m], 0);
    autoTotal += dayAuto;
    difference += diff;
    return {
      date,
      auto,
      real,
      effective,
      autoTotal: dayAuto,
      effectiveTotal: PAYMENT_METHODS.reduce((n, m) => n + effective[m], 0),
      difference: diff,
      notes: c?.notes ?? null,
      updatedBy: c?.updatedBy.name ?? null,
    };
  });
  return {
    from: range.from,
    to: range.to,
    days,
    autoTotal,
    effectiveTotal: PAYMENT_METHODS.reduce((n, m) => n + total[m], 0),
    effective: total,
    difference,
  };
}

const realAmount = z
  .number()
  .int("Ingresá un monto sin centavos.")
  .min(0, "El monto no puede ser negativo.")
  .max(1_000_000_000)
  .nullable();

const cashCloseSchema = z.object({
  date: z.string().refine(isValidDateStr, "Fecha inválida."),
  realEfectivo: realAmount,
  realTransferencia: realAmount,
  realMercadoPago: realAmount,
  notes: z
    .string()
    .trim()
    .max(300, "La nota admite hasta 300 caracteres.")
    .nullish()
    .transform((v) => v || null),
});

/**
 * Carga (ADMIN) lo que de verdad había/entró un día en cada medio. `null` en un medio = volver al
 * automático. Si no queda nada corregido ni nota, se borra el cierre. Todo cambio queda en AuditLog.
 */
export async function setCashClose(actor: SessionUser, input: unknown) {
  assertAdmin(actor);
  const d = parseInput(cashCloseSchema, input);
  const empty =
    d.realEfectivo === null &&
    d.realTransferencia === null &&
    d.realMercadoPago === null &&
    d.notes === null;
  return writeTx(async (tx) => {
    const before = await tx.cashClose.findUnique({ where: { date: d.date } });
    if (empty) {
      if (before) await tx.cashClose.delete({ where: { date: d.date } });
    } else {
      const data = {
        realEfectivo: d.realEfectivo,
        realTransferencia: d.realTransferencia,
        realMercadoPago: d.realMercadoPago,
        notes: d.notes,
        updatedById: actor.id,
      };
      await tx.cashClose.upsert({
        where: { date: d.date },
        create: { date: d.date, ...data },
        update: data,
      });
    }
    await audit(tx, actor.id, "CASH_CLOSE_SET", "CashClose", d.date, {
      before: before && {
        realEfectivo: before.realEfectivo,
        realTransferencia: before.realTransferencia,
        realMercadoPago: before.realMercadoPago,
        notes: before.notes,
      },
      after: empty ? null : d,
    });
    return { date: d.date, cleared: empty };
  });
}
