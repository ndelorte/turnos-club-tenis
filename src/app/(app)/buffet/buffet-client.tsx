"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
  type Role,
} from "@/domain/types";
import { ClientPicker, type PickedClient } from "@/components/client-picker";
import { useEnabledMethods } from "@/components/methods-context";
import { SettleBuffet } from "@/components/settle-buffet";
import { formatARS, parseARS } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SaleRow } from "@/server/buffet";
import { createSaleAction, suggestItemsAction, voidSaleAction } from "./actions";

type Line = { item: string; quantity: number; unitPrice: number };

/** Renglones de una misma venta (mismo `ticketId`) juntos, en el orden de la lista. */
function groupTickets(sales: SaleRow[]): SaleRow[][] {
  const out: SaleRow[][] = [];
  const byTicket = new Map<string, SaleRow[]>();
  for (const s of sales) {
    if (!s.ticketId) {
      out.push([s]);
      continue;
    }
    const g = byTicket.get(s.ticketId);
    if (g) g.push(s);
    else {
      const ng = [s];
      byTicket.set(s.ticketId, ng);
      out.push(ng);
    }
  }
  return out;
}

export function BuffetClient({
  role,
  data,
  canSell,
  lookup,
}: {
  role: Role;
  data: {
    sales: SaleRow[];
    total: number | null;
    byMethod: Record<string, number> | null;
    pendingTotal: number | null;
  };
  canSell: boolean;
  /** Buscador de deuda: se muestra después del formulario de venta. */
  lookup?: ReactNode;
}) {
  const methods = useEnabledMethods();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [item, setItem] = useState("");
  const [qty, setQty] = useState("1");
  const [price, setPrice] = useState("");
  const [method, setMethod] = useState("EFECTIVO");
  const [debtor, setDebtor] = useState<PickedClient | null>(null);
  // Artículos ya agregados a esta venta (varios artículos de una vez); el renglón de arriba es el
  // que se está cargando y también entra al registrar.
  const [cart, setCart] = useState<Line[]>([]);
  const onAccount = method === "A_CUENTA";
  const [options, setOptions] = useState<
    { item: string; unitPrice: number; category: string | null }[]
  >([]);
  // Lista desplegable de artículos: se filtra mientras se escribe.
  const [listOpen, setListOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const itemRef = useRef<HTMLInputElement>(null);
  // Tras registrar una venta el foco vuelve a «Artículo» sin abrir la lista (se abre al escribir).
  const quietFocus = useRef(false);

  useEffect(() => {
    const t = setTimeout(async () => {
      const r = await suggestItemsAction(item);
      if (r.ok) setOptions(r.data);
      setActive(-1);
    }, 150);
    return () => clearTimeout(t);
  }, [item]);

  function pick(o: { item: string; unitPrice: number }) {
    setItem(o.item);
    setPrice(String(o.unitPrice));
    setQty((q) => q || "1");
    setListOpen(false);
    setActive(-1);
  }

  const current: Line | null = item.trim()
    ? { item: item.trim(), quantity: parseARS(qty) ?? 0, unitPrice: parseARS(price) ?? 0 }
    : null;
  const lines = current ? [...cart, current] : cart;
  const total = lines.reduce((a, l) => a + l.quantity * l.unitPrice, 0);

  function clearLine() {
    setItem("");
    setQty("1");
    setPrice("");
    quietFocus.current = true;
    itemRef.current?.focus();
  }

  function addToCart() {
    if (!current) return toast.error("Ingresá el artículo.");
    if (current.quantity < 1) return toast.error("La cantidad mínima es 1.");
    if (current.unitPrice < 1) return toast.error("El precio debe ser mayor a 0.");
    setCart((c) => [...c, current]);
    clearLine();
  }

  return (
    <div className="grid gap-4">
      {canSell && (
        <form
          className="grid gap-3 rounded-lg border bg-card p-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await createSaleAction({
                items: lines,
                ...(onAccount
                  ? { onAccount: true, clientId: debtor?.id ?? null }
                  : { method, clientId: debtor?.id ?? null }),
              });
              if (r.ok) {
                toast.success(onAccount ? "Venta cargada a la cuenta." : "Venta registrada.");
                setDebtor(null);
                setCart([]);
                clearLine();
                router.refresh();
              } else toast.error(r.error);
            });
          }}
        >
          <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_1fr]">
            <div className="relative grid gap-2">
              <Label htmlFor="bf-item">Artículo</Label>
              <Input
                id="bf-item"
                ref={itemRef}
                role="combobox"
                aria-expanded={listOpen}
                aria-controls="bf-items"
                aria-autocomplete="list"
                aria-activedescendant={
                  listOpen && active >= 0 && options[active] ? `bf-opt-${active}` : undefined
                }
                value={item}
                autoComplete="off"
                onFocus={() => {
                  if (quietFocus.current) quietFocus.current = false;
                  else setListOpen(true);
                }}
                onBlur={() => setTimeout(() => setListOpen(false), 120)}
                onChange={(e) => {
                  setItem(e.target.value);
                  setListOpen(true);
                  const hit = options.find(
                    (o) => o.item.toLowerCase() === e.target.value.toLowerCase(),
                  );
                  if (hit && !price) setPrice(String(hit.unitPrice));
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" && options.length) {
                    e.preventDefault();
                    setListOpen(true);
                    setActive((a) => (a + 1) % options.length);
                  } else if (e.key === "ArrowUp" && options.length) {
                    e.preventDefault();
                    setActive((a) => (a <= 0 ? options.length - 1 : a - 1));
                  } else if (e.key === "Enter" && listOpen && active >= 0 && options[active]) {
                    e.preventDefault(); // elegir el artículo marcado; no registra la venta
                    pick(options[active]);
                  } else if (e.key === "Escape") setListOpen(false);
                }}
                required={cart.length === 0}
              />
              {listOpen && options.length > 0 && (
                <ul
                  id="bf-items"
                  role="listbox"
                  aria-label="Artículos"
                  className="absolute left-0 right-0 top-full z-30 mt-1 max-h-64 overflow-auto rounded-md border bg-card text-sm shadow-lg"
                >
                  {options.map((o, i) => (
                    <li
                      key={o.item}
                      id={`bf-opt-${i}`}
                      role="option"
                      aria-selected={i === active}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2 px-3 py-2 pointer-coarse:py-3",
                        i === active ? "bg-accent" : "hover:bg-accent",
                      )}
                      // mousedown: se elige antes de que el campo pierda el foco
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pick(o);
                      }}
                    >
                      <span>
                        {o.item}
                        {o.category && (
                          <span className="ml-2 text-xs text-muted-foreground">{o.category}</span>
                        )}
                      </span>
                      <span className="font-medium">{formatARS(o.unitPrice)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="bf-qty">Cantidad</Label>
              <Input
                id="bf-qty"
                inputMode="numeric"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                required={!!current}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="bf-price">Precio unitario</Label>
              <Input
                id="bf-price"
                inputMode="numeric"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                required={!!current}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="bf-method">Medio de pago</Label>
              <Select id="bf-method" value={method} onChange={(e) => setMethod(e.target.value)}>
                {methods.map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
                <option value="A_CUENTA">Fiado (queda en deuda de un cliente)</option>
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="pointer-coarse:h-11"
              onClick={addToCart}
            >
              + Agregar otro artículo
            </Button>
            {cart.length > 0 && (
              <span className="text-sm text-muted-foreground">
                {cart.length} {cart.length === 1 ? "artículo agregado" : "artículos agregados"}
              </span>
            )}
          </div>
          {cart.length > 0 && (
            <ul className="divide-y rounded-md border text-sm" aria-label="Artículos de esta venta">
              {cart.map((l, i) => (
                <li key={i} className="flex items-center justify-between gap-2 px-3 py-1.5">
                  <span>
                    {l.quantity} × {l.item} · {formatARS(l.quantity * l.unitPrice)}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="pointer-coarse:h-11"
                    aria-label={`Quitar ${l.item}`}
                    onClick={() => setCart((c) => c.filter((_, j) => j !== i))}
                  >
                    Quitar
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {onAccount && (
            <div className="grid gap-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950">
              <p className="text-sm font-medium">
                Fiado: la venta no se cobra ahora y queda como deuda del cliente.
              </p>
              <ClientPicker
                id="bf-client"
                label="Cliente que debe"
                value={debtor}
                onChange={setDebtor}
              />
              <p className="text-xs">
                Se cobra después desde esta lista (botón «Cobrar») o desde la ficha del cliente.
              </p>
            </div>
          )}
          {!onAccount && (
            <ClientPicker
              id="bf-client-paid"
              label="Cliente (opcional, para que figure en la venta)"
              value={debtor}
              onChange={setDebtor}
            />
          )}
          <p className="text-xs text-muted-foreground">
            Enter registra la venta (con todos los artículos agregados).
          </p>
          {/* En celular la barra de total queda fija sobre la navegación inferior. */}
          <div className="sticky bottom-[calc(var(--bottom-nav-h)+env(safe-area-inset-bottom))] z-20 -mx-4 -mb-4 flex items-center justify-between gap-2 rounded-b-lg border-t bg-card px-4 py-3 sm:static sm:z-auto sm:m-0 sm:border-0 sm:p-0">
            <p className="text-lg font-semibold">Total: {formatARS(total)}</p>
            <Button
              type="submit"
              size="lg"
              disabled={pending || lines.length === 0 || (onAccount && !debtor)}
            >
              {onAccount ? "Fiar al cliente" : "Registrar venta"}
            </Button>
          </div>
        </form>
      )}

      {lookup}

      {role === "ADMIN" && data.total !== null && (
        <section className="grid gap-2 rounded-lg border bg-card p-4" aria-label="Totales">
          <p className="text-sm text-muted-foreground">
            Cobrado en el día (sin anuladas ni a cuenta pendientes)
          </p>
          <p className="text-2xl font-bold" data-testid="buffet-total">
            {formatARS(data.total)}
          </p>
          <p className="text-sm text-muted-foreground">
            {PAYMENT_METHODS.map(
              (m) => `${PAYMENT_METHOD_LABELS[m]}: ${formatARS(data.byMethod?.[m] ?? 0)}`,
            ).join(" · ")}
          </p>
          {(data.pendingTotal ?? 0) > 0 && (
            <p className="text-sm text-muted-foreground" data-testid="buffet-pending">
              A cuenta sin cobrar (vendido en el día): {formatARS(data.pendingTotal ?? 0)}
            </p>
          )}
        </section>
      )}

      <section className="rounded-lg border bg-card" aria-label="Ventas">
        <h2 className="border-b p-3 font-semibold">Ventas ({data.sales.length})</h2>
        {data.sales.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">Todavía no hay ventas.</p>
        ) : (
          <ul className="divide-y text-sm">
            {groupTickets(data.sales).map((g) => {
              const s = g[0];
              const owed = g.filter((x) => !x.paid && !x.voided);
              return (
                <li key={s.id} className="grid gap-1 px-3 py-2">
                  {g.length > 1 && (
                    <p className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">
                        Venta de {g.length} artículos ·{" "}
                        {formatARS(g.reduce((a, x) => a + (x.voided ? 0 : x.total), 0))}
                      </span>
                      {owed.length > 1 && (
                        <SettleBuffet
                          saleIds={owed.map((x) => x.id)}
                          label="Cobrar todo"
                          total={owed.reduce((a, x) => a + x.total, 0)}
                        />
                      )}
                    </p>
                  )}
                  <ul className={cn("grid gap-1", g.length > 1 && "border-l-2 pl-3")}>
                    {g.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2">
                        <span className={cn(s.voided && "text-muted-foreground line-through")}>
                          {s.quantity} × {s.item} · {formatARS(s.total)} ·{" "}
                          {s.paid ? PAYMENT_METHOD_LABELS[s.method as PaymentMethod] : "A cuenta"}
                          {s.clientName ? (
                            <span className="font-medium"> · {s.clientName}</span>
                          ) : (
                            <span className="text-muted-foreground"> · Mostrador</span>
                          )}
                          <span className="ml-2 text-xs text-muted-foreground">
                            {new Date(s.createdAt).toLocaleTimeString("es-AR", {
                              timeZone: "America/Argentina/Buenos_Aires",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}{" "}
                            · {s.createdByName}
                          </span>
                          {s.voided && (
                            <span className="ml-2 text-xs font-semibold text-destructive">
                              ANULADA
                            </span>
                          )}
                        </span>
                        {!s.paid && !s.voided && (
                          <SettleBuffet saleIds={[s.id]} label="Cobrar" total={s.total} />
                        )}
                        {!s.voided && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="pointer-coarse:h-11"
                            disabled={pending}
                            onClick={() => {
                              const reason = window.prompt("Motivo de la anulación (opcional):");
                              if (reason === null) return;
                              start(async () => {
                                const r = await voidSaleAction(s.id, reason || undefined);
                                if (r.ok) {
                                  toast.success("Venta anulada.");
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
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
