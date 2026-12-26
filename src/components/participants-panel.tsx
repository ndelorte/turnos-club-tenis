"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatARS } from "@/lib/format";
import type { BookingView } from "@/server/bookings";
import { addParticipantAction, removeParticipantAction } from "@/app/(app)/clases/actions";
import { ClientPicker, type PickedClient } from "./client-picker";

const REASONS: Record<string, string> = {
  CUPO_LLENO: "cupo lleno",
  YA_INSCRIPTO: "ya inscripto",
  CON_PAGOS: "con pagos",
  NO_INSCRIPTO: "no inscripto",
};

/** Alumnos de una clase grupal: alta (respetando el cupo) y baja. */
export function ParticipantsPanel({ booking: b }: { booking: BookingView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [picked, setPicked] = useState<PickedClient | null>(null);
  const [future, setFuture] = useState(false);
  const who = b.type === "INTERPARQUE" ? "jugador" : "alumno";
  const full = b.capacity != null && b.participantCount >= b.capacity;
  // Alumnos de un grupo: se administran desde Clases (así quedan en todos sus días y canchas).
  const managed = b.groupId !== null;

  function report(r: {
    added: number;
    removed: number;
    skipped: { date: string; reason: string }[];
  }) {
    const parts = [];
    if (r.added) parts.push(`${r.added} inscripto${r.added > 1 ? "s" : ""}`);
    if (r.removed) parts.push(`${r.removed} quitado${r.removed > 1 ? "s" : ""}`);
    if (r.skipped.length)
      parts.push(
        `salteadas: ${r.skipped.map((s) => `${s.date} (${REASONS[s.reason]})`).join(", ")}`,
      );
    toast.success(parts.join(" · ") || "Sin cambios.");
    router.refresh();
  }

  return (
    <section
      className="grid gap-3 rounded-md border p-3"
      aria-label={who === "jugador" ? "Jugadores" : "Alumnos"}
    >
      <h3 className="font-semibold">
        {who === "jugador" ? "Jugadores" : "Alumnos"} ({b.participantCount}
        {b.capacity != null ? `/${b.capacity}` : ""})
      </h3>
      {b.participants.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Todavía no hay {who === "jugador" ? "jugadores" : "alumnos"}.
        </p>
      )}
      <ul className="divide-y">
        {b.participants.map((p) => (
          <li key={p.id} className="flex items-center justify-between py-1.5 text-sm">
            <span>
              {p.name}
              {p.paid > 0 && (
                <span className="ml-2 text-muted-foreground">pagó {formatARS(p.paid)}</span>
              )}
            </span>
            {!managed && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Quitar a ${p.name}`}
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await removeParticipantAction({
                      bookingId: b.id,
                      clientId: p.clientId,
                      scope: future ? "SERIES_FUTURE" : "ONE",
                    });
                    if (r.ok) report(r.data);
                    else toast.error(r.error);
                  })
                }
              >
                <X />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {managed ? (
        <p className="text-sm text-muted-foreground">
          Los alumnos de «{b.groupName}» se agregan y quitan desde la pestaña{" "}
          <Link href="/clases" className="font-medium underline">
            Clases
          </Link>
          .
        </p>
      ) : full ? (
        <p className="text-sm font-medium text-amber-800">
          {who === "jugador" ? "Partido completo (2 jugadores)." : "Cupo completo."}
        </p>
      ) : (
        <div className="grid gap-2">
          <ClientPicker value={picked} onChange={setPicked} label={`Agregar ${who}`} />
          {picked && (
            <Button
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await addParticipantAction({
                    bookingId: b.id,
                    clientId: picked.id,
                    scope: future ? "SERIES_FUTURE" : "ONE",
                  });
                  if (r.ok) {
                    setPicked(null);
                    report(r.data);
                  } else toast.error(r.error);
                })
              }
            >
              Inscribir a {picked.name}
            </Button>
          )}
        </div>
      )}
      {b.seriesId && !managed && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={future}
            onChange={(e) => setFuture(e.target.checked)}
          />
          Aplicar también a las próximas clases de la serie
        </label>
      )}
    </section>
  );
}
