"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ClientPicker } from "@/components/client-picker";
import { WEEKDAY_SHORT, minToHHmm } from "@/domain/time";
import type { Role } from "@/domain/types";
import { formatARS } from "@/lib/format";
import type { GroupView } from "@/server/groups";
import type { SeriesStudentMonths } from "@/server/payments";
import { MonthlyFees } from "../fijos/[id]/monthly-fees";
import {
  addGroupStudentAction,
  adoptSeriesAsGroupAction,
  endGroupAction,
  removeGroupStudentAction,
} from "./actions";
import { GroupFormDialog } from "./group-form";

type GroupWithStudents = GroupView & { students: SeriesStudentMonths[] };

/** Resumen legible de los horarios: «Lun · Mié · Vie 18:00–19:30 · Cancha 1 y Cancha 2». */
export function slotsSummary(slots: GroupView["slots"]): string[] {
  const byRange = new Map<string, { days: number[]; courts: string[] }>();
  for (const s of slots) {
    const k = `${s.startMin}|${s.endMin}|${s.courts.map((c) => c.name).join(",")}`;
    const e = byRange.get(k) ?? { days: [], courts: s.courts.map((c) => c.name) };
    e.days.push(s.weekday);
    byRange.set(k, e);
  }
  return [...byRange.entries()].map(([k, v]) => {
    const [a, b] = k.split("|").map(Number);
    return `${v.days.map((d) => WEEKDAY_SHORT[d]).join(" · ")} ${minToHHmm(a)}–${minToHHmm(b)} · ${v.courts.join(" y ")}`;
  });
}

export function GroupsView({
  role,
  groups,
  coaches,
  courts,
}: {
  role: Role;
  groups: GroupWithStudents[];
  coaches: { id: string; name: string }[];
  courts: { id: string; name: string }[];
}) {
  const isAdmin = role === "ADMIN";
  const [creating, setCreating] = useState(false);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold">Clases grupales</h1>
          <p className="text-sm text-muted-foreground">
            Grupos con sus horarios, alumnos y mensualidad.
            {!isAdmin && " Podés ver los alumnos de cada grupo y cobrarles."}
          </p>
        </div>
        {isAdmin && <Button onClick={() => setCreating(true)}>Nuevo grupo</Button>}
      </div>
      {groups.length === 0 && (
        <p className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          Todavía no hay grupos de clases.
          {isAdmin && " Creá el primero con «Nuevo grupo»."}
        </p>
      )}
      {groups.map((g) => (
        <GroupCard key={g.id} group={g} isAdmin={isAdmin} coaches={coaches} courts={courts} />
      ))}
      {creating && (
        <GroupFormDialog
          open
          onClose={() => setCreating(false)}
          coaches={coaches}
          courts={courts}
        />
      )}
    </div>
  );
}

function GroupCard({
  group: g,
  isAdmin,
  coaches,
  courts,
}: {
  group: GroupWithStudents;
  isAdmin: boolean;
  coaches: { id: string; name: string }[];
  courts: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState(false);

  function act(fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) {
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(ok);
        router.refresh();
      } else toast.error(r.error ?? "No se pudo completar.");
    });
  }

  return (
    <section className="rounded-lg border bg-card" aria-label={g.name}>
      <header className="flex flex-wrap items-start justify-between gap-2 border-b p-3">
        <div>
          <h2 className="font-semibold">
            {g.name} {g.legacy && <Badge variant="secondary">Sin nombre de grupo</Badge>}
          </h2>
          <ul className="text-sm text-muted-foreground">
            {g.schedule && <li>{g.schedule}</li>}
            {slotsSummary(g.slots).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          <p className="text-sm text-muted-foreground">
            {g.coachName ?? "Sin profesor"} · {g.studentCount}
            {g.capacity ? `/${g.capacity}` : ""} alumnos · Mensualidad{" "}
            <span className="font-medium text-foreground">{formatARS(g.monthlyPrice)}</span>
          </p>
        </div>
        {isAdmin && (
          <div className="flex flex-wrap gap-2">
            {g.legacy ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  const name = window.prompt("Nombre del grupo:");
                  if (!name?.trim()) return;
                  act(
                    () =>
                      adoptSeriesAsGroupAction({
                        seriesId: g.id.replace(/^serie:/, ""),
                        name,
                      }),
                    "Grupo creado.",
                  );
                }}
              >
                Ponerle nombre de grupo
              </Button>
            ) : (
              <>
                <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                  Editar grupo
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => {
                    if (
                      !window.confirm(
                        `¿Dar de baja «${g.name}» desde hoy? Se cancelan sus clases futuras sin pagos.`,
                      )
                    )
                      return;
                    act(() => endGroupAction({ groupId: g.id }), "Grupo dado de baja.");
                  }}
                >
                  Dar de baja
                </Button>
              </>
            )}
          </div>
        )}
      </header>
      <div className="grid gap-3 p-3">
        {isAdmin && !g.legacy && (
          <ClientPicker
            id={`add-${g.id}`}
            label="Agregar alumno al grupo"
            value={null}
            onChange={(c) => {
              if (!c) return;
              act(
                () => addGroupStudentAction({ groupId: g.id, clientId: c.id }),
                `${c.name} agregado al grupo.`,
              );
            }}
          />
        )}
        <MonthlyFees
          seriesId={g.headSeriesId}
          students={g.students}
          canEditPlan={isAdmin}
          showTotal={isAdmin}
          emptyText="Todavía no hay alumnos en este grupo."
          onRemove={
            isAdmin && !g.legacy
              ? (clientId, name) => {
                  if (!window.confirm(`¿Quitar a ${name} del grupo?`)) return;
                  act(
                    () => removeGroupStudentAction({ groupId: g.id, clientId }),
                    `${name} salió del grupo.`,
                  );
                }
              : undefined
          }
        />
      </div>
      {editing && (
        <GroupFormDialog
          open
          onClose={() => setEditing(false)}
          group={g}
          coaches={coaches}
          courts={courts}
        />
      )}
    </section>
  );
}
