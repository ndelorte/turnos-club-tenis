"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  LEVEL_LABELS,
  MODALITY_LABELS,
  TOURNAMENT_LEVELS,
  type TournamentLevel,
} from "@/domain/types";
import { ClientPicker, type PickedClient } from "@/components/client-picker";
import { enrollPairAction, enrollSinglesAction } from "../actions";

/**
 * Inscripción de un torneo mensual: singles (un jugador, una o más categorías) y parejas de dobles o
 * dobles mixto (los dos jugadores a la vez). El precio sale de Config > Tarifas y queda como deuda
 * de cada jugador.
 */
export function CategoryEnroll({ tournamentId }: { tournamentId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [single, setSingle] = useState<PickedClient | null>(null);
  const [levels, setLevels] = useState<TournamentLevel[]>([]);
  const [modality, setModality] = useState<"DOBLE" | "DOBLE_MIXTO">("DOBLE");
  const [level, setLevel] = useState<TournamentLevel>("PRIMERA");
  const [p1, setP1] = useState<PickedClient | null>(null);
  const [p2, setP2] = useState<PickedClient | null>(null);

  const done = (msg: string) => {
    toast.success(msg);
    router.refresh();
  };

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <form
        className="grid content-start gap-3 rounded-lg border bg-card p-4"
        aria-label="Inscribir en single"
        onSubmit={(e) => {
          e.preventDefault();
          if (!single) return void toast.error("Elegí el jugador.");
          start(async () => {
            const r = await enrollSinglesAction({ tournamentId, clientId: single.id, levels });
            if (r.ok) {
              setSingle(null);
              setLevels([]);
              done("Jugador inscripto: la inscripción queda como deuda.");
            } else toast.error(r.error);
          });
        }}
      >
        <h2 className="font-semibold">Single</h2>
        <ClientPicker
          key={`s-${single?.id ?? "none"}`}
          id="en-single-client"
          label="Jugador"
          value={single}
          onChange={setSingle}
        />
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 text-sm font-medium">Categorías</legend>
          {TOURNAMENT_LEVELS.map((l) => (
            <label key={l} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={levels.includes(l)}
                onChange={(e) =>
                  setLevels(e.target.checked ? [...levels, l] : levels.filter((x) => x !== l))
                }
              />
              Single {LEVEL_LABELS[l]}
            </label>
          ))}
          <p className="text-xs text-muted-foreground">
            La segunda categoría single en adelante lleva descuento.
          </p>
        </fieldset>
        <Button type="submit" disabled={pending} className="w-fit">
          Inscribir
        </Button>
      </form>

      <form
        className="grid content-start gap-3 rounded-lg border bg-card p-4"
        aria-label="Inscribir pareja"
        onSubmit={(e) => {
          e.preventDefault();
          if (!p1 || !p2) return void toast.error("Elegí los dos jugadores de la pareja.");
          start(async () => {
            const r = await enrollPairAction({
              tournamentId,
              modality,
              level,
              clientIds: [p1.id, p2.id],
            });
            if (r.ok) {
              setP1(null);
              setP2(null);
              done("Pareja inscripta: cada jugador queda con su deuda.");
            } else toast.error(r.error);
          });
        }}
      >
        <h2 className="font-semibold">Dobles</h2>
        <div className="grid grid-cols-2 gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="en-modality">Modalidad</Label>
            <Select
              id="en-modality"
              value={modality}
              onChange={(e) => setModality(e.target.value as "DOBLE" | "DOBLE_MIXTO")}
            >
              <option value="DOBLE">{MODALITY_LABELS.DOBLE}</option>
              <option value="DOBLE_MIXTO">{MODALITY_LABELS.DOBLE_MIXTO}</option>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="en-level">Categoría</Label>
            <Select
              id="en-level"
              value={level}
              onChange={(e) => setLevel(e.target.value as TournamentLevel)}
            >
              {TOURNAMENT_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {LEVEL_LABELS[l]}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <ClientPicker
          key={`p1-${p1?.id ?? "none"}`}
          id="en-pair-1"
          label="Jugador 1"
          value={p1}
          onChange={setP1}
        />
        <ClientPicker
          key={`p2-${p2?.id ?? "none"}`}
          id="en-pair-2"
          label="Jugador 2"
          value={p2}
          onChange={setP2}
        />
        <Button type="submit" disabled={pending} className="w-fit">
          Inscribir pareja
        </Button>
      </form>
    </div>
  );
}
