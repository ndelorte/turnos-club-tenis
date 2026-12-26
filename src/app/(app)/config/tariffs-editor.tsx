"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Tariffs } from "@/domain/pricing";
import { parseARS } from "@/lib/format";
import { saveTariffsAction } from "./actions";

const GROUPS: { title: string; hint: string; fields: { key: keyof Tariffs; label: string }[] }[] = [
  {
    title: "Turno del día y fijo",
    hint: "Precio por hora, de lunes a domingo. Al cargar el turno se marca si es con luz.",
    fields: [
      { key: "sinLuz", label: "Sin luz (por hora)" },
      { key: "conLuz", label: "Con luz (por hora)" },
    ],
  },
  {
    title: "Clase particular",
    hint: "Precio por hora, según el horario en que empieza la clase.",
    fields: [
      { key: "particularManana", label: "De 8 a 13 (por hora)" },
      { key: "particularTarde", label: "De 13 en adelante (por hora)" },
    ],
  },
  {
    title: "Torneo por equipos",
    hint: "Localía por equipo (se le carga al capitán al reservar). La clase grupal no tiene precio: la maneja el club.",
    fields: [
      { key: "equipos6", label: "Equipo de 6 jugadores" },
      { key: "equipos4", label: "Equipo de 4 jugadores" },
    ],
  },
  {
    title: "Interparque",
    hint: "Fijo que paga cada jugador por partido (son 2 jugadores, cada uno paga su parte).",
    fields: [{ key: "interparque", label: "Por jugador y por partido" }],
  },
  {
    title: "Torneo mensual",
    hint: "Inscripción por jugador. Dobles y dobles mixto cuestan lo mismo. El descuento se aplica a la segunda categoría single en adelante.",
    fields: [
      { key: "torneoSingle", label: "Single" },
      { key: "torneoDoble", label: "Dobles y dobles mixto (por jugador)" },
      { key: "torneoDescuentoSingle", label: "Descuento segunda single en adelante (%)" },
    ],
  },
  {
    title: "Torneo Master",
    hint: "Inscripción por jugador. Dobles y dobles mixto cuestan lo mismo. El descuento de la segunda single en adelante es el del torneo mensual.",
    fields: [
      { key: "masterSingle", label: "Single" },
      { key: "masterDoble", label: "Dobles y dobles mixto (por jugador)" },
    ],
  },
  {
    title: "Liga por equipos",
    hint: "Liga de Verano / Invierno. El partido lo pagan los dos equipos (queda como deuda de cada capitán); la inscripción es una sola vez por equipo.",
    fields: [
      { key: "ligaPartido", label: "Partido (por equipo)" },
      { key: "ligaInscripcion", label: "Inscripción del equipo (única vez)" },
    ],
  },
];

export function TariffsEditor({ tariffs }: { tariffs: Tariffs }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [v, setV] = useState<Record<keyof Tariffs, string>>(
    () =>
      Object.fromEntries(Object.entries(tariffs).map(([k, n]) => [k, String(n)])) as Record<
        keyof Tariffs,
        string
      >,
  );

  function save() {
    start(async () => {
      const r = await saveTariffsAction(
        Object.fromEntries(Object.entries(v).map(([k, t]) => [k, parseARS(t) ?? Number.NaN])),
      );
      if (r.ok) {
        toast.success("Tarifas guardadas.");
        router.refresh();
      } else toast.error(r.error);
    });
  }

  return (
    <form
      className="grid max-w-xl gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {GROUPS.map((g) => (
        <section key={g.title} className="grid gap-3 rounded-lg border bg-card p-4">
          <div>
            <h2 className="font-semibold">{g.title}</h2>
            <p className="text-sm text-muted-foreground">{g.hint}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {g.fields.map((f) => (
              <div key={f.key} className="grid gap-1">
                <Label htmlFor={`tf-${f.key}`}>{f.label}</Label>
                <Input
                  id={`tf-${f.key}`}
                  inputMode="numeric"
                  value={v[f.key]}
                  onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
                />
              </div>
            ))}
          </div>
        </section>
      ))}
      <Button type="submit" className="w-fit" disabled={pending}>
        Guardar tarifas
      </Button>
    </form>
  );
}
