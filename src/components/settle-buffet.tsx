"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from "@/domain/types";
import { settleBuffetAction } from "@/app/(app)/buffet/actions";
import { formatARS } from "@/lib/format";
import { useEnabledMethods } from "./methods-context";
import { PaidOnField, warnClosedCash } from "./payment-form";
import { todayInClub } from "@/domain/time";

/** Medio de cobro + botón para cobrar ventas de buffet a cuenta (por ids o todas las de un cliente). */
export function SettleBuffet({
  saleIds,
  clientId,
  label = "Cobrar",
  total,
  onDone,
  size = "sm",
  withDate = false,
}: {
  saleIds?: string[];
  clientId?: string;
  label?: string;
  total?: number;
  onDone?: () => void;
  size?: "sm" | "default";
  /** Cobro de deuda (ficha o búsqueda del cliente): pide la fecha de pago, hoy por defecto. */
  withDate?: boolean;
}) {
  const router = useRouter();
  const methods = useEnabledMethods();
  const [method, setMethod] = useState<string>(methods[0] ?? "EFECTIVO");
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [paidOn, setPaidOn] = useState(todayInClub);
  const methodLabel = PAYMENT_METHOD_LABELS[method as PaymentMethod] ?? method;
  const amount = total !== undefined ? ` ${formatARS(total)}` : "";

  function settle() {
    start(async () => {
      const dated = withDate ? { paidOn } : {};
      const r = await settleBuffetAction(
        clientId ? { clientId, method, ...dated } : { saleIds, method, ...dated },
      );
      setConfirming(false);
      if (r.ok) {
        toast.success(`Cobrado ${formatARS(r.data.total)}.`);
        warnClosedCash(withDate && r.data.cashClosed, paidOn);
        router.refresh();
        onDone?.();
      } else toast.error(r.error);
    });
  }

  // Paso de confirmación: un toque mal dado con el medio equivocado desbalancea el arqueo.
  if (confirming) {
    return (
      <span
        role="group"
        aria-label="Confirmar cobro"
        className="inline-flex flex-wrap items-center gap-2"
      >
        <span className="text-sm font-medium">
          ¿Cobrar{amount} en {methodLabel}
          {withDate && paidOn < todayInClub()
            ? ` con fecha ${paidOn.split("-").reverse().join("/")}`
            : ""}
          ?
        </span>
        <Button
          type="button"
          size={size}
          className="pointer-coarse:h-11"
          disabled={pending}
          autoFocus
          onClick={settle}
        >
          Confirmar
        </Button>
        <Button
          type="button"
          size={size}
          variant="ghost"
          className="pointer-coarse:h-11"
          disabled={pending}
          onClick={() => setConfirming(false)}
        >
          Cancelar
        </Button>
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-end gap-2">
      {withDate && (
        <PaidOnField
          id={`settle-date-${clientId ?? saleIds?.join("-")}`}
          value={paidOn}
          onChange={setPaidOn}
        />
      )}
      <Select
        aria-label="Medio de cobro"
        className="h-9 w-auto pointer-coarse:h-11"
        value={method}
        onChange={(e) => setMethod(e.target.value)}
      >
        {methods.map((m) => (
          <option key={m} value={m}>
            {PAYMENT_METHOD_LABELS[m]}
          </option>
        ))}
      </Select>
      <Button
        type="button"
        size={size}
        className="pointer-coarse:h-11"
        disabled={pending}
        onClick={() => setConfirming(true)}
      >
        {label}
        {amount}
      </Button>
    </span>
  );
}
