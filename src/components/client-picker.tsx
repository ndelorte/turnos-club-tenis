"use client";

import { useEffect, useRef, useState } from "react";
import { UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { createClientAction, searchClientsAction } from "@/app/(app)/actions";

export interface PickedClient {
  id: string;
  name: string;
  phone: string | null;
  isMember: boolean;
}

/** Autocompletar de clientes + alta rápida. */
export function ClientPicker({
  value,
  onChange,
  label = "Cliente",
  id = "client-search",
}: {
  value: PickedClient | null;
  onChange: (c: PickedClient | null) => void;
  label?: string;
  /** Base de los ids de los inputs (distinta si hay varios pickers en la misma página). */
  id?: string;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PickedClient[]>([]);
  const [creating, setCreating] = useState(false);
  const [phone, setPhone] = useState("");
  const [member, setMember] = useState(false);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  // Sin texto de búsqueda no se muestra ninguna lista (evita tocar un cliente ajeno por error).
  const searching = query.trim().length > 0;

  useEffect(() => {
    if (value || creating) return;
    if (!query.trim()) {
      seq.current++;
      setResults([]);
      return;
    }
    const my = ++seq.current;
    const t = setTimeout(async () => {
      const r = await searchClientsAction(query);
      if (my === seq.current && r.ok) setResults(r.data);
    }, 150);
    return () => clearTimeout(t);
  }, [query, value, creating]);

  if (value) {
    return (
      <div className="grid gap-2">
        <Label>{label}</Label>
        <div className="flex items-center justify-between rounded-md border bg-accent/40 px-3 py-2">
          <div className="min-w-0">
            <span className="font-medium">{value.name}</span>
            {value.isMember && (
              <Badge variant="secondary" className="ml-2">
                Socio
              </Badge>
            )}
            {value.phone && (
              <span className="ml-2 text-sm text-muted-foreground">{value.phone}</span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onChange(null)}
            aria-label="Quitar cliente"
          >
            <X />
          </Button>
        </div>
      </div>
    );
  }

  if (creating) {
    return (
      <div className="grid gap-2 rounded-md border p-3">
        <Label htmlFor={`${id}-new`}>Nuevo cliente</Label>
        <Input
          id={`${id}-new`}
          placeholder="Nombre y apellido"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        <Input
          placeholder="Teléfono (opcional)"
          aria-label="Teléfono"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          inputMode="tel"
        />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={member}
            onChange={(e) => setMember(e.target.checked)}
            className="size-4"
          />
          Es socio
        </label>
        <div className="flex gap-2">
          <Button
            type="button"
            disabled={busy || !query.trim()}
            onClick={async () => {
              setBusy(true);
              const r = await createClientAction({ name: query, phone, isMember: member });
              setBusy(false);
              if (r.ok) {
                onChange(r.data);
                setCreating(false);
                setQuery("");
                setPhone("");
                setMember(false);
              } else toast.error(r.error);
            }}
          >
            Guardar cliente
          </Button>
          <Button type="button" variant="ghost" onClick={() => setCreating(false)}>
            Cancelar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        placeholder="Buscar por nombre o teléfono…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoComplete="off"
      />
      {searching && (
        <ul className="max-h-40 overflow-auto rounded-md border bg-card" aria-label="Resultados">
          {results.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => onChange(c)}
              >
                <span>{c.name}</span>
                <span className="text-muted-foreground">
                  {c.isMember ? "Socio · " : ""}
                  {c.phone ?? ""}
                </span>
              </button>
            </li>
          ))}
          {results.length === 0 && (
            <li className="px-3 py-2 text-sm text-muted-foreground">Sin resultados.</li>
          )}
        </ul>
      )}
      <Button type="button" variant="outline" onClick={() => setCreating(true)}>
        <UserPlus /> Crear cliente nuevo
      </Button>
    </div>
  );
}
