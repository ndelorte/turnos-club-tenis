import { DateNav } from "@/components/date-nav";
import { DayGrid } from "@/components/day-grid";
import { hoursForDate } from "@/domain/schedule";
import { isValidDateStr, todayInClub } from "@/domain/time";
import { listDay } from "@/server/bookings";
import { getDayLights } from "@/server/lights";
import { extendHorizon } from "@/server/recurring";
import { listCoaches } from "@/server/coaches";
import { TRAINING_PLANS } from "@/domain/types";
import { db } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { getOpeningHours, getSettings } from "@/server/settings";

export default async function DayPage({
  searchParams,
}: {
  searchParams: Promise<{ fecha?: string }>;
}) {
  const user = await requirePageUser();
  const { fecha } = await searchParams;
  const today = todayInClub();
  const date = fecha && isValidDateStr(fecha) ? fecha : today;

  await extendHorizon({ upTo: date });
  const [bookings, coaches, hours, allCourts, settings, lightsOnMin] = await Promise.all([
    listDay(user, date, { withInactive: true }),
    listCoaches(user),
    getOpeningHours(),
    db.court.findMany({ orderBy: { number: "asc" } }),
    getSettings(),
    getDayLights(user, date),
  ]);
  const busy = new Set(bookings.map((b) => b.courtId));
  const courts = allCourts
    .filter((c) => c.active || busy.has(c.id))
    .map((c) => ({ id: c.id, name: c.name }));
  const row = hoursForDate(hours, date);

  return (
    <div className="grid gap-3">
      <DateNav date={date} today={today} />
      <DayGrid
        date={date}
        courts={courts}
        bookings={bookings}
        coaches={coaches.map((c) => ({ id: c.id, name: c.name }))}
        openMin={row?.openMin ?? 480}
        closeMin={row?.closeMin ?? 1380}
        closed={!row || row.closed}
        lightsOnMin={lightsOnMin}
        role={user.role}
        defaultMonthlyPrice={Number(settings.precio_entrenamiento_mensual_default) || 0}
        trainingPlans={TRAINING_PLANS.map((p) => ({
          key: p.key,
          label: p.label,
          price: Number(settings[p.setting]) || 0,
        }))}
        waTemplates={{
          wa_confirmacion: settings.wa_confirmacion,
          wa_recordatorio: settings.wa_recordatorio,
        }}
      />
    </div>
  );
}
