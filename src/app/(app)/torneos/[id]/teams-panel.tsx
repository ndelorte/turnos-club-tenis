"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ClientPicker, type PickedClient } from "@/components/client-picker";
import { addTeamAction, removeTeamAction } from "../actions";

export interface TeamRow {
  id: string;
  name: string;
  category: string | null;
  captain: { id: string; name: string };
  teamSize: number;
}

/**
 * Equipos de un torneo por equipos. Cada equipo tiene su capitán: al cargar un partido de local
 * desde la planilla del día, la localía queda como deuda de ese capitán. En una liga, al agregar el
 * equipo queda cargada su inscripción (una sola vez) y cada partido lo pagan los dos equipos.
 */
export function TeamsPanel({
  tournamentId,
  teams,
  canEdit,
  liga = false,
}: {
  tournamentId: string;
  teams: TeamRow[];
  canEdit: boolean;
  liga?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [captain, setCaptain] = useState<PickedClient | null>(null);
  const [teamSize, setTeamSize] = useState(6);

  return (
    <section className="grid gap-3 rounded-lg border bg-card p-4" aria-label="Equipos">
      <h2 className="font-semibold">Equipos ({teams.length})</h2>
      {teams.length === 0 ? (
        <p className="text-sm text-muted-foreground">Todavía no hay equipos cargados.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {teams.map((t) => (
            <li
              key={t.id}
              className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
            >
              <p>
                <span className="font-medium">{t.name}</span>
                {t.category ? <span className="text-muted-foreground"> · {t.category}</span> : null}
                <span className="text-muted-foreground">
                  {" "}
                  · capitán {t.captain.name} · {t.teamSize} jugadores
                </span>
              </p>
              {canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="pointer-coarse:h-11"
                  disabled={pending}
                  onClick={() =>
                    start(async () => {
                      const r = await removeTeamAction(tournamentId, t.id);
                      if (r.ok) {
                        toast.success("Equipo quitado.");
                        router.refresh();
                      } else toast.error(r.error);
                    })
                  }
                >
                  Quitar
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form
          className="grid gap-3"
          aria-label="Agregar equipo"
          onSubmit={(e) => {
            e.preventDefault();
            if (!captain) return void toast.error("Elegí el capitán.");
            start(async () => {
              const r = await addTeamAction({
                tournamentId,
                name,
                category: category || null,
                captainId: captain.id,
                teamSize,
              });
              if (r.ok) {
                setName("");
                setCategory("");
                setCaptain(null);
                toast.success(
                  liga
                    ? "Equipo agregado: la inscripción queda como deuda del capitán."
                    : "Equipo agregado.",
                );
                router.refresh();
              } else toast.error(r.error);
            });
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="tm-name">Equipo</Label>
              <Input
                id="tm-name"
                value={name}
                placeholder="ej. Caballeros +40 A"
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="tm-size">Jugadores</Label>
              <Select
                id="tm-size"
                value={teamSize}
                onChange={(e) => setTeamSize(Number(e.target.value))}
              >
                <option value={6}>6 jugadores</option>
                <option value={4}>4 jugadores</option>
              </Select>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="tm-category">Categoría (opcional)</Label>
            <Input
              id="tm-category"
              value={category}
              placeholder="ej. caballeros +40"
              maxLength={80}
              onChange={(e) => setCategory(e.target.value)}
            />
          </div>
          <ClientPicker
            key={captain?.id ?? "none"}
            id="tm-captain"
            label={
              liga
                ? "Capitán (cliente del equipo: debe la inscripción y su parte de cada partido)"
                : "Capitán (recibe la deuda de la localía)"
            }
            value={captain}
            onChange={setCaptain}
          />
          <Button type="submit" disabled={pending} className="w-fit">
            Agregar equipo
          </Button>
        </form>
      )}
    </section>
  );
}
