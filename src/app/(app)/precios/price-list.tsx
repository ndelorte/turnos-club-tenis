"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatARS } from "@/lib/format";

interface Group {
  category: string;
  items: { name: string; unitPrice: number }[];
}

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** Lista de precios por categorías desplegables, con filtro de texto; el ADMIN la imprime / guarda en PDF. */
export function PriceList({ groups, canPrint }: { groups: Group[]; canPrint: boolean }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const query = norm(q.trim());

  const shown = useMemo(
    () =>
      groups
        .map((g) => ({
          ...g,
          // Si la búsqueda coincide con la categoría, se muestra entera; si no, sólo los artículos que coinciden.
          items:
            !query || norm(g.category).includes(query)
              ? g.items
              : g.items.filter((i) => norm(i.name).includes(query)),
        }))
        .filter((g) => g.items.length > 0),
    [groups, query],
  );

  const toggle = (cat: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(cat)) n.delete(cat);
      else n.add(cat);
      return n;
    });

  return (
    <section className="grid gap-3" aria-label="Lista de precios">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Lista de precios</h1>
        <div className="flex gap-2 print:hidden">
          <Button
            type="button"
            variant="outline"
            onClick={() => setOpen(new Set(groups.map((g) => g.category)))}
          >
            Abrir todo
          </Button>
          <Button type="button" variant="outline" onClick={() => setOpen(new Set())}>
            Cerrar todo
          </Button>
          {canPrint && (
            <Button type="button" onClick={() => window.print()}>
              Imprimir / PDF
            </Button>
          )}
        </div>
      </div>
      <div className="print:hidden">
        <Input
          type="search"
          aria-label="Buscar en la lista de precios"
          placeholder="Buscar artículo o categoría…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {shown.length === 0 && (
        <p className="rounded-lg border bg-card p-6 text-center text-muted-foreground">
          No hay artículos que coincidan.
        </p>
      )}
      {shown.map((g) => {
        // Al buscar, las categorías con coincidencias se abren solas; al imprimir se abren todas.
        const isOpen = !!query || open.has(g.category);
        return (
          <div key={g.category} className="rounded-lg border bg-card break-inside-avoid">
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => toggle(g.category)}
              className="flex w-full items-center justify-between gap-2 p-3 text-left font-semibold print:pointer-events-none"
            >
              <span>
                {g.category}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  ({g.items.length})
                </span>
              </span>
              <span aria-hidden className="print:hidden">
                {isOpen ? "▲" : "▼"}
              </span>
            </button>
            <ul className={`divide-y border-t text-sm ${isOpen ? "" : "hidden print:block"}`}>
              {g.items.map((i) => (
                <li key={i.name} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span>{i.name}</span>
                  <span className="font-medium tabular-nums">{formatARS(i.unitPrice)}</span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
