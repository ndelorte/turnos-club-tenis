"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { matchesNameQuery } from "@/domain/names";

export interface PlayerOpt {
  id: string;
  name: string;
}

/** Máximo de sugerencias a la vista mientras se escribe. */
const MAX_SUGGESTIONS = 8;

/**
 * Elegir un jugador inscripto escribiendo su nombre o su apellido: a medida que se escribe sugiere
 * los que coinciden con todas las palabras (ver `matchesNameQuery`). Sin texto no muestra la lista.
 */
export function PlayerPicker({
  id,
  label,
  players,
  value,
  onChange,
  exclude = [],
}: {
  id: string;
  label: string;
  players: PlayerOpt[];
  /** Id del jugador elegido ("" si ninguno). */
  value: string;
  onChange: (id: string) => void;
  /** Ids que no se sugieren (p. ej. el jugador ya elegido en el otro campo). */
  exclude?: string[];
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const picked = players.find((p) => p.id === value) ?? null;

  if (picked)
    return (
      <div className="grid gap-1.5">
        <Label>{label}</Label>
        <div className="flex min-h-10 items-center justify-between gap-2 rounded-md border bg-accent/40 px-3 py-1">
          <span className="min-w-0 truncate font-medium">{picked.name}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Quitar ${picked.name}`}
            onClick={() => {
              onChange("");
              setQuery("");
            }}
          >
            <X />
          </Button>
        </div>
      </div>
    );

  const suggestions = players
    .filter((p) => !exclude.includes(p.id) && matchesNameQuery(p.name, query))
    .slice(0, MAX_SUGGESTIONS);
  const open = query.trim().length > 0;
  const listId = `${id}-list`;
  const choose = (p: PlayerOpt) => {
    onChange(p.id);
    setQuery("");
    setActive(0);
  };

  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && suggestions[active] ? `${id}-opt-${active}` : undefined}
        placeholder="Nombre o apellido…"
        autoComplete="off"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (!open || !suggestions.length) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => (a + 1) % suggestions.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => (a - 1 + suggestions.length) % suggestions.length);
          } else if (e.key === "Enter") {
            e.preventDefault(); // no enviar el formulario: elige la sugerencia
            choose(suggestions[Math.min(active, suggestions.length - 1)]);
          } else if (e.key === "Escape") {
            setQuery("");
          }
        }}
      />
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label={`Sugerencias para ${label}`}
          className="max-h-40 overflow-auto rounded-md border bg-card"
        >
          {suggestions.map((p, i) => (
            <li
              key={p.id}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              className={`cursor-pointer px-3 py-2 text-sm ${i === active ? "bg-accent" : "hover:bg-accent"}`}
              // mousedown: elige antes de que el input pierda el foco
              onMouseDown={(e) => {
                e.preventDefault();
                choose(p);
              }}
            >
              {p.name}
            </li>
          ))}
          {suggestions.length === 0 && (
            <li className="px-3 py-2 text-sm text-muted-foreground">Ningún inscripto coincide.</li>
          )}
        </ul>
      )}
    </div>
  );
}

/**
 * Jugadores de un partido de torneo mensual: 2 en single o, con «Dobles» tildado, 4 (pareja 1 =
 * lugares 1-2, pareja 2 = lugares 3-4). `slots` siempre tiene 4 lugares ("" = vacío).
 */
export function MatchPlayersFields({
  idPrefix,
  players,
  slots,
  onSlotsChange,
  doubles,
  onDoublesChange,
}: {
  idPrefix: string;
  players: PlayerOpt[];
  slots: string[];
  onSlotsChange: (slots: string[]) => void;
  doubles: boolean;
  onDoublesChange: (doubles: boolean) => void;
}) {
  const count = doubles ? 4 : 2;
  const setSlot = (i: number) => (id: string) =>
    onSlotsChange(slots.map((x, j) => (j === i ? id : x)));
  const picker = (i: number) => (
    <PlayerPicker
      key={i}
      id={`${idPrefix}-mp${i + 1}`}
      label={`Jugador ${i + 1}`}
      players={players}
      value={slots[i] ?? ""}
      onChange={setSlot(i)}
      exclude={slots.slice(0, count).filter((x, j) => x && j !== i)}
    />
  );
  return (
    <div className="grid gap-2">
      <label className="flex w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          checked={doubles}
          onChange={(e) => {
            // Al volver a single se sueltan los jugadores 3 y 4.
            if (!e.target.checked) onSlotsChange([slots[0] ?? "", slots[1] ?? "", "", ""]);
            onDoublesChange(e.target.checked);
          }}
        />
        Dobles (4 jugadores)
      </label>
      {doubles ? (
        <div className="grid gap-2">
          {[0, 2].map((start) => (
            <fieldset key={start} className="grid gap-2 rounded-md border p-2">
              <legend className="px-1 text-xs font-medium text-muted-foreground">
                Pareja {start / 2 + 1}
              </legend>
              <div className="grid grid-cols-2 gap-2">
                {picker(start)}
                {picker(start + 1)}
              </div>
            </fieldset>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {picker(0)}
          {picker(1)}
        </div>
      )}
    </div>
  );
}
