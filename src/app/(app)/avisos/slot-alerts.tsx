"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { WEEKDAY_SHORT, minToHHmm } from "@/domain/time";
import { cn } from "@/lib/utils";
import { createSlotAlertAction, deleteSlotAlertAction } from "./actions";

export interface SlotAlertView {
  id: string;
  weekdays: number[];
  startMin: number;
  endMin: number;
}

// Lunes primero, como se lee la semana en el club.
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

function daysLabel(days: number[]) {
  if (days.length === 7) return "Todos los días";
  return WEEK_ORDER.filter((d) => days.includes(d))
    .map((d) => WEEKDAY_SHORT[d])
    .join(", ");
}

export function SlotAlerts({
  alerts,
  openMin,
  closeMin,
  max,
}: {
  alerts: SlotAlertView[];
  openMin: number;
  closeMin: number;
  max: number;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [days, setDays] = useState<number[]>([]);
  const [from, setFrom] = useState(String(Math.max(openMin, 19 * 60)));
  const [to, setTo] = useState(String(Math.min(closeMin, 21 * 60)));
  const times: number[] = [];
  for (let m = openMin; m <= closeMin; m += 30) times.push(m);
  const toggle = (d: number) =>
    setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]));

  return (
    <section className="grid gap-3 rounded-lg border bg-card p-4" aria-labelledby="alerts-title">
      <div className="grid gap-1">
        <h2 id="alerts-title" className="font-semibold">
          Alertas de lugar libre
        </h2>
        <p className="text-sm text-muted-foreground">
          Te avisamos cuando una cancelación deja al menos una cancha libre en cada media hora de la
          franja, sin importar cuál. Cambiar un turno de cancha no avisa.
        </p>
      </div>

      {alerts.length > 0 && (
        <ul className="grid gap-2" aria-label="Mis alertas">
          {alerts.map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm"
            >
              <span>
                <span className="font-medium">{daysLabel(a.weekdays)}</span> ·{" "}
                {minToHHmm(a.startMin)} a {minToHHmm(a.endMin)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={pending}
                aria-label={`Borrar alerta ${daysLabel(a.weekdays)} ${minToHHmm(a.startMin)} a ${minToHHmm(a.endMin)}`}
                onClick={() =>
                  start(async () => {
                    const r = await deleteSlotAlertAction(a.id);
                    if (!r.ok) return void toast.error(r.error);
                    toast.success("Alerta borrada.");
                    router.refresh();
                  })
                }
              >
                Borrar
              </Button>
            </li>
          ))}
        </ul>
      )}

      {alerts.length < max ? (
        <form
          className="grid gap-3"
          aria-label="Nueva alerta"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await createSlotAlertAction({
                weekdays: days,
                startMin: Number(from),
                endMin: Number(to),
              });
              if (!r.ok) return void toast.error(r.error);
              toast.success("Alerta guardada.");
              setDays([]);
              router.refresh();
            });
          }}
        >
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-sm font-medium">Días</legend>
            <div className="flex flex-wrap gap-2">
              {WEEK_ORDER.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={days.includes(d)}
                  onClick={() => toggle(d)}
                  className={cn(
                    "h-11 min-w-12 rounded-md border px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    days.includes(d)
                      ? "border-primary bg-primary text-primary-foreground"
                      : "hover:bg-accent",
                  )}
                >
                  {WEEKDAY_SHORT[d]}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-3 sm:max-w-sm">
            <div className="grid gap-1.5">
              <Label htmlFor="alert-from">Desde</Label>
              <Select id="alert-from" value={from} onChange={(e) => setFrom(e.target.value)}>
                {times.slice(0, -1).map((m) => (
                  <option key={m} value={m}>
                    {minToHHmm(m)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="alert-to">Hasta</Label>
              <Select id="alert-to" value={to} onChange={(e) => setTo(e.target.value)}>
                {times.slice(1).map((m) => (
                  <option key={m} value={m}>
                    {minToHHmm(m)}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <Button type="submit" className="w-fit" disabled={pending || days.length === 0}>
            Guardar alerta
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">
          Llegaste al máximo de {max} alertas: borrá una para cargar otra.
        </p>
      )}
    </section>
  );
}
