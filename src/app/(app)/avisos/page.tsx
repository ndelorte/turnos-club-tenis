import Link from "next/link";
import { formatDateShort } from "@/domain/time";
import { listNotifications } from "@/server/notifications";
import { MAX_SLOT_ALERTS, listMySlotAlerts } from "@/server/slot-alerts";
import { getOpeningHours } from "@/server/settings";
import { SlotAlerts } from "./slot-alerts";
import { requirePageRole } from "@/server/session";
import { MarkRead } from "./mark-read";

export const metadata = { title: "Avisos · Organizador de Turnos" };

const TIME = new Intl.DateTimeFormat("es-AR", {
  timeZone: "America/Argentina/Buenos_Aires",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export default async function AvisosPage() {
  const user = await requirePageRole("ADMIN", "COORD_TORNEOS");
  const [list, alerts, hours] = await Promise.all([
    listNotifications(user),
    listMySlotAlerts(user),
    getOpeningHours(),
  ]);
  const open = hours.filter((h) => !h.closed);
  const openMin = open.length ? Math.min(...open.map((h) => h.openMin)) : 8 * 60;
  const closeMin = open.length ? Math.max(...open.map((h) => h.closeMin)) : 23 * 60;
  const unread = list.filter((n) => !n.read).length;
  return (
    <div className="mx-auto grid max-w-2xl gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Avisos</h1>
        {unread > 0 && <MarkRead />}
      </div>
      <SlotAlerts alerts={alerts} openMin={openMin} closeMin={closeMin} max={MAX_SLOT_ALERTS} />
      {list.length === 0 ? (
        <p className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          No hay avisos.
        </p>
      ) : (
        <ul className="grid gap-2">
          {list.map((n) => (
            <li
              key={n.id}
              className={`grid gap-1 rounded-lg border p-3 text-sm ${
                n.read ? "bg-card" : "border-primary/50 bg-primary/5 font-medium"
              }`}
            >
              <p>
                {!n.read && <span className="sr-only">Sin leer: </span>}
                {n.message}
              </p>
              <p className="flex flex-wrap gap-x-3 text-xs font-normal text-muted-foreground">
                <span>{TIME.format(new Date(n.createdAt))}</span>
                {n.date && (
                  <Link href={`/?fecha=${n.date}`} className="underline">
                    Ver planilla del {formatDateShort(n.date)}
                  </Link>
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
