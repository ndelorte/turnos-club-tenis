"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Lightbulb } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { clubNow, minToHHmm } from "@/domain/time";
import { setDayLightsAction } from "@/app/(app)/actions";

/** Hora por defecto: la media hora en curso si es hoy; si no, las 18:00 (dentro del horario). */
function defaultMin(date: string, openMin: number, closeMin: number): number {
  const now = clubNow();
  const m = date === now.date ? Math.floor(now.minutes / 30) * 30 : 18 * 60;
  return Math.min(Math.max(m, openMin), closeMin - 30);
}

/**
 * «Se prendió la luz»: hora del día desde la que el turno del día y el fijo se cobran con luz.
 * Al guardarla se recalculan los precios de ese día (los puestos a mano se respetan).
 */
export function LightsButton({
  date,
  openMin,
  closeMin,
  lightsOnMin,
}: {
  date: string;
  openMin: number;
  closeMin: number;
  lightsOnMin: number | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [value, setValue] = useState(String(lightsOnMin ?? defaultMin(date, openMin, closeMin)));
  const times: number[] = [];
  for (let m = openMin; m < closeMin; m += 30) times.push(m);

  function save(onMin: number | null) {
    start(async () => {
      const r = await setDayLightsAction(date, onMin);
      if (!r.ok) return void toast.error(r.error);
      const n = r.data.repriced;
      const recalc = n ? ` Se recalculó el precio de ${n} turno${n === 1 ? "" : "s"}.` : "";
      toast.success(
        (onMin === null ? "Se borró la hora de la luz." : `Luz desde las ${minToHHmm(onMin)}.`) +
          recalc,
      );
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          setValue(String(lightsOnMin ?? defaultMin(date, openMin, closeMin)));
          setOpen(true);
        }}
      >
        <Lightbulb />
        {lightsOnMin === null ? "Se prendió la luz" : `Luz desde ${minToHHmm(lightsOnMin)}`}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿A qué hora se prendió la luz?</DialogTitle>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="lights-on">Hora</Label>
            <Select id="lights-on" value={value} onChange={(e) => setValue(e.target.value)}>
              {times.map((m) => (
                <option key={m} value={m}>
                  {minToHHmm(m)}
                </option>
              ))}
            </Select>
          </div>
          <p className="text-sm text-muted-foreground">
            Los alquileres de ese día se cobran con luz desde esa hora y sin luz antes. Por ejemplo,
            con luz a las 18:30, un turno de 18:00 a 19:00 paga media hora sin luz y media hora con
            luz. Los precios cambiados a mano no se tocan.
          </p>
          <DialogFooter>
            {lightsOnMin !== null && (
              <Button type="button" variant="outline" disabled={pending} onClick={() => save(null)}>
                Borrar hora
              </Button>
            )}
            <Button type="button" disabled={pending} onClick={() => save(Number(value))}>
              Guardar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
