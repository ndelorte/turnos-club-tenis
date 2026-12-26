"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { WEEKDAY_NAMES, minToHHmm } from "@/domain/time";
import { parseARS } from "@/lib/format";
import { createGroupAction, updateGroupAction } from "./actions";

export interface GroupFormValue {
  id: string;
  name: string;
  coachId: string | null;
  capacity: number | null;
  monthlyPrice: number;
  schedule: string | null;
  offGrid: boolean;
  slots: { weekday: number; startMin: number; endMin: number; courts: { id: string }[] }[];
}

interface SlotDraft {
  weekday: number;
  startMin: number;
  endMin: number;
  courtIds: string[];
}

const TIMES = Array.from({ length: 36 }, (_, i) => 6 * 60 + i * 30); // 06:00 – 23:30
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Alta y edición de un grupo: nombre, profesor, cupo, cuota mensual y horarios (día × canchas). */
export function GroupFormDialog({
  open,
  onClose,
  group,
  coaches,
  courts,
}: {
  open: boolean;
  onClose: () => void;
  group?: GroupFormValue;
  coaches: { id: string; name: string }[];
  courts: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState(group?.name ?? "");
  const [coachId, setCoachId] = useState(group?.coachId ?? "");
  const [capacity, setCapacity] = useState(String(group?.capacity ?? 12));
  const [price, setPrice] = useState(String(group?.monthlyPrice ?? ""));
  const [schedule, setSchedule] = useState(group?.schedule ?? "");
  // Por defecto un grupo no reserva canchas; se puede activar para que ocupe la grilla.
  const [useCourts, setUseCourts] = useState(group ? !group.offGrid : false);
  const [slots, setSlots] = useState<SlotDraft[]>(
    group && group.slots.length
      ? group.slots.map((s) => ({
          weekday: s.weekday,
          startMin: s.startMin,
          endMin: s.endMin,
          courtIds: s.courts.map((c) => c.id),
        }))
      : [
          {
            weekday: 1,
            startMin: 17 * 60,
            endMin: 18 * 60,
            courtIds: courts[0] ? [courts[0].id] : [],
          },
        ],
  );

  const patchSlot = (i: number, p: Partial<SlotDraft>) =>
    setSlots((all) => all.map((s, j) => (j === i ? { ...s, ...p } : s)));

  function submit() {
    start(async () => {
      const base = {
        name,
        coachId,
        capacity: Number(capacity) || 0,
        monthlyPrice: parseARS(price) ?? 0,
        schedule,
        // Editar un grupo sin canchas no manda horarios.
        ...(useCourts ? { slots } : group ? {} : { slots: [] }),
      };
      const r = group
        ? await updateGroupAction({ groupId: group.id, ...base })
        : await createGroupAction(base);
      if (r.ok) {
        toast.success(group ? "Grupo actualizado." : "Grupo creado.");
        router.refresh();
        onClose();
      } else toast.error(r.error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{group ? `Editar ${group.name}` : "Nuevo grupo de clases"}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="gf-name">Nombre del grupo</Label>
              <Input
                id="gf-name"
                value={name}
                maxLength={80}
                placeholder="ej. Escuelita"
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gf-coach">Profesor</Label>
              <Select
                id="gf-coach"
                value={coachId}
                onChange={(e) => setCoachId(e.target.value)}
                required
              >
                <option value="">Elegir…</option>
                {coaches.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gf-cap">Cupo de alumnos</Label>
              <Input
                id="gf-cap"
                inputMode="numeric"
                value={capacity}
                onChange={(e) => setCapacity(e.target.value)}
                required
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="gf-price">Mensualidad por alumno</Label>
              <Input
                id="gf-price"
                inputMode="numeric"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="gf-schedule">Días y horarios (texto)</Label>
            <Input
              id="gf-schedule"
              value={schedule}
              maxLength={120}
              placeholder="ej. Lun, Mié y Vie 18:00–19:30"
              onChange={(e) => setSchedule(e.target.value)}
            />
          </div>
          {(!group || !group.offGrid) && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={useCourts}
                disabled={!!group && !group.offGrid}
                onChange={(e) => setUseCourts(e.target.checked)}
              />
              Reservar canchas en la grilla para este grupo
            </label>
          )}

          {useCourts && (
            <fieldset className="grid gap-3" aria-label="Horarios">
              <legend className="text-sm font-semibold">
                Horarios (cada uno puede ocupar una o más canchas a la vez)
              </legend>
              {slots.map((s, i) => (
                <div
                  key={i}
                  className="grid gap-2 rounded-md border p-3"
                  data-testid={`gf-slot-${i}`}
                >
                  <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
                    <div className="grid gap-1.5">
                      <Label htmlFor={`gf-day-${i}`}>Día</Label>
                      <Select
                        id={`gf-day-${i}`}
                        value={s.weekday}
                        onChange={(e) => patchSlot(i, { weekday: Number(e.target.value) })}
                      >
                        {WEEK_ORDER.map((d) => (
                          <option key={d} value={d}>
                            {WEEKDAY_NAMES[d]}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor={`gf-from-${i}`}>Desde</Label>
                      <Select
                        id={`gf-from-${i}`}
                        value={s.startMin}
                        onChange={(e) => patchSlot(i, { startMin: Number(e.target.value) })}
                      >
                        {TIMES.map((m) => (
                          <option key={m} value={m}>
                            {minToHHmm(m)}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor={`gf-to-${i}`}>Hasta</Label>
                      <Select
                        id={`gf-to-${i}`}
                        value={s.endMin}
                        onChange={(e) => patchSlot(i, { endMin: Number(e.target.value) })}
                      >
                        {[...TIMES, 24 * 60].map((m) => (
                          <option key={m} value={m}>
                            {minToHHmm(m)}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={slots.length === 1}
                      onClick={() => setSlots((all) => all.filter((_, j) => j !== i))}
                    >
                      Quitar horario
                    </Button>
                  </div>
                  <div
                    className="flex flex-wrap gap-x-4 gap-y-1 text-sm"
                    role="group"
                    aria-label="Canchas"
                  >
                    {courts.map((c) => (
                      <label key={c.id} className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={s.courtIds.includes(c.id)}
                          onChange={(e) =>
                            patchSlot(i, {
                              courtIds: e.target.checked
                                ? [...s.courtIds, c.id]
                                : s.courtIds.filter((x) => x !== c.id),
                            })
                          }
                        />
                        {c.name}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                className="w-fit"
                onClick={() =>
                  setSlots((all) => [
                    ...all,
                    {
                      weekday: 1,
                      startMin: 17 * 60,
                      endMin: 18 * 60,
                      courtIds: courts[0] ? [courts[0].id] : [],
                    },
                  ])
                }
              >
                Agregar horario
              </Button>
            </fieldset>
          )}

          {group && (
            <p className="text-xs text-muted-foreground">
              Los cambios de horario, profesor y cupo rigen desde hoy; la mensualidad, desde este
              mes. Los turnos con pagos no se tocan.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={pending}>
              {group ? "Guardar cambios" : "Crear grupo"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
