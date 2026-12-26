import { addDays, isValidDateStr, todayInClub } from "@/domain/time";
import { formatARS } from "@/lib/format";
import { occupancyReport, revenueReport, type OccupancyRow } from "@/server/reports";
import { requirePageRole } from "@/server/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

export const metadata = { title: "Reportes · Organizador de Turnos" };

export default async function ReportesPage({
  searchParams,
}: {
  searchParams: Promise<{ desde?: string; hasta?: string; agrupar?: string }>;
}) {
  const user = await requirePageRole("ADMIN");
  const sp = await searchParams;
  const today = todayInClub();
  const hasta = sp.hasta && isValidDateStr(sp.hasta) ? sp.hasta : today;
  const desde =
    sp.desde && isValidDateStr(sp.desde) && sp.desde <= hasta ? sp.desde : addDays(hasta, -29);
  const agrupar = sp.agrupar === "mes" ? "month" : "day";
  const [occ, rev] = await Promise.all([
    occupancyReport(user, { from: desde, to: hasta }),
    revenueReport(user, { from: desde, to: hasta, groupBy: agrupar }),
  ]);
  const qs = (tipo: string) =>
    `/reportes/export?tipo=${tipo}&desde=${desde}&hasta=${hasta}&agrupar=${sp.agrupar ?? "dia"}`;

  return (
    <div className="grid gap-6">
      <h1 className="text-xl font-bold">Reportes</h1>
      <form className="flex flex-wrap items-end gap-3" method="get">
        <div className="grid gap-1.5">
          <Label htmlFor="desde">Desde</Label>
          <Input id="desde" name="desde" type="date" defaultValue={desde} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="hasta">Hasta</Label>
          <Input id="hasta" name="hasta" type="date" defaultValue={hasta} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="agrupar">Recaudación por</Label>
          <Select id="agrupar" name="agrupar" defaultValue={sp.agrupar === "mes" ? "mes" : "dia"}>
            <option value="dia">Día</option>
            <option value="mes">Mes</option>
          </Select>
        </div>
        <Button type="submit">Ver</Button>
      </form>

      <section className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Ocupación</h2>
          <Button asChild variant="outline" size="sm">
            <a href={qs("ocupacion")}>Exportar CSV</a>
          </Button>
        </div>
        <p className="text-3xl font-bold" data-testid="occ-total">
          {occ.pct}%{" "}
          <span className="text-sm font-normal text-muted-foreground">
            ({occ.occupiedBlocks} de {occ.availableBlocks} bloques de 30 min)
          </span>
        </p>
        <div className="grid gap-4 lg:grid-cols-2">
          <Bars title="Por cancha" rows={occ.byCourt} />
          <Bars title="Por franja horaria" rows={occ.byHour} />
          <Bars title="Por tipo de turno (sobre la capacidad total)" rows={occ.byType} />
          <Bars title="Por día de la semana" rows={occ.byWeekday} />
        </div>
      </section>

      <section className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Ingresos, gastos y resultado</h2>
          <Button asChild variant="outline" size="sm">
            <a href={qs("recaudacion")}>Exportar CSV</a>
          </Button>
        </div>
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full min-w-[420px] text-sm">
            <thead className="border-b text-left text-muted-foreground">
              <tr>
                <th className="p-2">{agrupar === "month" ? "Mes" : "Día"}</th>
                <th className="p-2 text-right">Canchas</th>
                <th className="p-2 text-right">Buffet</th>
                <th className="p-2 text-right">Ingresos</th>
                <th className="p-2 text-right">Gastos</th>
                <th className="p-2 text-right">Resultado</th>
              </tr>
            </thead>
            <tbody>
              {rev.rows.map((r) => (
                <tr key={r.period} className="border-b">
                  <td className="p-2">{r.period}</td>
                  <td className="p-2 text-right">{formatARS(r.courts)}</td>
                  <td className="p-2 text-right">{formatARS(r.buffet)}</td>
                  <td className="p-2 text-right font-medium">{formatARS(r.total)}</td>
                  <td className="p-2 text-right">{formatARS(r.expenses)}</td>
                  <td className="p-2 text-right font-medium">{formatARS(r.net)}</td>
                </tr>
              ))}
              {rev.rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-4 text-center text-muted-foreground">
                    Sin movimientos en el período.
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <td className="p-2">Total</td>
                <td className="p-2 text-right">{formatARS(rev.courts)}</td>
                <td className="p-2 text-right">{formatARS(rev.buffet)}</td>
                <td className="p-2 text-right" data-testid="rev-total">
                  {formatARS(rev.total)}
                </td>
                <td className="p-2 text-right" data-testid="rev-expenses">
                  {formatARS(rev.expenses)}
                </td>
                <td className="p-2 text-right" data-testid="rev-net">
                  {formatARS(rev.net)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        {rev.expensesByCategory.length > 0 && (
          <div className="rounded-lg border bg-card p-3">
            <h3 className="mb-2 text-sm font-semibold">Gastos por categoría</h3>
            <ul className="grid gap-1 text-sm">
              {rev.expensesByCategory.map((c) => (
                <li key={c.category} className="flex justify-between">
                  <span className="text-muted-foreground">{c.label}</span>
                  <span>{formatARS(c.amount)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}

function Bars({ title, rows }: { title: string; rows: OccupancyRow[] }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <ul className="grid gap-1.5">
        {rows.map((r) => (
          <li key={r.key} className="grid grid-cols-[8rem_1fr_3.5rem] items-center gap-2 text-sm">
            <span className="truncate">{r.label}</span>
            <span className="h-3 overflow-hidden rounded bg-muted">
              <span
                className="block h-full bg-primary"
                style={{ width: `${Math.min(100, r.pct)}%` }}
              />
            </span>
            <span className="text-right tabular-nums">{r.pct}%</span>
          </li>
        ))}
        {rows.length === 0 && <li className="text-sm text-muted-foreground">Sin datos.</li>}
      </ul>
    </div>
  );
}
