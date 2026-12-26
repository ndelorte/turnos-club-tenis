"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { formatDateShort, minToHHmm } from "@/domain/time";
import { DEBT_CATEGORY_LABELS, balanceItemLabel } from "@/lib/debt-labels";
import { formatARS } from "@/lib/format";
import { cn } from "@/lib/utils";

type Category = keyof typeof DEBT_CATEGORY_LABELS;

export type HistoryItem = {
  key: string;
  date: string;
  startMin: number;
  endMin: number;
  type: string;
  status: string;
  due: number;
  paid: number;
  owed: number;
  category: Category;
};

/** Historial del cliente (turnos, clases, torneos y buffet) filtrable por tipo y por deuda. */
export function ClientHistory({ items }: { items: HistoryItem[] }) {
  const [cat, setCat] = useState<Category | "TODOS">("TODOS");
  const [onlyDebt, setOnlyDebt] = useState(false);
  const shown = items.filter(
    (i) => (cat === "TODOS" || i.category === cat) && (!onlyDebt || i.owed > 0),
  );
  const chip = (active: boolean) =>
    cn(
      "rounded-full border px-3 py-1 text-xs",
      active ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-accent",
    );
  return (
    <section className="rounded-lg border bg-card">
      <h2 className="border-b p-3 font-semibold">Historial ({shown.length})</h2>
      <div className="flex flex-wrap items-center gap-2 border-b p-3" aria-label="Filtros">
        <button type="button" className={chip(cat === "TODOS")} onClick={() => setCat("TODOS")}>
          Todo
        </button>
        {(Object.keys(DEBT_CATEGORY_LABELS) as Category[]).map((k) => (
          <button key={k} type="button" className={chip(cat === k)} onClick={() => setCat(k)}>
            {DEBT_CATEGORY_LABELS[k]}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            className="size-4"
            checked={onlyDebt}
            onChange={(e) => setOnlyDebt(e.target.checked)}
          />
          Sólo con deuda
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">Sin movimientos.</p>
      ) : (
        <ul className="divide-y text-sm">
          {shown.map((i) => (
            <li key={i.key} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <span>
                <span className="font-medium">{formatDateShort(i.date)}</span>
                {i.startMin !== i.endMin &&
                  ` ${minToHHmm(i.startMin)}–${minToHHmm(i.endMin)}`} · {balanceItemLabel(i.type)}
                {i.status !== "CONFIRMADO" && (
                  <Badge variant="secondary" className="ml-2">
                    {i.status === "LIBERADO" ? "Liberado" : "Cancelado"}
                  </Badge>
                )}
              </span>
              <span
                className={i.owed > 0 ? "font-semibold text-destructive" : "text-muted-foreground"}
              >
                {formatARS(i.paid)} / {formatARS(i.due)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
