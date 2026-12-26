"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { SeriesConflicts } from "@/components/series-conflicts";
import {
  WEEKDAY_NAMES,
  durationOptions,
  formatDuration,
  minToHHmm,
  slotStarts,
} from "@/domain/time";
import type { Role } from "@/domain/types";
import { formatDateShort } from "@/domain/time";
import { parseARS } from "@/lib/format";
import type { DateConflict } from "@/server/recurring";
import {
  editSeriesAction,
  endSeriesAction,
  releaseDateAction,
  revertReleaseAction,
} from "../actions";

interface SeriesProps {
  id: string;
  type: string;
  courtId: string;
  weekday: number;
  startMin: number;
  endMin: number;
  coachId: string | null;
  capacity: number | null;
  price: number;
  notes: string | null;
  validUntil: string | null;
  billing: string;
  monthlyPrice: number | null;
}

export function SeriesEditor({
  series,
  courts,
  coaches,
  today,
  role,
}: {
  series: SeriesProps;
  courts: { id: string; name: string }[];
  coaches: { id: string; name: string }[];
  today: string;
  role: Role;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [fromDate, setFromDate] = useState(today);
  const [courtId, setCourtId] = useState(series.courtId);
  const [weekday, setWeekday] = useState(series.weekday);
  const [startMin, setStartMin] = useState(series.startMin);
  const [duration, setDuration] = useState(series.endMin - series.startMin);
  const [coachId, setCoachId] = useState(series.coachId ?? "");
  const [price, setPrice] = useState(String(series.price));
  const [monthlyPrice, setMonthlyPrice] = useState(String(series.monthlyPrice ?? 0));
  const [monthlyFrom, setMonthlyFrom] = useState("");
  const [notes, setNotes] = useState(series.notes ?? "");
  const [validUntil, setValidUntil] = useState(series.validUntil ?? "");
  const [conflicts, setConflicts] = useState<DateConflict[] | null>(null);
  const [kept, setKept] = useState<string[]>([]);
  const [endFrom, setEndFrom] = useState(today);

  const durs = durationOptions(startMin, 23 * 60);

  function submit(skipConflicts: boolean) {
    start(async () => {
      const r = await editSeriesAction({
        seriesId: series.id,
        fromDate,
        courtId,
        weekday,
        startMin,
        endMin: startMin + duration,
        coachId: series.type === "FIJO" ? undefined : coachId || null,
        notes: notes || null,
        validUntil: validUntil || null,
        price:
          role === "ADMIN" && series.billing !== "MENSUAL" && parseARS(price) !== series.price
            ? (parseARS(price) ?? undefined)
            : undefined,
        monthlyPrice:
          role === "ADMIN" &&
          series.billing === "MENSUAL" &&
          parseARS(monthlyPrice) !== series.monthlyPrice
            ? (parseARS(monthlyPrice) ?? undefined)
            : undefined,
        monthlyPriceFrom: monthlyFrom || undefined,
        skipConflicts,
      });
      if (!r.ok) return void toast.error(r.error);
      setKept(r.data.keptPaid);
      if (!r.data.applied) {
        setConflicts(r.data.conflicts);
        return;
      }
      setConflicts(null);
      toast.success(
        `Serie actualizada: ${r.data.updated} modificadas, ${r.data.created} nuevas, ${r.data.cancelled} canceladas.` +
          (r.data.keptPaid.length ? ` ${r.data.keptPaid.length} con pagos se mantuvieron.` : ""),
      );
      router.refresh();
    });
  }

  return (
    <section className="grid gap-4 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Editar desde una fecha</h2>
      <p className="text-sm text-muted-foreground">
        Las ocurrencias desde la fecha elegida se regeneran con los nuevos datos. Las que tienen
        pagos no se tocan.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="grid gap-2">
          <Label htmlFor="se-from">Desde</Label>
          <Input
            id="se-from"
            type="date"
            min={today}
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="se-court">Cancha</Label>
          <Select id="se-court" value={courtId} onChange={(e) => setCourtId(e.target.value)}>
            {courts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="se-day">Día</Label>
          <Select id="se-day" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
            {WEEKDAY_NAMES.map((n, i) => (
              <option key={n} value={i}>
                {n}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="se-start">Inicio</Label>
          <Select
            id="se-start"
            value={startMin}
            onChange={(e) => setStartMin(Number(e.target.value))}
          >
            {slotStarts(480, 23 * 60).map((m) => (
              <option key={m} value={m}>
                {minToHHmm(m)}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="se-dur">Duración</Label>
          <Select
            id="se-dur"
            value={duration}
            onChange={(e) => setDuration(Number(e.target.value))}
          >
            {durs.map((d) => (
              <option key={d} value={d}>
                {formatDuration(d)} h
              </option>
            ))}
          </Select>
        </div>
        {series.type !== "FIJO" && (
          <div className="grid gap-2">
            <Label htmlFor="se-coach">Profesor</Label>
            <Select id="se-coach" value={coachId} onChange={(e) => setCoachId(e.target.value)}>
              {coaches.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        {role === "ADMIN" && series.billing === "MENSUAL" && (
          <div className="grid gap-2">
            <Label htmlFor="se-monthly">Cuota mensual por alumno</Label>
            <Input
              id="se-monthly"
              inputMode="numeric"
              value={monthlyPrice}
              onChange={(e) => setMonthlyPrice(e.target.value)}
            />
            <Label htmlFor="se-monthly-from">Rige desde (mes; vacío = mes actual)</Label>
            <Input
              id="se-monthly-from"
              type="month"
              value={monthlyFrom}
              onChange={(e) => setMonthlyFrom(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Los meses anteriores conservan su cuota (historial).
            </p>
          </div>
        )}
        {role === "ADMIN" && series.billing !== "MENSUAL" && (
          <div className="grid gap-2">
            <Label htmlFor="se-price">Precio por ocurrencia</Label>
            <Input
              id="se-price"
              inputMode="numeric"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </div>
        )}
        <div className="grid gap-2">
          <Label htmlFor="se-until">Fin de vigencia</Label>
          <Input
            id="se-until"
            type="date"
            value={validUntil}
            onChange={(e) => setValidUntil(e.target.value)}
          />
        </div>
        <div className="grid gap-2 sm:col-span-2">
          <Label htmlFor="se-notes">Notas</Label>
          <Input id="se-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
      {conflicts && <SeriesConflicts conflicts={conflicts} />}
      {kept.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Se mantienen sin cambios por tener pagos: {kept.map(formatDateShort).join(", ")}.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending} onClick={() => submit(false)}>
          Aplicar cambios
        </Button>
        {conflicts && (
          <Button variant="secondary" disabled={pending} onClick={() => submit(true)}>
            Aplicar salteando conflictos
          </Button>
        )}
      </div>

      <div className="mt-2 grid gap-2 border-t pt-4">
        <h3 className="font-semibold">Dar de baja</h3>
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-2">
            <Label htmlFor="end-from">Desde (primera fecha cancelada)</Label>
            <Input
              id="end-from"
              type="date"
              min={today}
              value={endFrom}
              onChange={(e) => setEndFrom(e.target.value)}
            />
          </div>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() => {
              if (!window.confirm(`¿Dar de baja la serie desde el ${formatDateShort(endFrom)}?`))
                return;
              start(async () => {
                const r = await endSeriesAction({ seriesId: series.id, effectiveFrom: endFrom });
                if (r.ok) {
                  toast.success(
                    `Baja aplicada: ${r.data.cancelled} turnos cancelados.` +
                      (r.data.keptPaid.length
                        ? ` ${r.data.keptPaid.length} con pagos se mantuvieron.`
                        : ""),
                  );
                  router.refresh();
                } else toast.error(r.error);
              });
            }}
          >
            Dar de baja
          </Button>
        </div>
      </div>
    </section>
  );
}

export function OccurrenceActions({
  id,
  status,
  paid,
}: {
  id: string;
  status: string;
  paid: number;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (status === "CANCELADO") return null;
  const release = status === "CONFIRMADO";
  if (release && paid > 0) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = release ? await releaseDateAction(id) : await revertReleaseAction(id);
          if (r.ok) {
            toast.success(release ? "Fecha liberada." : "Fecha restablecida.");
            router.refresh();
          } else toast.error(r.error);
        })
      }
    >
      {release ? "Liberar fecha" : "Revertir liberación"}
    </Button>
  );
}
