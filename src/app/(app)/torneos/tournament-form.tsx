"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface TournamentValues {
  name: string;
  startDate: string;
  endDate: string;
  /** Torneo Master (precios y color propios). Sólo se elige al crear. */
  master?: boolean;
  /** Liga por equipos (Liga de Verano / Invierno). Sólo se elige al crear. */
  liga?: boolean;
}

/**
 * Alta de un torneo mensual o Master (mismo funcionamiento, otros precios). Las categorías y los precios no se cargan acá: cada jugador se inscribe
 * por categoría y el precio sale de Config > Tarifas. La liga es por equipos (inscripción por equipo y
 * partido pago por los dos equipos); los demás torneos por equipos se arman desde la planilla.
 */
export function useTournamentForm(initial: TournamentValues) {
  const [v, setV] = useState(initial);
  const payload = () => ({
    ...v,
    kind: v.liga ? "EQUIPOS" : "SINGLE",
    format: v.liga ? "EQUIPOS" : "MENSUAL",
    master: !v.liga && !!v.master,
    liga: !!v.liga,
    entryFee: 0,
  });
  const fields = (
    <div className="grid gap-3">
      <div className="grid gap-2">
        <Label htmlFor="t-type">Tipo</Label>
        <select
          id="t-type"
          className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          value={v.liga ? "LIGA" : v.master ? "MASTER" : "MENSUAL"}
          onChange={(e) =>
            setV({ ...v, master: e.target.value === "MASTER", liga: e.target.value === "LIGA" })
          }
        >
          <option value="MENSUAL">Torneo mensual</option>
          <option value="MASTER">Torneo Master</option>
          <option value="LIGA">Liga por equipos (Verano / Invierno)</option>
        </select>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="t-name">Nombre</Label>
        <Input
          id="t-name"
          value={v.name}
          onChange={(e) => setV({ ...v, name: e.target.value })}
          required
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="grid gap-2">
          <Label htmlFor="t-start">Desde</Label>
          <Input
            id="t-start"
            type="date"
            value={v.startDate}
            onChange={(e) => setV({ ...v, startDate: e.target.value })}
            required
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="t-end">Hasta</Label>
          <Input
            id="t-end"
            type="date"
            value={v.endDate}
            onChange={(e) => setV({ ...v, endDate: e.target.value })}
            required
          />
        </div>
      </div>
      {v.liga ? (
        <p className="text-sm text-muted-foreground">
          Después vas a cargar los equipos (a mano o desde la web del club). Cada equipo paga una
          inscripción única y los dos equipos pagan cada partido; los precios se editan en Config
          &gt; Tarifas.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          Después vas a inscribir a cada jugador en sus categorías (single, dobles y dobles mixto).
          Los precios {v.master ? "del torneo Master" : "del torneo mensual"} se editan en Config
          &gt; Tarifas.
        </p>
      )}
    </div>
  );
  return { fields, payload, master: !!v.master, liga: !!v.liga };
}
