"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS, type PaymentMethod } from "@/domain/types";
import { parseARS } from "@/lib/format";
import { setCashCloseAction } from "../actions";

interface Props {
  date: string;
  auto: Record<PaymentMethod, number>;
  real: Record<PaymentMethod, number | null>;
  notes: string | null;
}

const FIELD = {
  EFECTIVO: "realEfectivo",
  TRANSFERENCIA: "realTransferencia",
  MERCADOPAGO: "realMercadoPago",
} as const;

/** Cierre real del día: lo que se deja vacío queda con el valor automático del sistema. */
export function DayCloseForm({ date, auto, real, notes }: Props) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [vals, setVals] = useState<Record<PaymentMethod, string>>({
    EFECTIVO: real.EFECTIVO?.toString() ?? "",
    TRANSFERENCIA: real.TRANSFERENCIA?.toString() ?? "",
    MERCADOPAGO: real.MERCADOPAGO?.toString() ?? "",
  });
  const [note, setNote] = useState(notes ?? "");

  const submit = () => {
    const payload: Record<string, unknown> = { date, notes: note };
    for (const m of PAYMENT_METHODS) {
      const text = vals[m].trim();
      if (text === "") payload[FIELD[m]] = null;
      else {
        const n = parseARS(text);
        if (n === null) return void toast.error(`${PAYMENT_METHOD_LABELS[m]}: monto inválido.`);
        payload[FIELD[m]] = n;
      }
    }
    start(async () => {
      const r = await setCashCloseAction(payload);
      if (r.ok) {
        toast.success("Cierre guardado.");
        router.refresh();
      } else toast.error(r.error);
    });
  };

  return (
    <form
      className="grid gap-3 p-3"
      aria-label={`Cierre real del ${date}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        {PAYMENT_METHODS.map((m) => (
          <div key={m} className="grid gap-1.5">
            <Label htmlFor={`real-${date}-${m}`}>{PAYMENT_METHOD_LABELS[m]} real</Label>
            <Input
              id={`real-${date}-${m}`}
              inputMode="numeric"
              placeholder={`Automático: ${auto[m]}`}
              value={vals[m]}
              onChange={(e) => setVals({ ...vals, [m]: e.target.value })}
            />
          </div>
        ))}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`note-${date}`}>Nota (opcional)</Label>
        <Input
          id={`note-${date}`}
          value={note}
          maxLength={300}
          placeholder="ej. faltaron $200 en el cajón"
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Dejá vacío el medio que no querés corregir: se mantiene lo que suma el sistema.
      </p>
      <Button type="submit" disabled={pending} className="w-fit">
        Guardar cierre
      </Button>
    </form>
  );
}
