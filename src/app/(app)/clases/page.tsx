import { db } from "@/server/db";
import { listCoaches } from "@/server/coaches";
import { listGroups } from "@/server/groups";
import { seriesMonths } from "@/server/payments";
import { requirePageRole } from "@/server/session";
import { GroupsView } from "./groups-view";

export const metadata = { title: "Clases · Organizador de Turnos" };

export default async function ClasesPage() {
  const user = await requirePageRole("ADMIN", "RECEPCION");
  const [groups, coaches, courts] = await Promise.all([
    listGroups(user),
    listCoaches(user),
    db.court.findMany({ where: { active: true }, orderBy: { number: "asc" } }),
  ]);
  const months = await Promise.all(groups.map((g) => seriesMonths(user, g.headSeriesId)));
  return (
    <GroupsView
      role={user.role}
      groups={groups.map((g, i) => ({ ...g, students: months[i] }))}
      coaches={coaches.map((c) => ({ id: c.id, name: c.name }))}
      courts={courts.map((c) => ({ id: c.id, name: c.name }))}
    />
  );
}
