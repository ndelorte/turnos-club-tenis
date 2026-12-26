import {
  datesInRange,
  weekdayOf,
  isValidDateStr,
  clubDateOf,
  clubRange,
  minToHHmm,
  WEEKDAY_NAMES,
} from "@/domain/time";
import { hoursForDate } from "@/domain/schedule";
import {
  BOOKING_TYPE_LABELS,
  EXPENSE_CATEGORY_LABELS,
  type BookingType,
  type ExpenseCategory,
} from "@/domain/types";
import { toCsv } from "@/lib/csv";
import { db } from "./db";
import { assertAdmin, type SessionUser } from "./auth";
import { validation } from "./errors";
import { extendHorizon } from "./recurring";
import { getOpeningHours } from "./settings";

const MAX_DAYS = 400;

function checkRange(from: string, to: string) {
  if (!isValidDateStr(from) || !isValidDateStr(to)) throw validation("Fechas inválidas.");
  if (to < from) throw validation("La fecha final no puede ser anterior a la inicial.");
  if (datesInRange(from, to).length > MAX_DAYS)
    throw validation("El rango es demasiado largo (máximo 400 días).");
}

export interface OccupancyRow {
  key: string;
  label: string;
  occupiedBlocks: number;
  availableBlocks: number;
  /** 0–100, un decimal */
  pct: number;
}

export interface OccupancyReport {
  from: string;
  to: string;
  /** Bloques de 30' */
  occupiedBlocks: number;
  availableBlocks: number;
  pct: number;
  byCourt: OccupancyRow[];
  byHour: OccupancyRow[];
  byType: (OccupancyRow & { type: string })[];
  byWeekday: OccupancyRow[];
}

const pctOf = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

/**
 * Ocupación: bloques de 30' ocupados (turnos CONFIRMADO de cualquier tipo, incluidos bloqueos de
 * torneo) sobre bloques disponibles (canchas activas × horario de cada día; días cerrados no cuentan).
 */
export async function occupancyReport(
  actor: SessionUser,
  range: { from: string; to: string },
): Promise<OccupancyReport> {
  assertAdmin(actor);
  checkRange(range.from, range.to);
  await extendHorizon({ upTo: range.to });
  const [hours, courts, bookings] = await Promise.all([
    getOpeningHours(),
    db.court.findMany({ orderBy: { number: "asc" } }),
    db.booking.findMany({
      where: {
        date: { gte: range.from, lte: range.to },
        status: "CONFIRMADO",
        type: { not: "ANULADA" }, // la cancha fuera de servicio no es ocupación
      },
      select: { courtId: true, date: true, startMin: true, endMin: true, type: true },
    }),
  ]);
  const used = new Set(bookings.map((b) => b.courtId));
  const cs = courts.filter((c) => c.active || used.has(c.id));
  const dates = datesInRange(range.from, range.to);

  const courtAvail = new Map<string, number>();
  const hourAvail = new Map<number, number>();
  const wdAvail = new Map<number, number>();
  let available = 0;
  for (const date of dates) {
    const h = hoursForDate(hours, date);
    if (!h || h.closed) continue;
    const wd = weekdayOf(date);
    // Una cancha hoy inactiva que tuvo turnos en el rango también suma disponibilidad: si no, el
    // % de ocupación podría superar el 100 %.
    for (const c of cs) {
      for (let m = h.openMin; m < h.closeMin; m += 30) {
        available++;
        courtAvail.set(c.id, (courtAvail.get(c.id) ?? 0) + 1);
        hourAvail.set(Math.floor(m / 60), (hourAvail.get(Math.floor(m / 60)) ?? 0) + 1);
        wdAvail.set(wd, (wdAvail.get(wd) ?? 0) + 1);
      }
    }
  }
  const courtOcc = new Map<string, number>();
  const hourOcc = new Map<number, number>();
  const wdOcc = new Map<number, number>();
  const typeOcc = new Map<string, number>();
  let occupied = 0;
  for (const b of bookings) {
    const wd = weekdayOf(b.date);
    for (let m = b.startMin; m < b.endMin; m += 30) {
      occupied++;
      courtOcc.set(b.courtId, (courtOcc.get(b.courtId) ?? 0) + 1);
      hourOcc.set(Math.floor(m / 60), (hourOcc.get(Math.floor(m / 60)) ?? 0) + 1);
      wdOcc.set(wd, (wdOcc.get(wd) ?? 0) + 1);
      typeOcc.set(b.type, (typeOcc.get(b.type) ?? 0) + 1);
    }
  }
  const row = (key: string, label: string, occ: number, av: number): OccupancyRow => ({
    key,
    label,
    occupiedBlocks: occ,
    availableBlocks: av,
    pct: pctOf(occ, av),
  });
  const hourKeys = [...new Set([...hourAvail.keys(), ...hourOcc.keys()])].sort((a, b) => a - b);
  return {
    from: range.from,
    to: range.to,
    occupiedBlocks: occupied,
    availableBlocks: available,
    pct: pctOf(occupied, available),
    byCourt: cs.map((c) => row(c.id, c.name, courtOcc.get(c.id) ?? 0, courtAvail.get(c.id) ?? 0)),
    byHour: hourKeys.map((h) =>
      row(
        String(h),
        `${minToHHmm(h * 60)}–${minToHHmm(h * 60 + 60)}`,
        hourOcc.get(h) ?? 0,
        hourAvail.get(h) ?? 0,
      ),
    ),
    // Por tipo: el denominador es el total disponible (cuánto de la capacidad consume cada tipo)
    byType: [...typeOcc.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([t, occ]) => ({
        ...row(t, BOOKING_TYPE_LABELS[t as BookingType] ?? t, occ, available),
        type: t,
      })),
    byWeekday: [1, 2, 3, 4, 5, 6, 0].map((wd) =>
      row(String(wd), WEEKDAY_NAMES[wd], wdOcc.get(wd) ?? 0, wdAvail.get(wd) ?? 0),
    ),
  };
}

export interface RevenueRow {
  period: string; // YYYY-MM-DD o YYYY-MM
  courts: number;
  buffet: number;
  /** Ingresos (canchas + buffet). */
  total: number;
  /** Gastos del período (no anulados). */
  expenses: number;
  /** Resultado = ingresos − gastos. */
  net: number;
}

export interface ExpenseCategoryRow {
  category: string;
  label: string;
  amount: number;
}

export interface RevenueReport {
  from: string;
  to: string;
  groupBy: "day" | "month";
  rows: RevenueRow[];
  courts: number;
  buffet: number;
  total: number;
  expenses: number;
  net: number;
  /** Gastos del período por categoría (mayor a menor). */
  expensesByCategory: ExpenseCategoryRow[];
}

/**
 * Recaudación y gastos por día o mes (fecha local del club). Excluye pagos, ventas y gastos anulados.
 * Resultado = ingresos − gastos (la caja del día muestra ambos sin restar).
 */
export async function revenueReport(
  actor: SessionUser,
  range: { from: string; to: string; groupBy?: "day" | "month" },
): Promise<RevenueReport> {
  assertAdmin(actor);
  checkRange(range.from, range.to);
  const groupBy = range.groupBy === "month" ? "month" : "day";
  const { from, to } = clubRange(range.from, range.to);
  const [payments, sales, expenseRows] = await Promise.all([
    db.payment.findMany({
      where: { voided: false, paidAt: { gte: from, lt: to } },
      select: { amount: true, paidAt: true },
    }),
    db.buffetSale.findMany({
      // Buffet por fecha de COBRO: lo «a cuenta» sin cobrar no es recaudación.
      where: { voided: false, paid: true, paidAt: { gte: from, lt: to } },
      select: { total: true, paidAt: true },
    }),
    db.expense.findMany({
      where: { voided: false, date: { gte: range.from, lte: range.to } },
      select: { amount: true, date: true, category: true },
    }),
  ]);
  const map = new Map<string, RevenueRow>();
  const getByDate = (d: string) => {
    const key = groupBy === "month" ? d.slice(0, 7) : d;
    let r = map.get(key);
    if (!r)
      map.set(key, (r = { period: key, courts: 0, buffet: 0, total: 0, expenses: 0, net: 0 }));
    return r;
  };
  const get = (instant: Date) => getByDate(clubDateOf(instant));
  for (const p of payments) {
    const r = get(p.paidAt);
    r.courts += p.amount;
    r.total += p.amount;
  }
  for (const s of sales) {
    const r = get(s.paidAt!);
    r.buffet += s.total;
    r.total += s.total;
  }
  const byCategory = new Map<string, number>();
  for (const e of expenseRows) {
    getByDate(e.date).expenses += e.amount;
    byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + e.amount);
  }
  const rows = [...map.values()].sort((a, b) => (a.period < b.period ? -1 : 1));
  for (const r of rows) r.net = r.total - r.expenses;
  return {
    from: range.from,
    to: range.to,
    groupBy,
    rows,
    courts: rows.reduce((a, r) => a + r.courts, 0),
    buffet: rows.reduce((a, r) => a + r.buffet, 0),
    total: rows.reduce((a, r) => a + r.total, 0),
    expenses: rows.reduce((a, r) => a + r.expenses, 0),
    net: rows.reduce((a, r) => a + r.net, 0),
    expensesByCategory: [...byCategory.entries()]
      .map(([category, amount]) => ({
        category,
        label: EXPENSE_CATEGORY_LABELS[category as ExpenseCategory] ?? category,
        amount,
      }))
      .sort((a, b) => b.amount - a.amount),
  };
}

export function occupancyCsv(r: OccupancyReport): string {
  const section = (title: string, rows: OccupancyRow[]) => [
    [title],
    ["Detalle", "Bloques ocupados (30 min)", "Bloques disponibles (30 min)", "Ocupación %"],
    ...rows.map((x) => [x.label, x.occupiedBlocks, x.availableBlocks, x.pct]),
    [],
  ];
  return toCsv([
    ["Reporte de ocupación", r.from, r.to],
    ["Total", r.occupiedBlocks, r.availableBlocks, r.pct],
    [],
    ...section("Por cancha", r.byCourt),
    ...section("Por franja horaria", r.byHour),
    ...section("Por tipo de turno", r.byType),
    ...section("Por día de la semana", r.byWeekday),
  ]);
}

export function revenueCsv(r: RevenueReport): string {
  return toCsv([
    ["Reporte de recaudación", r.from, r.to, r.groupBy === "month" ? "por mes" : "por día"],
    ["Período", "Canchas", "Buffet", "Ingresos", "Gastos", "Resultado"],
    ...r.rows.map((x) => [x.period, x.courts, x.buffet, x.total, x.expenses, x.net]),
    ["TOTAL", r.courts, r.buffet, r.total, r.expenses, r.net],
    [],
    ["Gastos por categoría", "Monto"],
    ...r.expensesByCategory.map((c) => [c.label, c.amount]),
  ]);
}
