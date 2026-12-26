import Link from "next/link";
import { DateNav } from "@/components/date-nav";
import { hoursForDate } from "@/domain/schedule";
import {
  WEEKDAY_SHORT,
  addDays,
  isValidDateStr,
  minToHHmm,
  startOfWeek,
  todayInClub,
  weekdayOf,
} from "@/domain/time";
import { BOOKING_TYPE_LABELS, bookingTypeLabel, type BookingType } from "@/domain/types";
import { TYPE_COLORS, blockColor } from "@/lib/colors";
import { cn } from "@/lib/utils";
import { listRange } from "@/server/bookings";
import { db } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { getOpeningHours } from "@/server/settings";

export const metadata = { title: "Semana · Organizador de Turnos" };

export default async function SemanaPage({
  searchParams,
}: {
  searchParams: Promise<{ fecha?: string }>;
}) {
  const user = await requirePageUser();
  const { fecha } = await searchParams;
  const today = todayInClub();
  const anchor = fecha && isValidDateStr(fecha) ? fecha : today;
  const monday = startOfWeek(anchor);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const [items, hours, allCourts] = await Promise.all([
    listRange(user, days[0], days[6]),
    getOpeningHours(),
    db.court.findMany({ where: { active: true }, orderBy: { number: "asc" } }),
  ]);
  const rowsOpen = days.map((d) => hoursForDate(hours, d));
  const minOpen = Math.min(...rowsOpen.filter((h) => h && !h.closed).map((h) => h!.openMin), 480);
  const maxClose = Math.max(
    ...rowsOpen.filter((h) => h && !h.closed).map((h) => h!.closeMin),
    1200,
  );
  const nRows = (maxClose - minOpen) / 30;
  const nc = allCourts.length;

  // (date:court:blockStart) -> item
  const cell = new Map<string, (typeof items)[number]>();
  for (const it of items)
    for (let m = it.startMin; m < it.endMin; m += 30) cell.set(`${it.date}:${it.courtId}:${m}`, it);

  return (
    <div className="grid gap-3">
      <DateNav
        date={monday}
        today={startOfWeek(today)}
        base="/semana"
        step={7}
        label={`Semana del ${monday.split("-").reverse().join("/")}`}
      />
      <p className="text-sm text-muted-foreground">
        Cada día muestra una columna por cancha ({allCourts.map((c) => c.number).join(" · ")}). Tocá
        un día para ver su grilla.
      </p>
      <div
        className="max-h-[calc(100dvh-13rem)] overflow-auto rounded-lg border bg-card"
        data-testid="week-grid"
      >
        <div
          className="grid min-w-max"
          style={{
            gridTemplateColumns: `48px repeat(${days.length * nc}, minmax(18px, 1fr))`,
            gridTemplateRows: `44px repeat(${nRows}, 16px)`,
          }}
        >
          <div className="sticky left-0 top-0 z-20 border-b border-r bg-card" />
          {days.map((d, di) => (
            <Link
              key={d}
              href={`/?fecha=${d}`}
              className={cn(
                "sticky top-0 z-10 flex flex-col items-center justify-center border-b border-r bg-card text-xs font-semibold hover:bg-accent",
                d === today && "bg-primary/10",
              )}
              style={{ gridColumn: `${2 + di * nc} / span ${nc}`, gridRow: 1 }}
            >
              {WEEKDAY_SHORT[weekdayOf(d)]} {d.slice(8)}
            </Link>
          ))}
          {Array.from({ length: nRows }, (_, r) => {
            const m = minOpen + r * 30;
            return (
              <div
                key={`t${m}`}
                className="sticky left-0 z-10 border-r bg-card pr-1 text-right text-xs leading-4 text-muted-foreground"
                style={{ gridColumn: 1, gridRow: r + 2 }}
              >
                {m % 60 === 0 ? minToHHmm(m) : ""}
              </div>
            );
          })}
          {days.flatMap((d, di) =>
            allCourts.flatMap((c, ci) =>
              Array.from({ length: nRows }, (_, r) => {
                const m = minOpen + r * 30;
                const h = rowsOpen[di];
                const open = !!h && !h.closed && m >= h.openMin && m < h.closeMin;
                const it = cell.get(`${d}:${c.id}:${m}`);
                return (
                  <div
                    key={`${d}-${c.id}-${m}`}
                    title={
                      it
                        ? `${c.name} · ${minToHHmm(it.startMin)}–${minToHHmm(it.endMin)} · ${bookingTypeLabel(it.type, it.tournamentFormat, it.tournamentMaster)} · ${it.label}`
                        : open
                          ? `${c.name} libre ${minToHHmm(m)}`
                          : "Cerrado"
                    }
                    data-state={it ? "busy" : open ? "free" : "closed"}
                    className={cn(
                      "border-r border-t",
                      ci === nc - 1 && "border-r-2 border-r-border",
                      m % 60 !== 0 && "border-t-transparent",
                      !open && "bg-muted/60",
                    )}
                    style={{
                      gridColumn: 2 + di * nc + ci,
                      gridRow: r + 2,
                      ...(it ? { background: blockColor(it.type, it.tournamentColor) } : {}),
                    }}
                  />
                );
              }),
            ),
          )}
        </div>
      </div>
      <ul
        className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
        aria-label="Leyenda"
      >
        {(Object.keys(TYPE_COLORS) as BookingType[]).map((t) => (
          <li key={t} className="flex items-center gap-1.5">
            <span
              className="size-3 rounded-sm border border-black/20"
              style={{ background: TYPE_COLORS[t] }}
            />
            {BOOKING_TYPE_LABELS[t]}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span className="size-3 rounded-sm border bg-card" /> Libre
        </li>
      </ul>
    </div>
  );
}
