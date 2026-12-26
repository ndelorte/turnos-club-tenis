"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateLong, minToHHmm } from "@/domain/time";
import { BOOKING_TYPE_LABELS, type BookingType } from "@/domain/types";
import { saveCoachAction } from "./actions";

interface CoachRow {
  id: string;
  name: string;
  phone: string | null;
  active: boolean;
  freeCourt: boolean;
  week: {
    id: string;
    date: string;
    startMin: number;
    endMin: number;
    type: string;
    courtName: string;
    who: string;
  }[];
}

export function CoachManager({
  coaches,
  weekStart,
  isAdmin,
}: {
  coaches: CoachRow[];
  weekStart: string;
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");

  function save(input: Parameters<typeof saveCoachAction>[0], okMsg: string, after?: () => void) {
    start(async () => {
      const r = await saveCoachAction(input);
      if (r.ok) {
        toast.success(okMsg);
        after?.();
        router.refresh();
      } else toast.error(r.error);
    });
  }

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-bold">Profesores</h1>
        <p className="text-sm text-muted-foreground">Semana del {formatDateLong(weekStart)}.</p>
      </div>

      <form
        className="grid gap-3 rounded-lg border bg-card p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          save({ name, phone }, "Profesor agregado.", () => {
            setName("");
            setPhone("");
          });
        }}
      >
        <div className="grid gap-2">
          <Label htmlFor="coach-name">Nuevo profesor</Label>
          <Input id="coach-name" value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="coach-phone">Teléfono</Label>
          <Input
            id="coach-phone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
          />
        </div>
        <Button type="submit" disabled={pending}>
          Agregar
        </Button>
      </form>

      {coaches.length === 0 && (
        <p className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          Todavía no hay profesores.
        </p>
      )}
      {coaches.map((c) => (
        <section key={c.id} className="rounded-lg border bg-card">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
            <div>
              <h2 className="font-semibold">
                {c.name} {!c.active && <Badge variant="secondary">Inactivo</Badge>}
              </h2>
              {c.phone && <p className="text-sm text-muted-foreground">{c.phone}</p>}
              {c.freeCourt && <Badge variant="secondary">Sin costo de cancha</Badge>}
            </div>
            {isAdmin && (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() =>
                  save(
                    { id: c.id, name: c.name, freeCourt: !c.freeCourt },
                    c.freeCourt
                      ? "Ahora paga la cancha según tarifa."
                      : "Sus clases particulares quedan en $0.",
                  )
                }
              >
                {c.freeCourt ? "Cobrarle la cancha" : "Sin costo de cancha"}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() =>
                save(
                  { id: c.id, name: c.name, active: !c.active },
                  c.active ? "Profesor desactivado." : "Profesor activado.",
                )
              }
            >
              {c.active ? "Desactivar" : "Activar"}
            </Button>
          </header>
          {c.week.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">Sin clases esta semana.</p>
          ) : (
            <ul className="divide-y text-sm">
              {c.week.map((w) => (
                <li key={w.id} className="p-3">
                  <span className="font-medium">{formatDateLong(w.date)}</span> ·{" "}
                  {minToHHmm(w.startMin)}–{minToHHmm(w.endMin)} · {w.courtName} ·{" "}
                  {BOOKING_TYPE_LABELS[w.type as BookingType]}
                  {w.who && <span className="text-muted-foreground"> · {w.who}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
