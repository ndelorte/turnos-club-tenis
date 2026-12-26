import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DebtPayList } from "@/components/debt-pay-list";
import { SettleBuffet } from "@/components/settle-buffet";
import { clubDateOf, formatDateShort } from "@/domain/time";
import { buildWhatsAppLink } from "@/domain/whatsapp";
import { DEBT_CATEGORY_LABELS } from "@/lib/debt-labels";
import { formatARS } from "@/lib/format";
import { listPendingSales } from "@/server/buffet";
import { db } from "@/server/db";
import { clientBalance } from "@/server/payments";
import { getSettings } from "@/server/settings";
import { requirePageUser } from "@/server/session";
import { ClientDialog } from "../client-form";
import { ClientHistory } from "./client-history";
import { DeleteClientButton } from "./delete-client";

export default async function ClientePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePageUser();
  const client = await db.client.findUnique({ where: { id } });
  if (!client) notFound();
  const [bal, pendingSales, settings] = await Promise.all([
    clientBalance(user, id),
    listPendingSales(user, id),
    getSettings(),
  ]);
  const wa = buildWhatsAppLink(client.phone, "Hola {cliente}!", { cliente: client.name });
  const waDeuda =
    bal.debt > 0
      ? buildWhatsAppLink(client.phone, settings.wa_deuda, {
          cliente: client.name,
          monto: formatARS(bal.debt),
        })
      : null;

  return (
    <div className="grid gap-4">
      <Button asChild variant="ghost" size="sm" className="w-fit">
        <Link href="/clientes">← Clientes</Link>
      </Button>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold">
            {client.name} {client.isMember && <Badge variant="secondary">Socio</Badge>}{" "}
            {client.isCoach && <Badge>Profe</Badge>}
          </h1>
          <p className="text-sm text-muted-foreground">{client.phone ?? "Sin teléfono"}</p>
          {client.notes && <p className="mt-1 text-sm">{client.notes}</p>}
        </div>
        <div className="flex gap-2">
          {waDeuda && (
            <Button asChild variant="outline">
              <a href={waDeuda} target="_blank" rel="noreferrer">
                Recordar deuda
              </a>
            </Button>
          )}
          {wa && (
            <Button asChild variant="outline">
              <a href={wa} target="_blank" rel="noreferrer">
                WhatsApp
              </a>
            </Button>
          )}
          <ClientDialog
            title="Editar cliente"
            initial={{
              id: client.id,
              name: client.name,
              phone: client.phone,
              isMember: client.isMember,
              notes: client.notes,
              active: client.active,
            }}
            trigger={<Button variant="outline">Editar</Button>}
          />
          {!client.isCoach && <DeleteClientButton id={client.id} name={client.name} />}
        </div>
      </header>

      <section className="grid gap-3 sm:grid-cols-3" aria-label="Saldos">
        <Stat
          label="Deuda"
          value={formatARS(bal.debt)}
          tone={bal.debt > 0 ? "danger" : "ok"}
          testId="debt"
        />
        <Stat label="Próximos 7 días sin pagar" value={formatARS(bal.upcoming)} testId="upcoming" />
        <Stat
          label="Saldo a favor"
          value={formatARS(bal.credit)}
          tone={bal.credit > 0 ? "ok" : undefined}
          testId="credit"
        />
      </section>

      {bal.debt > 0 && (
        <section
          className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg border bg-card p-3 text-sm"
          aria-label="Deuda por categoría"
          data-testid="debt-breakdown"
        >
          {(Object.keys(DEBT_CATEGORY_LABELS) as (keyof typeof DEBT_CATEGORY_LABELS)[]).map((k) => (
            <span key={k}>
              <span className="text-muted-foreground">{DEBT_CATEGORY_LABELS[k]}: </span>
              <span
                className={bal.breakdown[k] > 0 ? "font-semibold text-destructive" : ""}
                data-testid={`debt-${k.toLowerCase()}`}
              >
                {formatARS(bal.breakdown[k])}
              </span>
            </span>
          ))}
        </section>
      )}

      {bal.items.some((i) => i.owed > 0 && i.pay && i.category !== "BUFFET") && (
        <section className="grid gap-2" aria-label="Cobrar deuda">
          <h2 className="font-semibold">Cobrar deuda</h2>
          <DebtPayList
            items={bal.items
              .filter((i) => i.owed > 0 && i.pay && i.category !== "BUFFET")
              .map((i) => ({
                key: `${i.category}-${i.bookingId}`,
                category: i.category,
                type: i.type,
                date: i.date,
                startMin: i.startMin,
                owed: i.owed,
                paid: i.paid,
                pay: i.pay,
              }))}
          />
        </section>
      )}

      {pendingSales.length > 0 && (
        <section className="rounded-lg border bg-card" aria-label="Buffet a cuenta pendiente">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
            <h2 className="font-semibold">Buffet a cuenta pendiente ({pendingSales.length})</h2>
            <SettleBuffet
              clientId={client.id}
              label="Cobrar todo"
              total={pendingSales.reduce((a, s) => a + s.total, 0)}
              withDate
            />
          </div>
          <ul className="divide-y text-sm">
            {pendingSales.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <span>
                  {formatDateShort(clubDateOf(new Date(s.createdAt)))} · {s.quantity} × {s.item} ·{" "}
                  {formatARS(s.total)}
                </span>
                <SettleBuffet saleIds={[s.id]} label="Cobrar" withDate />
              </li>
            ))}
          </ul>
        </section>
      )}

      <ClientHistory items={bal.items.map((i) => ({ ...i, key: `${i.bookingId}-${i.type}` }))} />
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
  testId,
}: {
  label: string;
  value: string;
  tone?: "danger" | "ok";
  testId: string;
}) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p
        data-testid={testId}
        className={`text-2xl font-bold ${tone === "danger" ? "text-destructive" : tone === "ok" ? "text-emerald-700" : ""}`}
      >
        {value}
      </p>
    </div>
  );
}
