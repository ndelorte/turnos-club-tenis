/** Utilidades de tiempo. Todo en minutos desde 00:00 y fechas "YYYY-MM-DD" (fecha local del club). */

export const GRID_MIN = 30;
export const MIN_DURATION = 60;
export const CLUB_TZ = "America/Argentina/Buenos_Aires";

export const WEEKDAY_NAMES = [
  "Domingo",
  "Lunes",
  "Martes",
  "Miércoles",
  "Jueves",
  "Viernes",
  "Sábado",
] as const;
export const WEEKDAY_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"] as const;

export function minToHHmm(min: number): string {
  if (!Number.isInteger(min) || min < 0 || min > 24 * 60) {
    throw new RangeError(`Minutos fuera de rango: ${min}`);
  }
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** "08:30" -> 510. Devuelve null si el formato es inválido. "24:00" es válido (fin de día). */
export function hhmmToMin(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (m > 59) return null;
  const total = h * 60 + m;
  if (h > 24 || total > 24 * 60) return null;
  return total;
}

export function isOnGrid(min: number): boolean {
  return Number.isInteger(min) && min % GRID_MIN === 0;
}

export type SlotError =
  | "NOT_INTEGER"
  | "START_NOT_ON_GRID"
  | "END_NOT_ON_GRID"
  | "OUT_OF_DAY"
  | "TOO_SHORT"
  | "BAD_INCREMENT";

export const SLOT_ERROR_MESSAGES: Record<SlotError, string> = {
  NOT_INTEGER: "Los horarios deben ser números enteros de minutos.",
  START_NOT_ON_GRID: "La hora de inicio debe ser en punto o y media (08:00, 08:30…).",
  END_NOT_ON_GRID: "La hora de fin debe ser en punto o y media.",
  OUT_OF_DAY: "El rango horario no es válido.",
  TOO_SHORT: "La duración mínima es de 1 hora.",
  BAD_INCREMENT: "La duración debe ser múltiplo de 30 minutos (1:00, 1:30, 2:00…).",
};

/** Valida grilla de 30', duración mínima 1 h e incrementos de 30'. */
export function validateSlot(startMin: number, endMin: number): SlotError | null {
  if (!Number.isInteger(startMin) || !Number.isInteger(endMin)) return "NOT_INTEGER";
  if (startMin < 0 || endMin > 24 * 60 || endMin <= startMin) return "OUT_OF_DAY";
  if (startMin % GRID_MIN !== 0) return "START_NOT_ON_GRID";
  if (endMin % GRID_MIN !== 0) return "END_NOT_ON_GRID";
  const duration = endMin - startMin;
  if (duration < MIN_DURATION) return "TOO_SHORT";
  if (duration % GRID_MIN !== 0) return "BAD_INCREMENT";
  return null;
}

/** 60 -> "1:00", 90 -> "1:30" */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}:${String(m).padStart(2, "0")}`;
}

/** Inicios posibles de turno (grilla de 30') dentro de [openMin, closeMin - MIN_DURATION]. */
export function slotStarts(openMin: number, closeMin: number): number[] {
  const out: number[] = [];
  for (let m = openMin; m + MIN_DURATION <= closeMin; m += GRID_MIN) out.push(m);
  return out;
}

/** Duraciones posibles desde un inicio hasta el cierre. */
export function durationOptions(startMin: number, closeMin: number): number[] {
  const out: number[] = [];
  for (let d = MIN_DURATION; startMin + d <= closeMin; d += GRID_MIN) out.push(d);
  return out;
}

/** Bloques de 30' (inicio de cada bloque) que cubre [startMin, endMin). */
export function halfHourBlocks(startMin: number, endMin: number): number[] {
  const out: number[] = [];
  for (let m = startMin; m < endMin; m += GRID_MIN) out.push(m);
  return out;
}

// ---------------------------------------------------------------- fechas

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDateStr(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toUtc(dateStr: string): Date {
  if (!isValidDateStr(dateStr)) throw new RangeError(`Fecha inválida: ${dateStr}`);
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUtc(dt: Date): string {
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 0 = Domingo … 6 = Sábado */
export function weekdayOf(dateStr: string): number {
  return toUtc(dateStr).getUTCDay();
}

export function addDays(dateStr: string, days: number): string {
  const dt = toUtc(dateStr);
  dt.setUTCDate(dt.getUTCDate() + days);
  return fromUtc(dt);
}

/** Diferencia en días (b - a). */
export function diffDays(a: string, b: string): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86_400_000);
}

export function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Lunes de la semana de la fecha (semana Lun–Dom). */
export function startOfWeek(dateStr: string): string {
  const wd = weekdayOf(dateStr);
  return addDays(dateStr, -((wd + 6) % 7));
}

export function datesInRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Fecha y minuto actuales en la zona del club (Argentina no usa DST). */
export function clubNow(now: Date = new Date()): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: CLUB_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

export function todayInClub(now: Date = new Date()): string {
  return clubNow(now).date;
}

const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

/** "2026-10-10" -> "Sábado 10 de octubre" */
export function formatDateLong(dateStr: string): string {
  const dt = toUtc(dateStr);
  return `${WEEKDAY_NAMES[dt.getUTCDay()]} ${dt.getUTCDate()} de ${MONTHS[dt.getUTCMonth()]}`;
}

/** "2026-10-10" -> "10/10/2026" */
export function formatDateShort(dateStr: string): string {
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}

/** "2026-10-13" -> "13/10" */
export function formatDayMonth(dateStr: string): string {
  const [, m, d] = dateStr.split("-");
  return `${d}/${m}`;
}

/**
 * Rango [from, to) en UTC que cubre el día calendario `date` en la zona del club
 * (Argentina es UTC-3 todo el año, sin horario de verano).
 */
export function clubDayRange(date: string): { from: Date; to: Date } {
  if (!isValidDateStr(date)) throw new RangeError(`Fecha inválida: ${date}`);
  const from = new Date(`${date}T00:00:00-03:00`);
  return { from, to: new Date(from.getTime() + 86_400_000) };
}

/** Rango [from, to) UTC que cubre desde el inicio de `dateFrom` hasta el fin de `dateTo` (inclusive). */
export function clubRange(dateFrom: string, dateTo: string): { from: Date; to: Date } {
  return { from: clubDayRange(dateFrom).from, to: clubDayRange(dateTo).to };
}

/**
 * Instante en que se imputa a caja el cobro de un turno: si el turno es de un día ya pasado, ese día
 * (a la hora en que terminó, dentro del mismo día); si es de hoy o futuro (seña), el momento del cobro.
 */
export function paymentInstantFor(
  bookingDate: string,
  endMin: number,
  now: Date = new Date(),
): Date {
  if (bookingDate >= todayInClub(now)) return now;
  const min = Math.min(Math.max(endMin, 0), 24 * 60 - 1);
  return new Date(clubDayRange(bookingDate).from.getTime() + min * 60_000);
}

/**
 * Instante de un cobro con «fecha de pago» elegida a mano: hoy (o sin fecha) es ahora; un día
 * anterior es ese día a la misma hora del reloj del club, así entra en la caja de ese día.
 */
export function paidOnInstant(paidOn: string, now: Date = new Date()): Date {
  const n = clubNow(now);
  if (paidOn >= n.date) return now;
  return new Date(clubDayRange(paidOn).from.getTime() + n.minutes * 60_000);
}

/** Fecha local del club para un instante UTC. */
export function clubDateOf(instant: Date): string {
  return clubNow(instant).date;
}

/** "YYYY-MM" de una fecha "YYYY-MM-DD". */
export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function isValidMonth(period: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

/** Meses "YYYY-MM" desde `from` hasta `to` (inclusive). */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/** 480 -> "8:00" (sin cero a la izquierda, como la planilla). */
export function minToLabel(min: number): string {
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
}

/** 480 -> "8:00 a 8:30" (fila de 30' de la grilla). */
export function slotLabel(startMin: number): string {
  return `${minToLabel(startMin)} a ${minToLabel(startMin + 30)}`;
}
