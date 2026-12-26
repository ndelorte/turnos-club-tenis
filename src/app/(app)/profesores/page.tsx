import { startOfWeek, todayInClub } from "@/domain/time";
import { listCoaches } from "@/server/coaches";
import { coachWeek } from "@/server/classes";
import { requirePageRole } from "@/server/session";
import { CoachManager } from "./coach-manager";

export const metadata = { title: "Profesores · Organizador de Turnos" };

export default async function ProfesoresPage() {
  const user = await requirePageRole("ADMIN", "RECEPCION");
  const today = todayInClub();
  const coaches = await listCoaches(user, { includeInactive: true });
  const weeks = await Promise.all(coaches.map((c) => coachWeek(user, c.id, today)));
  return (
    <CoachManager
      weekStart={startOfWeek(today)}
      isAdmin={user.role === "ADMIN"}
      coaches={coaches.map((c, i) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        active: c.active,
        freeCourt: c.freeCourt,
        week: weeks[i].map((w) => ({
          id: w.id,
          date: w.date,
          startMin: w.startMin,
          endMin: w.endMin,
          type: w.type,
          courtName: w.courtName,
          who:
            w.type === "CLASE_GRUPAL"
              ? `${w.participantCount}/${w.capacity ?? "?"} alumnos`
              : (w.clientName ?? ""),
        })),
      }))}
    />
  );
}
