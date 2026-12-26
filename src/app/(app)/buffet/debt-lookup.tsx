"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ClientPicker, type PickedClient } from "@/components/client-picker";
import { DebtPayList } from "@/components/debt-pay-list";
import { SettleBuffet } from "@/components/settle-buffet";
import { buildWhatsAppLink } from "@/domain/whatsapp";
import { formatARS } from "@/lib/format";
import { clientDebtAction, type ClientDebtView } from "./actions";

/** Búsqueda de cliente en el buffet: deuda total, detalle y acciones rápidas de cobro. */
export function DebtLookup({ waDeuda, version }: { waDeuda: string; version: string }) {
  const [picked, setPicked] = useState<PickedClient | null>(null);
  const [view, setView] = useState<ClientDebtView | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, startLoad] = useTransition();

  function load(id: string) {
    startLoad(async () => {
      const r = await clientDebtAction(id);
      if (r.ok) setView(r.data);
      else toast.error(r.error);
    });
  }
  const reload = () => picked && load(picked.id);
  // Una venta/cobro nuevo cambia `version` (el servidor re-renderiza): se recarga la deuda mostrada.
  useEffect(() => {
    if (picked) load(picked.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  const buffetItems = view?.owing.filter((i) => i.category === "BUFFET") ?? [];
  const wa =
    view && view.debt > 0
      ? buildWhatsAppLink(view.phone, waDeuda, { cliente: view.name, monto: formatARS(view.debt) })
      : null;

  return (
    <section className="grid gap-3 rounded-lg border bg-card p-4" aria-label="Buscar cliente">
      <h2 className="font-semibold">Buscar cliente</h2>
      <ClientPicker
        id="bf-lookup"
        label="Buscar cliente"
        value={picked}
        onChange={(c) => {
          setPicked(c);
          setView(null);
          setOpen(false);
          if (c) load(c.id);
        }}
      />
      {picked && !view && loading && (
        <p className="text-sm text-muted-foreground">Cargando deuda…</p>
      )}
      {view && (
        <div className="grid gap-3" data-testid="lookup-result">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{view.name}</span>
            <Badge variant={view.debt > 0 ? "destructive" : "success"} data-testid="lookup-debt">
              {view.debt > 0 ? `Debe ${formatARS(view.debt)}` : "Sin deuda"}
            </Badge>
          </div>
          {view.owing.length > 0 && (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                {open ? "Ocultar detalle" : "Ver qué debe"}
              </Button>
              {open && (
                <div className="mt-2">
                  <DebtPayList items={view.owing} onDone={reload} />
                </div>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {buffetItems.length > 0 && (
              <SettleBuffet
                clientId={view.id}
                label="Cobrar buffet pendiente"
                total={view.breakdown.BUFFET}
                size="default"
                withDate
                onDone={reload}
              />
            )}
            {wa && (
              <Button asChild variant="outline">
                <a href={wa} target="_blank" rel="noreferrer">
                  Recordar deuda por WhatsApp
                </a>
              </Button>
            )}
            <Button asChild variant="ghost">
              <Link href={`/clientes/${view.id}`}>Ver ficha</Link>
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
