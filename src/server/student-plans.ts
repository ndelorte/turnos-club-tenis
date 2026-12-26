import { z } from "zod";
import { studentPlanForMonth } from "@/domain/monthly";
import { isValidMonth, monthOf, todayInClub } from "@/domain/time";
import { TIMES_PER_WEEK_PLANS } from "@/domain/types";
import { writeTx } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAdmin } from "./auth";
import type { ServiceOpts } from "./bookings";
import { notFound, validation } from "./errors";
import { getPlanPrice } from "./settings";
import { parseInput } from "./validate";

const schema = z.object({
  seriesId: z.string().min(1),
  clientId: z.string().min(1),
  /** 1, 2 o 3 veces por semana; null = sin frecuencia (paga la cuota del grupo). */
  timesPerWeek: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
  /** Mes desde el que rige (AAAA-MM); por defecto, el actual. */
  from: z.string().refine(isValidMonth, "Mes inválido (AAAA-MM).").optional(),
});

/**
 * Carga cuántas veces por semana viene un alumno a un entrenamiento mensual (sólo ADMIN). Su cuota
 * pasa a ser el precio del plan «N días por semana» de Config > Cobros desde el mes elegido; los meses
 * anteriores no cambian. No se permite desde un mes pasado si el alumno ya pagó ese mes o uno posterior.
 */
export async function setStudentPlan(actor: SessionUser, input: unknown, opts: ServiceOpts = {}) {
  assertAdmin(actor);
  const d = parseInput(schema, input);
  const thisMonth = monthOf(todayInClub(opts.now));
  return writeTx(async (tx) => {
    const s = await tx.recurringSeries.findUnique({ where: { id: d.seriesId } });
    if (!s) throw notFound("La serie");
    if (s.type !== "CLASE_GRUPAL" || s.billing !== "MENSUAL")
      throw validation("Esta serie no se cobra por mes.");
    const onRoster = await tx.seriesParticipant.findUnique({
      where: { seriesId_clientId: { seriesId: s.id, clientId: d.clientId } },
    });
    if (!onRoster) throw validation("El alumno no está en el grupo.");
    const startMonth = monthOf(s.validFrom);
    const wanted = d.from ?? thisMonth;
    const effectiveFrom = wanted < startMonth ? startMonth : wanted;
    if (effectiveFrom < thisMonth) {
      const paid = await tx.payment.count({
        where: { seriesId: s.id, clientId: d.clientId, period: { gte: effectiveFrom } },
      });
      if (paid > 0)
        throw validation(
          "No se puede cambiar la frecuencia desde un mes pasado que el alumno ya pagó.",
        );
    }
    let monthlyPrice: number | null = null;
    if (d.timesPerWeek !== null) {
      const plan = TIMES_PER_WEEK_PLANS[d.timesPerWeek];
      monthlyPrice = await getPlanPrice(plan.key, tx);
      if (monthlyPrice <= 0)
        throw validation(`Primero cargá el precio de «${plan.label}» en Config > Cobros.`);
    }
    const before = studentPlanForMonth(
      await tx.studentPlanChange.findMany({
        where: { seriesId: s.id, clientId: d.clientId },
      }),
      effectiveFrom,
    );
    await tx.studentPlanChange.upsert({
      where: {
        seriesId_clientId_effectiveFrom: {
          seriesId: s.id,
          clientId: d.clientId,
          effectiveFrom,
        },
      },
      update: { timesPerWeek: d.timesPerWeek, monthlyPrice, createdById: actor.id },
      create: {
        seriesId: s.id,
        clientId: d.clientId,
        effectiveFrom,
        timesPerWeek: d.timesPerWeek,
        monthlyPrice,
        createdById: actor.id,
      },
    });
    await audit(tx, actor.id, "STUDENT_PLAN_SET", "RecurringSeries", s.id, {
      clientId: d.clientId,
      effectiveFrom,
      timesPerWeek: { from: before?.timesPerWeek ?? null, to: d.timesPerWeek },
      monthlyPrice: { from: before?.monthlyPrice ?? null, to: monthlyPrice },
    });
    return { effectiveFrom, monthlyPrice };
  });
}
