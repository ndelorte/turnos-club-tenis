/**
 * Alertas de lugar libre: un usuario elige días y una franja (ej. martes y jueves de 19 a 21) y
 * recibe un aviso cuando una cancelación deja lugar en esa franja. «Hay lugar» = en CADA media hora
 * de la franja hay al menos una cancha libre, no importa cuál ni que sea la misma (quizás se pueda
 * mover un alquiler para que quede continuado). Pasar un turno de una cancha a otra no cambia nada.
 */
import { GRID_MIN } from "./time";

export interface Occupied {
  courtId: string;
  startMin: number;
  endMin: number;
}

export interface Window {
  startMin: number;
  endMin: number;
}

export interface Availability {
  /** En cada media hora de la franja hay al menos una cancha libre. */
  free: boolean;
  /** Canchas libres durante toda la franja (continuado sin mover nada). */
  continuous: string[];
}

/** La franja recortada al horario del club ese día; `null` si no queda nada (o el club cierra). */
export function clipWindow(
  w: Window,
  hours: { openMin: number; closeMin: number; closed: boolean } | undefined,
): Window | null {
  if (!hours || hours.closed) return null;
  const startMin = Math.max(w.startMin, hours.openMin);
  const endMin = Math.min(w.endMin, hours.closeMin);
  return startMin < endMin ? { startMin, endMin } : null;
}

export function availability(courtIds: string[], occupied: Occupied[], w: Window): Availability {
  if (w.startMin >= w.endMin || !courtIds.length) return { free: false, continuous: [] };
  const busy = (courtId: string, from: number, to: number) =>
    occupied.some((o) => o.courtId === courtId && o.startMin < to && o.endMin > from);
  let free = true;
  for (let m = w.startMin; m < w.endMin; m += GRID_MIN) {
    const to = Math.min(m + GRID_MIN, w.endMin);
    if (!courtIds.some((c) => !busy(c, m, to))) {
      free = false;
      break;
    }
  }
  return {
    free,
    continuous: free ? courtIds.filter((c) => !busy(c, w.startMin, w.endMin)) : [],
  };
}

/** Avisar sólo cuando la franja PASA a tener lugar (antes no había y ahora sí). */
export function becameFree(before: Availability, after: Availability): boolean {
  return after.free && !before.free;
}
