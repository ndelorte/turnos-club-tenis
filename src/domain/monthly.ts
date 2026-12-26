export interface PriceChangeLike {
  effectiveFrom: string; // YYYY-MM
  monthlyPrice: number;
  createdAt?: Date;
}

/**
 * Cuota mensual vigente en un mes: la última fila con effectiveFrom <= mes (a igual mes, la más
 * reciente). Si el mes es anterior a la primera fila se usa la primera (la serie no existía antes).
 */
export function priceForMonth(changes: PriceChangeLike[], period: string): number {
  if (!changes.length) return 0;
  const sorted = [...changes].sort(
    (a, b) =>
      a.effectiveFrom.localeCompare(b.effectiveFrom) ||
      (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0),
  );
  let price = sorted[0].monthlyPrice;
  for (const c of sorted) {
    if (c.effectiveFrom <= period) price = c.monthlyPrice;
  }
  return price;
}

export interface StudentPlanLike {
  effectiveFrom: string; // YYYY-MM
  timesPerWeek: number | null;
  monthlyPrice: number | null;
  createdAt?: Date;
}

/**
 * Frecuencia del alumno vigente en un mes: la última fila con effectiveFrom <= mes (a igual mes, la
 * más reciente). Antes de la primera fila no hay frecuencia cargada.
 */
export function studentPlanForMonth(
  changes: StudentPlanLike[],
  period: string,
): StudentPlanLike | null {
  let best: StudentPlanLike | null = null;
  for (const c of changes) {
    if (c.effectiveFrom > period) continue;
    if (
      !best ||
      c.effectiveFrom > best.effectiveFrom ||
      (c.effectiveFrom === best.effectiveFrom &&
        (c.createdAt?.getTime() ?? 0) >= (best.createdAt?.getTime() ?? 0))
    )
      best = c;
  }
  return best;
}

/**
 * Cuota de un alumno en un mes: la de su frecuencia (veces por semana) si tiene una cargada para ese
 * mes; si no, la cuota del grupo.
 */
export function studentFeeForMonth(
  groupChanges: PriceChangeLike[],
  studentChanges: StudentPlanLike[],
  period: string,
): number {
  return (
    studentPlanForMonth(studentChanges, period)?.monthlyPrice ?? priceForMonth(groupChanges, period)
  );
}
