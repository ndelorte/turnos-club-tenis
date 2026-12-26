import { getOpeningHours, getSettings, listCourts, listTariffs } from "@/server/settings";
import { listUsers } from "@/server/users";
import { requirePageRole } from "@/server/session";
import { ConfigTabs } from "./config-tabs";

export const metadata = { title: "Configuración · Organizador de Turnos" };

export default async function ConfigPage() {
  const user = await requirePageRole("ADMIN");
  const [tariffs, courts, hours, users, settings] = await Promise.all([
    listTariffs(user),
    listCourts(user),
    getOpeningHours(),
    listUsers(user),
    getSettings(),
  ]);
  return (
    <ConfigTabs
      tariffs={tariffs}
      courts={courts.map((c) => ({ id: c.id, number: c.number, name: c.name, active: c.active }))}
      hours={hours}
      users={users}
      settings={settings}
      currentUserId={user.id}
    />
  );
}
