import Link from "next/link";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS, type PaymentMethod } from "@/domain/types";
import { isValidDateStr, todayInClub } from "@/domain/time";
import { formatARS } from "@/lib/format";
import { cn } from "@/lib/utils";
import { getCashSummary } from "@/server/cash";
import { requirePageRole } from "@/server/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ExpensesSection } from "./expenses-section";

export const metadata = { title: "Caja · Organizador de Turnos" };

export default async function CajaPage({
  searchParams,
}: {
  searchParams: Promise<{ desde?: string; hasta?: string }>;
}) {
  const user = await requirePageRole("ADMIN");
  const sp = await searchParams;
  const today = todayInClub();
  const from = sp.desde && isValidDateStr(sp.desde) ? sp.desde : today;
  const to = sp.hasta && isValidDateStr(sp.hasta) && sp.hasta >= from ? sp.hasta : from;
  const c = await getCashSummary(user, { from, to });

  return (
    // minmax(0,1fr): la tabla de movimientos (min 640 px) scrollea dentro de su caja y no ensancha la página.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Caja</h1>
        <Button asChild variant="outline" size="sm">
          <Link href="/caja/general">Caja general →</Link>
        </Button>
      </div>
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
        className="grid grid-cols-2 gap-2 sm:grid-cols-5"
        aria-label="Resumen"
        data-testid="caja-resumen"
      >
        <Big label="Total buffet" value={c.buffet.total} testId="caja-dia-buffet" />
        <Big label="Total canchas" value={c.courts.total} testId="caja-dia-canchas" />
        <Big label="Total efectivo" value={c.byMethod.EFECTIVO ?? 0} testId="caja-dia-efectivo" />
        <Big label="Total MP" value={c.byMethod.MERCADOPAGO ?? 0} testId="caja-dia-mp" />
        <Big label="Total del día" value={c.total} testId="caja-dia-total" strong />
        {(c.byMethod.TRANSFERENCIA ?? 0) > 0 && (
          <Big
            label="Total transferencia"
            value={c.byMethod.TRANSFERENCIA}
            testId="caja-dia-transferencia"
          />
        )}
      </section>

      <h2 className="text-sm font-semibold text-muted-foreground">
        Detalle por rubro y medio de pago
      </h2>
      <section className="grid gap-3 sm:grid-cols-3">
        <Card title="Total general" total={c.total} byMethod={c.byMethod} testId="caja-total" />
        <Card
          title="Canchas (turnos, clases, torneos)"
          total={c.courts.total}
          byMethod={c.courts.byMethod}
          testId="caja-canchas"
        />
        <Card
          title="Buffet"
          total={c.buffet.total}
          byMethod={c.buffet.byMethod}
          testId="caja-buffet"
        />
      </section>

      <ExpensesSection expenses={c.expenses} today={today} />

      <section className="rounded-lg border bg-card">
        <h2 className="border-b p-3 font-semibold">
          Movimientos ({c.movements.length}
          {c.voidedCount ? `, ${c.voidedCount} anulados` : ""})
        </h2>
        {c.movements.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">No hay movimientos en el período.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b text-left text-muted-foreground">
                <tr>
                  <th className="p-2">Fecha</th>
                  <th className="p-2">Rubro</th>
                  <th className="p-2">Concepto</th>
                  <th className="p-2">Medio</th>
                  <th className="p-2">Cargó</th>
                  <th className="p-2 text-right">Monto</th>
                </tr>
              </thead>
              <tbody>
                {c.movements.map((m) => (
                  <tr
                    key={`${m.kind}-${m.id}`}
                    className={cn(
                      "border-b last:border-0",
                      m.voided && "text-muted-foreground line-through",
                    )}
                  >
                    <td className="whitespace-nowrap p-2">
                      {new Date(m.at).toLocaleString("es-AR", {
                        timeZone: "America/Argentina/Buenos_Aires",
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </td>
                    <td className="p-2">{m.kind === "BUFFET" ? "Buffet" : "Canchas"}</td>
                    <td className="p-2">{m.concept}</td>
                    <td className="p-2">{PAYMENT_METHOD_LABELS[m.method as PaymentMethod]}</td>
                    <td className="p-2">{m.userName}</td>
                    <td className="p-2 text-right font-medium">
                      {formatARS(m.amount)} {m.voided && <span className="text-xs">(anulado)</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Big({
  label,
  value,
  testId,
  strong,
}: {
  label: string;
  value: number;
  testId: string;
  strong?: boolean;
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border bg-card p-3",
        strong && "col-span-2 border-primary bg-primary/5 sm:col-span-1",
      )}
    >
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-bold sm:text-xl" data-testid={testId}>
        {formatARS(value)}
      </p>
    </div>
  );
}

function Card({
  title,
  total,
  byMethod,
  testId,
}: {
  title: string;
  total: number;
  byMethod: Record<string, number>;
  testId: string;
}) {
  return (
    <div className="min-w-0 rounded-lg border bg-card p-4">
      <p className="text-sm text-muted-foreground">{title}</p>
      <p className="text-2xl font-bold" data-testid={testId}>
        {formatARS(total)}
      </p>
      <ul className="mt-2 grid gap-0.5 text-sm">
        {PAYMENT_METHODS.map((m) => (
          <li key={m} className="flex justify-between gap-2">
            <span className="text-muted-foreground">{PAYMENT_METHOD_LABELS[m]}</span>
            <span>{formatARS(byMethod[m] ?? 0)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
