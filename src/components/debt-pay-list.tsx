"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatDateShort, minToHHmm } from "@/domain/time";
import { DEBT_CATEGORY_LABELS, balanceItemLabel } from "@/lib/debt-labels";
import { formatARS } from "@/lib/format";
import type { DebtCategory, PayTarget } from "@/server/payments";
import { PaymentForm } from "./payment-form";
import { SettleBuffet } from "./settle-buffet";

export interface DebtPayItem {
  key: string;
  category: DebtCategory;
  type: string;
  date: string;
  startMin: number;
  owed: number;
  paid: number;
  pay: PayTarget | null;
}

/**
 * Lo que debe un cliente, con «Cobrar» en cada deuda (turno, clase, cuota, inscripción o buffet a
 * cuenta). El cobro pide la fecha de pago (hoy por defecto) y entra en la caja de ese día.
 */
export function DebtPayList({ items, onDone }: { items: DebtPayItem[]; onDone?: () => void }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const done = () => {
    setOpenKey(null);
    onDone?.();
  };
  return (
    <ul className="divide-y rounded-md border text-sm" aria-label="Detalle de deuda">
      {items.map((i) => {
        const open = openKey === i.key;
        const pay = i.pay;
        return (
          <li key={i.key} className="grid gap-2 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="text-muted-foreground">{DEBT_CATEGORY_LABELS[i.category]} · </span>
                {formatDateShort(i.date)}
                {i.startMin > 0 && ` ${minToHHmm(i.startMin)}`} · {balanceItemLabel(i.type)}
              </span>
              <span className="flex items-center gap-2">
                <span className="font-semibold">{formatARS(i.owed)}</span>
                {pay && (
                  <Button
                    type="button"
                    size="sm"
                    variant={open ? "outline" : "secondary"}
                    aria-expanded={open}
                    onClick={() => setOpenKey(open ? null : i.key)}
                  >
                    {open ? "Cerrar" : "Cobrar"}
                  </Button>
                )}
              </span>
            </div>
            {open &&
              pay &&
              ("saleId" in pay ? (
                <SettleBuffet
                  saleIds={[pay.saleId]}
                  total={i.owed}
                  label="Cobrar"
                  withDate
                  onDone={done}
                />
              ) : (
                <PaymentForm
                  target={pay}
                  remaining={i.owed}
                  paid={"bookingId" in pay ? i.paid : undefined}
                  label={`Cobrar ${balanceItemLabel(i.type)}`}
                  withDate
                  onDone={done}
                />
              ))}
          </li>
        );
      })}
    </ul>
  );
}
