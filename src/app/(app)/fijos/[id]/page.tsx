import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { WEEKDAY_NAMES, formatDateShort, minToHHmm, todayInClub } from "@/domain/time";
import { BOOKING_TYPE_LABELS, type BookingType } from "@/domain/types";
import { formatARS } from "@/lib/format";
import { AppError } from "@/server/errors";
import { db } from "@/server/db";
import { getSeries } from "@/server/recurring";
import { seriesMonths } from "@/server/payments";
import { requirePageRole } from "@/server/session";
import { OccurrenceActions, SeriesEditor } from "./series-editor";
import { MonthlyFees } from "./monthly-fees";

export default async function SeriesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePageRole("ADMIN", "RECEPCION");
  let data;
  try {
    data = await getSeries(user, id);
  } catch (e) {
    if (e instanceof AppError && e.code === "NOT_FOUND") notFound();
    throw e;
  }
  const { series: s, occurrences } = data;
  const today = todayInClub();
  const months = await seriesMonths(user, id);
  const [courts, coaches] = await Promise.all([
    db.court.findMany({ where: { active: true }, orderBy: { number: "asc" } }),
    db.coach.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
  ]);
  const finished = !s.active || (s.validUntil !== null && s.validUntil < today);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="sm">
          <Link href="/fijos">← Fijos</Link>
        </Button>
        <h1 className="text-xl font-bold">
          {BOOKING_TYPE_LABELS[s.type as BookingType]} · {WEEKDAY_NAMES[s.weekday]}{" "}
          {minToHHmm(s.startMin)}–{minToHHmm(s.endMin)}
        </h1>
        {finished && <Badge variant="secondary">Finalizada</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">
        {s.court.name} · {[s.client?.name, s.coach?.name].filter(Boolean).join(" · ")} ·{" "}
        {formatARS(s.price)} por ocurrencia · {formatDateShort(s.validFrom)} →{" "}
        {s.validUntil ? formatDateShort(s.validUntil) : "sin fin"}
      </p>

      {!finished && (
        <SeriesEditor
          series={{
            id: s.id,
            type: s.type,
            courtId: s.courtId,
            weekday: s.weekday,
            startMin: s.startMin,
            endMin: s.endMin,
            coachId: s.coachId,
            capacity: s.capacity,
            price: s.price,
            notes: s.notes,
            validUntil: s.validUntil,
            billing: s.billing,
            monthlyPrice: s.monthlyPrice,
          }}
          courts={courts.map((c) => ({ id: c.id, name: c.name }))}
          coaches={coaches.map((c) => ({ id: c.id, name: c.name }))}
          today={today}
          role={user.role}
        />
      )}

      {s.billing === "MENSUAL" && (
        <section className="grid gap-3 rounded-lg border bg-card p-4" aria-label="Cuotas mensuales">
          <h2 className="font-semibold">
            Cuota mensual por alumno: {formatARS(s.monthlyPrice ?? 0)}
          </h2>
          <MonthlyFees
            seriesId={s.id}
            students={months}
            canEditPlan={user.role === "ADMIN"}
            showTotal={user.role === "ADMIN"}
          />
        </section>
      )}

      <section className="rounded-lg border bg-card">
        <h2 className="border-b p-3 font-semibold">Ocurrencias ({occurrences.length})</h2>
        <ul className="max-h-[28rem] divide-y overflow-auto">
          {occurrences.map((o) => (
            <li
              key={o.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
            >
              <span className={o.date < today ? "text-muted-foreground" : "font-medium"}>
                {formatDateShort(o.date)}{" "}
                <Badge
                  variant={
                    o.status === "CONFIRMADO"
                      ? "success"
                      : o.status === "LIBERADO"
                        ? "warning"
                        : "secondary"
                  }
                >
                  {o.status === "CONFIRMADO"
                    ? "Confirmado"
                    : o.status === "LIBERADO"
                      ? "Liberado"
                      : "Cancelado"}
                </Badge>
                {o.paid > 0 && (
                  <span className="ml-2 text-muted-foreground">pagado {formatARS(o.paid)}</span>
                )}
                {o.cancelReason && (
                  <span className="ml-2 text-muted-foreground">({o.cancelReason})</span>
                )}
              </span>
              {o.date >= today && <OccurrenceActions id={o.id} status={o.status} paid={o.paid} />}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
