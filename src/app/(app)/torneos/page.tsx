import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateShort } from "@/domain/time";
import { canManageTournaments } from "@/domain/types";
import { formatARS } from "@/lib/format";
import { listTournaments } from "@/server/tournaments";
import { requirePageUser } from "@/server/session";
import { NewTournament } from "./new-tournament";

export const metadata = { title: "Torneos · Organizador de Turnos" };

const KIND = { EQUIPOS: "Por equipos", SINGLE: "Single", DOBLE: "Doble" } as const;
const STATUS = { ACTIVO: "Activo", FINALIZADO: "Finalizado", CANCELADO: "Cancelado" } as const;

export default async function TorneosPage() {
  const user = await requirePageUser();
  const list = await listTournaments(user);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Torneos</h1>
        {canManageTournaments(user.role) && <NewTournament />}
      </div>
      {list.length === 0 ? (
        <p className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          Todavía no hay torneos.
        </p>
      ) : (
        <ul className="grid gap-2">
          {list.map((t) => (
            <li
              key={t.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3"
            >
              <div>
                <p className="font-semibold">{t.name}</p>
                <p className="text-sm text-muted-foreground">
                  {t.format === "MENSUAL"
                    ? t.master
                      ? "Torneo Master"
                      : "Mensual"
                    : t.format === "EQUIPOS"
                      ? t.liga
                        ? "Liga por equipos"
                        : "Por equipos"
                      : KIND[t.kind as keyof typeof KIND]}{" "}
                  · {formatDateShort(t.startDate)} → {formatDateShort(t.endDate)}
                  {!t.format && <> · inscripción {formatARS(t.entryFee)}</>} · {t.entryCount}{" "}
                  inscripciones
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={t.status === "ACTIVO" ? "success" : "secondary"}>
                  {STATUS[t.status as keyof typeof STATUS]}
                </Badge>
                <Button asChild size="sm" variant="outline">
                  <Link href={`/torneos/${t.id}`}>Abrir</Link>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
