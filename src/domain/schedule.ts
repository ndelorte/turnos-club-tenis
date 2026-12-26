import { DomainError } from "./types";
import { addDays, clubNow, validateSlot, weekdayOf, SLOT_ERROR_MESSAGES } from "./time";

export interface OpeningHoursRow {
  weekday: number; // 0=Domingo … 6=Sábado
  openMin: number;
  closeMin: number;
  closed: boolean;
}

/** Lun–Vie 08:00–23:00, Sáb–Dom 08:00–20:00 */
export const DEFAULT_OPENING_HOURS: OpeningHoursRow[] = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
  weekday,
  openMin: 8 * 60,
  closeMin: weekday === 0 || weekday === 6 ? 20 * 60 : 23 * 60,
  closed: false,
}));

export function hoursForDate(hours: OpeningHoursRow[], date: string): OpeningHoursRow | undefined {
  const wd = weekdayOf(date);
  return hours.find((h) => h.weekday === wd);
}

export type HoursError = "CLOSED_DAY" | "OUTSIDE_HOURS";

export function checkWithinHours(
  hours: OpeningHoursRow[],
  date: string,
  startMin: number,
  endMin: number,
): HoursError | null {
  const row = hoursForDate(hours, date);
  if (!row || row.closed) return "CLOSED_DAY";
  if (startMin < row.openMin || endMin > row.closeMin) return "OUTSIDE_HOURS";
  return null;
}

export function isInPast(date: string, startMin: number, now: Date = new Date()): boolean {
  const n = clubNow(now);
  if (date < n.date) return true;
  if (date > n.date) return false;
  // Es pasado sólo si el inicio es anterior al bloque de 30' actual (permite cargar un walk-in recién empezado).
  return startMin < Math.floor(n.minutes / 30) * 30;
}

export interface RangeCheckOptions {
  hours: OpeningHoursRow[];
  date: string;
  startMin: number;
  endMin: number;
}

/** Valida grilla/duración + horario de apertura. Lanza DomainError con mensaje en español. */
export function assertValidBookingRange({
  hours,
  date,
  startMin,
  endMin,
}: RangeCheckOptions): void {
  const slotErr = validateSlot(startMin, endMin);
  if (slotErr) throw new DomainError(`INVALID_SLOT_${slotErr}`, SLOT_ERROR_MESSAGES[slotErr]);
  const hoursErr = checkWithinHours(hours, date, startMin, endMin);
  if (hoursErr === "CLOSED_DAY")
    throw new DomainError("CLOSED_DAY", "El club está cerrado ese día.");
  if (hoursErr === "OUTSIDE_HOURS")
    throw new DomainError("OUTSIDE_HOURS", "El turno queda fuera del horario de apertura.");
}

/** Para plantillas de series: valida que el rango entre en el horario del día de semana dado. */
export function checkWeekdayWithinHours(
  hours: OpeningHoursRow[],
  weekday: number,
  startMin: number,
  endMin: number,
): HoursError | null {
  const row = hours.find((h) => h.weekday === weekday);
  if (!row || row.closed) return "CLOSED_DAY";
  if (startMin < row.openMin || endMin > row.closeMin) return "OUTSIDE_HOURS";
  return null;
}

export { addDays };
