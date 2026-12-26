import { DateNav } from "@/components/date-nav";
import { isValidDateStr, todayInClub } from "@/domain/time";
import { listSales } from "@/server/buffet";
import { getSettings } from "@/server/settings";
import { requirePageRole } from "@/server/session";
import { BuffetClient } from "./buffet-client";
import { DebtLookup } from "./debt-lookup";

export const metadata = { title: "Buffet · Organizador de Turnos" };

export default async function BuffetPage({
  searchParams,
}: {
  searchParams: Promise<{ fecha?: string }>;
}) {
  const user = await requirePageRole("ADMIN", "RECEPCION");
  const { fecha } = await searchParams;
  const today = todayInClub();
  const date = user.role === "ADMIN" && fecha && isValidDateStr(fecha) ? fecha : today;
  const [data, settings] = await Promise.all([listSales(user, date), getSettings()]);
  return (
    <div className="grid gap-4">
      {user.role === "ADMIN" ? (
        <DateNav date={date} today={today} base="/buffet" label="Buffet" />
      ) : (
        <h1 className="text-xl font-bold">Buffet · ventas de hoy</h1>
      )}
      <BuffetClient
        role={user.role}
        data={data}
        canSell={date === today}
        // La venta va primero; la consulta de deuda (tarea secundaria) queda justo debajo del formulario.
        lookup={
          <DebtLookup
            waDeuda={settings.wa_deuda}
            version={data.sales.map((s) => `${s.id}${s.paid ? 1 : 0}${s.voided ? 1 : 0}`).join(",")}
          />
        }
      />
    </div>
  );
}
