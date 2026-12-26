"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { PAYMENT_METHOD_LABELS } from "@/domain/types";
import { splitEven } from "@/domain/payments";
import { formatDateShort, todayInClub } from "@/domain/time";
import { useEnabledMethods } from "./methods-context";
import { formatARS, parseARS } from "@/lib/format";
import { registerPaymentAction, registerPaymentsAction } from "@/app/(app)/payments-actions";

type Target = {
  bookingId?: string;
  participantId?: string;
  tournamentEntryId?: string;
  seriesId?: string;
  clientId?: string;
  period?: string;
};

/**
 * Formulario de cobro: `target` fija a qué se imputa (turno, alumno o inscripción). El cobro de un
 * alquiler (turno) lleva 4 renglones de monto + medio, uno por jugador; la localía de un equipo
 * (`players`), un renglón por jugadora (6 o 4) para cobrarla en partes; el resto, el formulario simple.
 */
export function PaymentForm(props: {
  target: Target;
  remaining: number;
  /** Turnos: lo ya pagado, para mostrar el tiempo extra (el monto cargado es el nuevo total). */
  paid?: number;
  label?: string;
  onDone?: () => void;
  /** Cobro de deuda (ficha o búsqueda del cliente): pide la fecha de pago, hoy por defecto. */
  withDate?: boolean;
  /** Localía de un equipo: cantidad de jugadoras (un pago por cada una). */
  players?: number | null;
}) {
  const { players, ...rest } = props;
  if (props.target.bookingId) return <MultiPaymentForm {...rest} rowCount={RENTAL_ROWS} rental />;
  if (players && players > 1 && props.target.tournamentEntryId && props.remaining > 0)
    return <MultiPaymentForm {...rest} rowCount={Math.min(players, MAX_ROWS)} />;
  return <SimplePaymentForm {...rest} />;
}

const RENTAL_ROWS = 4;
/** Mismo tope que el servidor (`MAX_PAYMENT_PARTS`). */
const MAX_ROWS = 6;

/**
 * Cobro en varios montos, cada uno con su medio (el 1.º obligatorio, el resto opcionales).
 * - Alquiler (`rental`): 4 renglones; cargar más que el saldo es tiempo extra.
 * - Localía: un renglón por jugadora; se puede cobrar sólo una parte y el resto queda debiendo.
 */
function MultiPaymentForm({
  target,
  remaining,
  paid = 0,
  label = "Registrar pago",
  onDone,
  withDate = false,
  rowCount,
  rental = false,
}: {
  target: Target;
  remaining: number;
  paid?: number;
  label?: string;
  onDone?: () => void;
  withDate?: boolean;
  rowCount: number;
  rental?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const methods = useEnabledMethods();
  const first = remaining > 0 ? String(remaining) : "";
  const blank = () =>
    Array.from({ length: rowCount }, (_, i) => ({
      amount: rental && i === 0 ? first : "",
      method: "EFECTIVO" as string,
    }));
  const [rows, setRows] = useState(blank);
  // Si el saldo cambia (p. ej. se editó el precio del turno), el primer monto se recalcula: uno viejo
  // se tomaría como tiempo extra y subiría el precio de más.
  const [seenRemaining, setSeenRemaining] = useState(remaining);
  if (seenRemaining !== remaining) {
    setSeenRemaining(remaining);
    setRows(blank());
  }
  const [notes, setNotes] = useState("");
  const [paidOn, setPaidOn] = useState(todayInClub);
  const dated = withDate ? { paidOn } : {};
  const setRow = (i: number, p: Partial<{ amount: string; method: string }>) =>
    setRows((all) => all.map((r, j) => (j === i ? { ...r, ...p } : r)));

  const parts = rows
    .map((r) => ({ amount: parseARS(r.amount) ?? 0, method: r.method }))
    .filter((r) => r.amount > 0);
  const total = parts.reduce((a, r) => a + r.amount, 0);
  // Cargar más que el saldo = tiempo extra: lo cargado es el NUEVO TOTAL del turno y se cobra la
  // diferencia con lo ya pagado (con pagos previos, un solo monto).
  const over = total > Math.max(0, remaining);
  const extra = rental && over;
  const price = paid + remaining;
  const extraError = !over
    ? null
    : !rental
      ? `La suma (${formatARS(total)}) supera el saldo (${formatARS(remaining)}).`
      : paid > 0 && parts.length > 1
        ? `Ya hay ${formatARS(paid)} pagados: para tiempo extra cargá un solo monto con el nuevo total.`
        : total <= paid
          ? `El nuevo total tiene que ser mayor a lo ya pagado (${formatARS(paid)}).`
          : null;
  const id = target.bookingId ?? target.tournamentEntryId!;
  const what = rental ? "Jugador" : "Pago";

  return (
    <form
      className="grid gap-3 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r =
            parts.length > 1
              ? await registerPaymentsAction({
                  ...target,
                  parts,
                  notes: notes || null,
                  ...dated,
                  extra: extra || undefined,
                })
              : await registerPaymentAction({
                  ...target,
                  amount: parts[0]?.amount ?? 0,
                  method: parts[0]?.method ?? rows[0].method,
                  notes: notes || null,
                  ...dated,
                  extra: extra || undefined,
                });
          if (r.ok) {
            toast.success(parts.length > 1 ? "Pagos registrados." : "Pago registrado.");
            warnClosedCash(withDate && r.data.cashClosed, paidOn);
            setPaidOn(todayInClub());
            setNotes("");
            setRows(blank());
            router.refresh();
            onDone?.();
          } else toast.error(r.error);
        });
      }}
    >
      <p className="text-sm font-semibold">
        {label}{" "}
        <span className="font-normal text-muted-foreground">
          {remaining > 0
            ? `(saldo ${formatARS(remaining)})`
            : "(al día · para tiempo extra cargá el nuevo total)"}
        </span>
      </p>
      {!rental && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">
            Un pago por jugadora; podés cobrar sólo algunas y el resto queda debiendo.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              setRows((all) =>
                splitEven(remaining, rowCount).map((a, i) => ({
                  ...all[i],
                  amount: String(a),
                })),
              )
            }
          >
            Dividir en {rowCount} ({formatARS(Math.floor(remaining / rowCount))} c/u)
          </Button>
        </div>
      )}
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-2 gap-2">
          <div className="grid gap-1.5">
            {i === 0 && rental ? (
              <Label htmlFor={`pay-amount-${id}`}>Monto</Label>
            ) : (
              <span className="text-xs text-muted-foreground">
                {what} {i + 1}
                {rental ? " (opcional)" : ""}
              </span>
            )}
            <Input
              id={i === 0 ? `pay-amount-${id}` : undefined}
              aria-label={
                i === 0 && rental
                  ? undefined
                  : rental
                    ? `Monto ${i + 1} (opcional)`
                    : `Monto del pago ${i + 1}`
              }
              inputMode="numeric"
              value={r.amount}
              onChange={(e) => setRow(i, { amount: e.target.value })}
              required={rental && i === 0}
            />
          </div>
          <div className="grid gap-1.5">
            {i === 0 ? (
              <Label htmlFor={`pay-method-${id}`}>Medio</Label>
            ) : (
              <span className="text-xs text-transparent" aria-hidden>
                Medio
              </span>
            )}
            <Select
              id={i === 0 ? `pay-method-${id}` : undefined}
              aria-label={i === 0 ? undefined : `Medio ${i + 1}`}
              value={r.method}
              onChange={(e) => setRow(i, { method: e.target.value })}
            >
              {methods.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </Select>
          </div>
        </div>
      ))}
      {(parts.length > 1 || !rental) && !over && (
        <p className="text-sm text-muted-foreground" data-testid="pay-total">
          Total {formatARS(total)} · queda {formatARS(Math.max(0, remaining - total))}
        </p>
      )}
      {extra && (
        <p
          className={
            extraError
              ? "text-sm font-medium text-destructive"
              : "text-sm font-medium text-amber-800"
          }
          role="status"
        >
          {extraError ??
            `Tiempo extra: el precio del turno pasa de ${formatARS(price)} a ${formatARS(total)}` +
              (paid > 0
                ? ` y se cobran ${formatARS(total - paid)} (ya pagó ${formatARS(paid)}).`
                : ".")}
        </p>
      )}
      {withDate && <PaidOnField id={`pay-date-${id}`} value={paidOn} onChange={setPaidOn} />}
      <Input
        placeholder="Notas (opcional)"
        aria-label="Notas del pago"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      <Button type="submit" disabled={pending || !!extraError || parts.length === 0}>
        Cobrar
      </Button>
    </form>
  );
}

function SimplePaymentForm({
  target,
  remaining,
  label = "Registrar pago",
  onDone,
  withDate = false,
}: {
  target: {
    bookingId?: string;
    participantId?: string;
    tournamentEntryId?: string;
    seriesId?: string;
    clientId?: string;
    period?: string;
  };
  remaining: number;
  label?: string;
  onDone?: () => void;
  withDate?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const methods = useEnabledMethods();
  // Turno ya pagado: el formulario sigue disponible para cobrar tiempo extra (monto vacío).
  const [amount, setAmount] = useState(remaining > 0 ? String(remaining) : "");
  const [method2, setMethod2] = useState<string>("");
  const [amount2, setAmount2] = useState("");
  // Si el saldo cambia (p. ej. se editó el precio del turno), el monto se recalcula: un monto viejo
  // se tomaría como tiempo extra y subiría el precio de más.
  const [seenRemaining, setSeenRemaining] = useState(remaining);
  if (seenRemaining !== remaining) {
    setSeenRemaining(remaining);
    setAmount(remaining > 0 ? String(remaining) : "");
    setAmount2("");
    setMethod2("");
  }
  const [method, setMethod] = useState<string>("EFECTIVO");
  const [notes, setNotes] = useState("");
  const [paidOn, setPaidOn] = useState(todayInClub);
  const dated = withDate ? { paidOn } : {};
  // Segundo medio opcional: permite pagar una parte en efectivo y otra en Mercado Pago de una vez.
  if (remaining <= 0 && !target.bookingId) return null;
  const second = method2 && (parseARS(amount2) ?? 0) > 0 ? parseARS(amount2)! : 0;
  const total = (parseARS(amount) ?? 0) + second;
  // Cobrar de más en un turno = tiempo extra: el precio del turno sube hasta lo cobrado.
  const extra = !!target.bookingId && total > Math.max(0, remaining);

  return (
    <form
      className="grid gap-3 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = second
            ? await registerPaymentsAction({
                ...target,
                parts: [
                  { amount: parseARS(amount) ?? 0, method },
                  { amount: second, method: method2 },
                ],
                notes: notes || null,
                ...dated,
                extra: extra || undefined,
              })
            : await registerPaymentAction({
                ...target,
                amount: parseARS(amount) ?? 0,
                method,
                notes: notes || null,
                ...dated,
                extra: extra || undefined,
              });
          if (r.ok) {
            toast.success(second ? "Pagos registrados." : "Pago registrado.");
            warnClosedCash(withDate && r.data.cashClosed, paidOn);
            setPaidOn(todayInClub());
            setNotes("");
            setMethod2("");
            setAmount2("");
            router.refresh();
            onDone?.();
          } else toast.error(r.error);
        });
      }}
    >
      <p className="text-sm font-semibold">
        {label}{" "}
        <span className="font-normal text-muted-foreground">
          {remaining > 0 ? `(saldo ${formatARS(remaining)})` : "(al día · cobrar tiempo extra)"}
        </span>
      </p>
      <div className="grid grid-cols-2 gap-2">
        <div className="grid gap-1.5">
          <Label
            htmlFor={`pay-amount-${target.participantId ?? target.bookingId ?? target.tournamentEntryId ?? `${target.seriesId}-${target.clientId}-${target.period}`}`}
          >
            Monto
          </Label>
          <Input
            id={`pay-amount-${target.participantId ?? target.bookingId ?? target.tournamentEntryId ?? `${target.seriesId}-${target.clientId}-${target.period}`}`}
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
          />
        </div>
        <div className="grid gap-1.5">
          <Label
            htmlFor={`pay-method-${target.participantId ?? target.bookingId ?? target.tournamentEntryId ?? `${target.seriesId}-${target.clientId}-${target.period}`}`}
          >
            Medio
          </Label>
          <Select
            id={`pay-method-${target.participantId ?? target.bookingId ?? target.tournamentEntryId ?? `${target.seriesId}-${target.clientId}-${target.period}`}`}
            value={method}
            onChange={(e) => setMethod(e.target.value)}
          >
            {methods.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_METHOD_LABELS[m]}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {methods.length > 1 && (
        <div className="grid grid-cols-2 gap-2">
          <div className="grid gap-1.5">
            <Label>Y además en (opcional)</Label>
            <Select
              aria-label="Segundo medio de pago"
              value={method2}
              onChange={(e) => setMethod2(e.target.value)}
            >
              <option value="">—</option>
              {methods
                .filter((m) => m !== method)
                .map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>Monto</Label>
            <Input
              aria-label="Monto del segundo medio"
              inputMode="numeric"
              value={amount2}
              disabled={!method2}
              onChange={(e) => setAmount2(e.target.value)}
            />
          </div>
        </div>
      )}
      {extra && (
        <p className="text-sm font-medium text-amber-800" role="status">
          Supera el saldo en {formatARS(total - Math.max(0, remaining))}: se registra como tiempo
          extra y el precio del turno sube en ese monto.
        </p>
      )}
      {second > 0 && !extra && (
        <p
          className={
            total > remaining ? "text-sm text-destructive" : "text-sm text-muted-foreground"
          }
        >
          Total {formatARS(total)} · queda {formatARS(Math.max(0, remaining - total))}
        </p>
      )}
      {withDate && (
        <PaidOnField
          id={`pay-date-${target.participantId ?? target.bookingId ?? target.tournamentEntryId ?? `${target.seriesId}-${target.clientId}-${target.period}`}`}
          value={paidOn}
          onChange={setPaidOn}
        />
      )}
      <Input
        placeholder="Notas (opcional)"
        aria-label="Notas del pago"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      <Button type="submit" disabled={pending}>
        Cobrar
      </Button>
    </form>
  );
}

/** Aviso tras cobrar en un día pasado con la caja ya cerrada: el cierre queda desfasado. */
export function warnClosedCash(closed: boolean, paidOn: string) {
  if (closed)
    toast.warning(
      `La caja del ${formatDateShort(paidOn)} ya estaba cerrada: este pago la modifica, revisá el cierre.`,
    );
}

/** «Fecha de pago»: hoy por defecto; no admite fechas futuras. */
export function PaidOnField({
  value,
  onChange,
  id = "pay-date",
}: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
}) {
  const today = todayInClub();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Fecha de pago</Label>
      <Input
        id={id}
        type="date"
        max={today}
        value={value}
        onChange={(e) => onChange(e.target.value || today)}
      />
      {value < today && (
        <p className="text-xs text-muted-foreground">
          Entra en la caja del {formatDateShort(value)}.
        </p>
      )}
    </div>
  );
}
