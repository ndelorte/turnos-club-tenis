"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { PaymentForm } from "@/components/payment-form";
import { monthOf, todayInClub } from "@/domain/time";
import { PAYMENT_STATUS_LABELS, TIMES_PER_WEEK } from "@/domain/types";
import { PAYMENT_BADGE } from "@/lib/constants";
import { formatARS } from "@/lib/format";
import type { SeriesStudentMonths } from "@/server/payments";
import { setStudentPlanAction } from "../../clases/actions";

const timesLabel = (n: number) => `${n} ${n === 1 ? "vez" : "veces"} por semana`;

/** Lo que el alumno debe hoy: meses hasta el actual con saldo (los adelantos no cuentan). */
function owedOf(s: SeriesStudentMonths, thisMonth: string) {
  const months = s.months.filter((m) => m.period <= thisMonth && m.due > m.paid);
  return { months, total: months.reduce((a, m) => a + m.due - m.paid, 0) };
}

/** Cuotas mensuales por alumno: lo que debe cada uno, su frecuencia y «Cobrar mes». */
export function MonthlyFees({
  seriesId,
  students,
  onRemove,
  emptyText,
  canEditPlan = false,
  showTotal = false,
}: {
  seriesId: string;
  students: SeriesStudentMonths[];
  /** ADMIN: carga cuántas veces por semana viene cada alumno (define su cuota). */
  canEditPlan?: boolean;
  /** ADMIN: total por cobrar del grupo (recepción sólo ve lo de cada alumno). */
  showTotal?: boolean;
  /** Si se pasa, cada alumno del grupo tiene un botón «Quitar» (sólo ADMIN). */
  onRemove?: (clientId: string, name: string) => void;
  emptyText?: string;
}) {
  if (students.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        {emptyText ??
          "Todavía no hay alumnos en la serie. Inscribilos desde el detalle de una clase (“Aplicar también a las próximas clases de la serie”)."}
      </p>
    );
  const thisMonth = monthOf(todayInClub());
  const total = !showTotal ? 0 : students.reduce((a, s) => a + owedOf(s, thisMonth).total, 0);
  return (
    <div className="grid gap-3">
      {showTotal && (
        <p className="text-sm font-medium" data-testid="fees-total">
          {total > 0 ? `Por cobrar en el grupo: ${formatARS(total)}` : "Nadie debe cuotas."}
        </p>
      )}
      <ul className="grid gap-3">
        {students.map((s) => (
          <Student
            key={s.clientId}
            seriesId={seriesId}
            student={s}
            onRemove={onRemove}
            canEditPlan={canEditPlan}
            thisMonth={thisMonth}
          />
        ))}
      </ul>
    </div>
  );
}

function Student({
  seriesId,
  student,
  onRemove,
  canEditPlan,
  thisMonth,
}: {
  seriesId: string;
  student: SeriesStudentMonths;
  onRemove?: (clientId: string, name: string) => void;
  canEditPlan: boolean;
  thisMonth: string;
}) {
  const owed = owedOf(student, thisMonth);
  const firstDebt = student.months.find((m) => m.paid < m.due) ?? student.months.at(-1);
  const [period, setPeriod] = useState(firstDebt?.period ?? "");
  const m = student.months.find((x) => x.period === period);
  return (
    <li className="grid gap-2 rounded-md border p-3" data-testid={`fees-${student.clientId}`}>
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="font-medium">
            {student.name}
            {!student.onRoster && (
              <span className="ml-2 text-xs font-normal text-muted-foreground">(ex alumno)</span>
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            {student.timesPerWeek ? timesLabel(student.timesPerWeek) : "Frecuencia sin cargar"}
            {" · "}
            {owed.total > 0 ? (
              <span className="font-medium text-foreground">
                Debe {formatARS(owed.total)} ({owed.months.map((m) => m.period).join(", ")})
              </span>
            ) : (
              "Al día"
            )}
          </p>
        </div>
        {onRemove && student.onRoster && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="pointer-coarse:h-11"
            onClick={() => onRemove(student.clientId, student.name)}
          >
            Quitar del grupo
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {student.months.map((x) => (
          <Badge
            key={x.period}
            variant={PAYMENT_BADGE[x.status]}
            title={`${formatARS(x.paid)} / ${formatARS(x.due)}`}
          >
            {x.period} · {PAYMENT_STATUS_LABELS[x.status]}
          </Badge>
        ))}
      </div>
      {canEditPlan && student.onRoster && (
        <PlanEditor seriesId={seriesId} student={student} thisMonth={thisMonth} />
      )}
      <div className="grid max-w-xs gap-1.5">
        <Label htmlFor={`fee-month-${student.clientId}`}>Mes a cobrar</Label>
        <Select
          id={`fee-month-${student.clientId}`}
          value={period}
          onChange={(e) => setPeriod(e.target.value)}
        >
          {student.months.map((x) => (
            <option key={x.period} value={x.period}>
              {x.period} ({formatARS(x.paid)} / {formatARS(x.due)})
            </option>
          ))}
        </Select>
      </div>
      {m && (
        <PaymentForm
          key={period}
          target={{ seriesId, clientId: student.clientId, period }}
          remaining={m.due - m.paid}
          label={`Cobrar mes ${period}`}
          withDate
        />
      )}
    </li>
  );
}

/** ADMIN: cuántas veces por semana viene el alumno y desde qué mes (define su cuota mensual). */
function PlanEditor({
  seriesId,
  student,
  thisMonth,
}: {
  seriesId: string;
  student: SeriesStudentMonths;
  thisMonth: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [times, setTimes] = useState(String(student.timesPerWeek ?? ""));
  const months = student.months.map((m) => m.period).filter((p) => p <= thisMonth);
  const [from, setFrom] = useState(months.includes(thisMonth) ? thisMonth : (months.at(-1) ?? ""));
  const changed = times !== String(student.timesPerWeek ?? "") || from !== thisMonth;
  const id = student.clientId;
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid={`plan-${id}`}>
      <div className="grid gap-1.5">
        <Label htmlFor={`plan-times-${id}`}>Veces por semana</Label>
        <Select id={`plan-times-${id}`} value={times} onChange={(e) => setTimes(e.target.value)}>
          <option value="">Sin cargar (cuota del grupo)</option>
          {TIMES_PER_WEEK.map((n) => (
            <option key={n} value={n}>
              {timesLabel(n)}
            </option>
          ))}
        </Select>
      </div>
      {months.length > 1 && (
        <div className="grid gap-1.5">
          <Label htmlFor={`plan-from-${id}`}>Desde</Label>
          <Select id={`plan-from-${id}`} value={from} onChange={(e) => setFrom(e.target.value)}>
            {months.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </div>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={pending || !changed}
        onClick={() =>
          start(async () => {
            const r = await setStudentPlanAction({
              seriesId,
              clientId: id,
              timesPerWeek: times ? Number(times) : null,
              ...(from ? { from } : {}),
            });
            if (r.ok) {
              toast.success("Frecuencia guardada: la cuota se actualizó.");
              router.refresh();
            } else toast.error(r.error);
          })
        }
      >
        Guardar frecuencia
      </Button>
    </div>
  );
}
