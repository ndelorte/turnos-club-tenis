import { addDays, diffDays, weekdayOf } from "./time";

export const HORIZON_WEEKS = 26;

/** Primera fecha >= `from` que cae en `weekday`. */
export function firstOnOrAfter(weekday: number, from: string): string {
  const delta = (weekday - weekdayOf(from) + 7) % 7;
  return addDays(from, delta);
}

/** Fecha tope de materialización: hoy + 26 semanas. */
export function horizonDate(today: string, weeks: number = HORIZON_WEEKS): string {
  return addDays(today, weeks * 7);
}

export interface ExpandOptions {
  weekday: number;
  validFrom: string;
  validUntil?: string | null;
  /** Generar sólo desde esta fecha (inclusive). Por defecto validFrom. */
  from?: string;
  /** Generar hasta esta fecha (inclusive). */
  to: string;
}

/** Expande una serie semanal a fechas concretas dentro de la vigencia. */
export function expandSeries({
  weekday,
  validFrom,
  validUntil,
  from,
  to,
}: ExpandOptions): string[] {
  const start = from && from > validFrom ? from : validFrom;
  let end = to;
  if (validUntil && validUntil < end) end = validUntil;
  if (start > end) return [];
  const out: string[] = [];
  for (let d = firstOnOrAfter(weekday, start); d <= end; d = addDays(d, 7)) out.push(d);
  return out;
}

/** Cantidad de semanas entre dos fechas del mismo día de semana (útil para tests/UI). */
export function weeksBetween(a: string, b: string): number {
  return Math.round(diffDays(a, b) / 7);
}
