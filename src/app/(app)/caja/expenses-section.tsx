"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type ExpenseCategory,
  type PaymentMethod,
} from "@/domain/types";
import { formatARS, parseARS } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ExpenseRow } from "@/server/expenses";
import { createExpenseAction, voidExpenseAction } from "./actions";

/** Gastos del período: alta y lista. Se muestran aparte de las entradas, sin restarlas. */
export function ExpensesSection({
  expenses,
  today,
}: {
  expenses: { total: number; byMethod: Record<string, number>; items: ExpenseRow[] };
  today: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [date, setDate] = useState(today);
  const [concept, setConcept] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<string>("EFECTIVO");
  const [category, setCategory] = useState<string>("OTROS");

  return (
    <section className="rounded-lg border bg-card" aria-label="Gastos">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b p-3">
        <h2 className="font-semibold">Gastos ({expenses.items.length})</h2>
        <p className="text-sm text-muted-foreground">
          Total de gastos:{" "}
          <span className="font-semibold text-foreground" data-testid="caja-gastos-total">
            {formatARS(expenses.total)}
          </span>
          {" · "}
          {PAYMENT_METHODS.map(
            (m) => `${PAYMENT_METHOD_LABELS[m]}: ${formatARS(expenses.byMethod[m] ?? 0)}`,
          ).join(" · ")}
        </p>
      </div>
      <form
        className="grid gap-3 border-b p-3 sm:grid-cols-[1fr_2fr_1fr_1fr_1fr_auto]"
        aria-label="Nuevo gasto"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await createExpenseAction({
              date,
              concept,
              amount: parseARS(amount) ?? 0,
              method,
              category,
            });
            if (r.ok) {
              toast.success("Gasto anotado.");
              setConcept("");
              setAmount("");
              router.refresh();
            } else toast.error(r.error);
          });
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="ex-date">Fecha</Label>
          <Input
            id="ex-date"
            type="date"
            value={date}
            max={today}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ex-concept">Concepto</Label>
          <Input
            id="ex-concept"
            value={concept}
            maxLength={120}
            onChange={(e) => setConcept(e.target.value)}
            required
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ex-amount">Monto</Label>
          <Input
            id="ex-amount"
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ex-method">Medio</Label>
          <Select id="ex-method" value={method} onChange={(e) => setMethod(e.target.value)}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {PAYMENT_METHOD_LABELS[m]}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ex-cat">Categoría</Label>
          <Select id="ex-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" className="self-end" disabled={pending}>
          Anotar gasto
        </Button>
      </form>
      {expenses.items.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">No hay gastos en el período.</p>
      ) : (
        <ul className="divide-y text-sm">
          {expenses.items.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className={cn(x.voided && "text-muted-foreground line-through")}>
                {x.date.split("-").reverse().join("/")} · {x.concept} ·{" "}
                {EXPENSE_CATEGORY_LABELS[x.category as ExpenseCategory] ?? x.category} ·{" "}
                {PAYMENT_METHOD_LABELS[x.method as PaymentMethod]} ·{" "}
                <span className="font-medium">{formatARS(x.amount)}</span>
                <span className="ml-2 text-xs text-muted-foreground">{x.createdByName}</span>
                {x.voided && (
                  <span className="ml-2 text-xs font-semibold text-destructive">ANULADO</span>
                )}
              </span>
              {!x.voided && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="pointer-coarse:h-11"
                  disabled={pending}
                  onClick={() => {
                    const reason = window.prompt("Motivo de la anulación (opcional):");
                    if (reason === null) return;
                    start(async () => {
                      const r = await voidExpenseAction(x.id, reason || undefined);
                      if (r.ok) {
                        toast.success("Gasto anulado.");
                        router.refresh();
                      } else toast.error(r.error);
                    });
                  }}
                >
                  Anular
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
