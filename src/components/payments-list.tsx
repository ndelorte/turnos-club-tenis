"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PAYMENT_METHOD_LABELS, type PaymentMethod, type Role } from "@/domain/types";
import { formatARS } from "@/lib/format";
import { isWaiver } from "@/domain/payments";
import { cn } from "@/lib/utils";
import { voidPaymentAction } from "@/app/(app)/payments-actions";

export interface PaymentRow {
  id: string;
  amount: number;
  method: string;
  voided: boolean;
  paidAt: string;
  notes: string | null;
  participantName?: string | null;
}

/** Pagos registrados; cualquier rol puede anularlos (nunca se borran, queda en auditoría). */
export function PaymentsList({ payments }: { payments: PaymentRow[]; role?: Role }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (payments.length === 0)
    return <p className="text-sm text-muted-foreground">Sin pagos registrados.</p>;
  return (
    <ul className="divide-y rounded-md border text-sm" aria-label="Pagos">
      {payments.map((p) => (
        <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2">
          <span className={cn(p.voided && "text-muted-foreground line-through")}>
            {isWaiver(p)
              ? "Bonificada · $ 0"
              : `${formatARS(p.amount)} · ${PAYMENT_METHOD_LABELS[p.method as PaymentMethod] ?? p.method}`}
            {p.participantName ? ` · ${p.participantName}` : ""}
            <span className="ml-2 text-xs text-muted-foreground">
              {new Date(p.paidAt).toLocaleString("es-AR", {
                timeZone: "America/Argentina/Buenos_Aires",
                dateStyle: "short",
                timeStyle: "short",
              })}
            </span>
            {p.voided && (
              <span className="ml-2 text-xs font-semibold text-destructive no-underline">
                ANULADO
              </span>
            )}
          </span>
          {!p.voided && (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                const reason = window.prompt("Motivo de la anulación (opcional):");
                if (reason === null) return;
                start(async () => {
                  const r = await voidPaymentAction(p.id, reason || undefined);
                  if (r.ok) {
                    toast.success("Pago anulado.");
                    router.refresh();
                  } else toast.error(r.error);
                });
              }}
            >
              Anular
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
