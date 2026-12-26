import Link from "next/link";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS } from "@/domain/types";
import { formatDateShort, isValidDateStr, todayInClub } from "@/domain/time";
import { formatARS } from "@/lib/format";
import { cn } from "@/lib/utils";
import { getGeneralCash } from "@/server/cash";
import { requirePageRole } from "@/server/session";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DayCloseForm } from "./day-close-form";

export const metadata = { title: "Caja general · Organizador de Turnos" };

const signed = (n: number) => (n > 0 ? `+${formatARS(n)}` : formatARS(n));

export default async function CajaGeneralPage({
  searchParams,
}: {
  searchParams: Promise<{ desde?: string; hasta?: string }>;
}) {
  const user = await requirePageRole("ADMIN");
  const sp = await searchParams;
  const today = todayInClub();
  const from = sp.desde && isValidDateStr(sp.desde) ? sp.desde : `${today.slice(0, 8)}01`;
  const to = sp.hasta && isValidDateStr(sp.hasta) && sp.hasta >= from ? sp.hasta : today;
  const g = await getGeneralCash(user, { from, to });
  // Lo más reciente primero; los días sin movimiento ni cierre no ocupan lugar.
  const days = [...g.days]
    .reverse()
    .filter(
      (d) =>
        d.autoTotal !== 0 ||
        d.notes !== null ||
        PAYMENT_METHODS.some((m) => d.real[m] !== null) ||
        d.date === today,
    );

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Caja general</h1>
        <Button asChild variant="outline" size="sm">
          <Link href="/caja">← Caja del día</Link>
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Cada día suma solo lo cobrado (turnos, clases, torneos y buffet). Si al cerrar contaste otra
        cosa, cargá el valor real: ese reemplaza al automático. Lo que no corrijas queda como está.
      </p>
      <form className="flex flex-wrap items-end gap-3" method="get">
        <div className="grid gap-1.5">
          <Label htmlFor="desde">Desde</Label>
          <Input id="desde" name="desde" type="date" defaultValue={from} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="hasta">Hasta</Label>
          <Input id="hasta" name="hasta" type="date" defaultValue={to} />
        </div>
        <Button type="submit">Ver</Button>
      </form>

      <section
        className="grid gap-2 sm:grid-cols-4"
        aria-label="Resumen"
        data-testid="general-resumen"
      >
        {PAYMENT_METHODS.map((m) => (
          <div key={m} className="rounded-lg border bg-card p-3">
            <p className="text-xs text-muted-foreground">{PAYMENT_METHOD_LABELS[m]}</p>
            <p className="text-xl font-bold" data-testid={`general-${m.toLowerCase()}`}>
              {formatARS(g.effective[m])}
            </p>
          </div>
        ))}
        <div className="rounded-lg border border-primary bg-primary/5 p-3">
          <p className="text-xs text-muted-foreground">Total en caja</p>
          <p className="text-xl font-bold" data-testid="general-total">
            {formatARS(g.effectiveTotal)}
          </p>
          {g.difference !== 0 && (
            <p className="text-xs text-muted-foreground">
              Sistema: {formatARS(g.autoTotal)} · diferencia {signed(g.difference)}
            </p>
          )}
        </div>
      </section>

      <section className="rounded-lg border bg-card">
        <h2 className="border-b p-3 font-semibold">Por día</h2>
        {days.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">No hay movimientos en el período.</p>
        ) : (
          <ul className="divide-y">
            {days.map((d) => {
              const corrected = PAYMENT_METHODS.some((m) => d.real[m] !== null);
              return (
                <li key={d.date} data-testid={`general-dia-${d.date}`}>
                  <details>
                    <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 p-3 pointer-coarse:min-h-11">
                      <span className="font-medium">{formatDateShort(d.date)}</span>
                      <span className="flex flex-wrap items-center gap-2 text-sm">
                        {corrected && <Badge variant="warning">Corregido</Badge>}
                        {corrected && d.difference !== 0 && (
                          <span
                            className={cn(
                              "text-xs",
                              d.difference < 0 ? "text-destructive" : "text-muted-foreground",
                            )}
                          >
                            {signed(d.difference)}
                          </span>
                        )}
                        <span className="font-semibold">{formatARS(d.effectiveTotal)}</span>
                      </span>
                    </summary>
                    <div className="border-t bg-muted/30">
                      <table className="w-full text-sm">
                        <thead className="text-left text-muted-foreground">
                          <tr>
                            <th className="p-2">Medio</th>
                            <th className="p-2 text-right">Sistema</th>
                            <th className="p-2 text-right">Real</th>
                            <th className="p-2 text-right">Vale</th>
                          </tr>
                        </thead>
                        <tbody>
                          {PAYMENT_METHODS.map((m) => (
                            <tr key={m}>
                              <td className="p-2">{PAYMENT_METHOD_LABELS[m]}</td>
                              <td className="p-2 text-right">{formatARS(d.auto[m])}</td>
                              <td className="p-2 text-right">
                                {d.real[m] === null ? "—" : formatARS(d.real[m])}
                              </td>
                              <td className="p-2 text-right font-medium">
                                {formatARS(d.effective[m])}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {d.notes && (
                        <p className="px-3 pb-2 text-sm text-muted-foreground">Nota: {d.notes}</p>
                      )}
                      {d.updatedBy && (
                        <p className="px-3 pb-2 text-xs text-muted-foreground">
                          Cierre cargado por {d.updatedBy}
                        </p>
                      )}
                      <DayCloseForm date={d.date} auto={d.auto} real={d.real} notes={d.notes} />
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
