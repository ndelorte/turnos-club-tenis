export interface TimeRange {
  startMin: number;
  endMin: number;
}

/** Contiguos (10–11 y 11–12) NO se solapan. */
export function rangesOverlap(a: TimeRange, b: TimeRange): boolean {
  return a.startMin < b.endMin && b.startMin < a.endMin;
}

export interface SlotLike extends TimeRange {
  courtId: string;
  date: string;
  status: string;
}

/** Turnos activos (CONFIRMADO) de la misma cancha y fecha que pisan al candidato. */
export function findConflicts<T extends SlotLike>(
  candidate: { courtId: string; date: string; startMin: number; endMin: number },
  existing: T[],
): T[] {
  return existing.filter(
    (e) =>
      e.status === "CONFIRMADO" &&
      e.courtId === candidate.courtId &&
      e.date === candidate.date &&
      rangesOverlap(e, candidate),
  );
}
