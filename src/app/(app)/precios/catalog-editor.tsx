"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatARS, parseARS } from "@/lib/format";
import {
  createCatalogItemAction,
  deleteCatalogItemAction,
  listCatalogAction,
  updateCatalogItemAction,
} from "../buffet/actions";

type Item = {
  id: string;
  name: string;
  unitPrice: number;
  active: boolean;
  category: string | null;
};

const NO_CATEGORY = "Sin categoría";

/** Alta, edición (nombre, precio, categoría), ocultar y baja de artículos del catálogo del buffet (sólo ADMIN). */
export function CatalogEditor() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [catDrafts, setCatDrafts] = useState<Record<string, string>>({});
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [pending, start] = useTransition();
  // Alta de un artículo nuevo
  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [newCategory, setNewCategory] = useState("");

  function load() {
    start(async () => {
      const r = await listCatalogAction();
      if (r.ok) {
        setItems(r.data);
        setDrafts({});
        setCatDrafts({});
        setNameDrafts({});
      } else toast.error(r.error);
    });
  }

  function save(
    it: Item,
    patch: { name?: string; price?: number; active?: boolean; category?: string | null },
  ) {
    start(async () => {
      const r = await updateCatalogItemAction({
        id: it.id,
        ...(patch.name ? { name: patch.name } : {}),
        unitPrice: patch.price ?? it.unitPrice,
        active: patch.active ?? it.active,
        ...("category" in patch ? { category: patch.category } : {}),
      });
      if (r.ok) {
        toast.success("Artículo actualizado.");
        load();
        router.refresh();
      } else toast.error(r.error);
    });
  }

  function remove(it: Item) {
    if (!window.confirm(`¿Eliminar «${it.name}» de la lista de precios?`)) return;
    start(async () => {
      const r = await deleteCatalogItemAction(it.id);
      if (r.ok) {
        toast.success("Artículo eliminado.");
        load();
        router.refresh();
      } else toast.error(r.error);
    });
  }

  const categories = useMemo(
    () => [...new Set(items.map((i) => i.category).filter((c): c is string => !!c))].sort(),
    [items],
  );

  // Artículos filtrados por texto (nombre o categoría) y agrupados bajo su categoría.
  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const shown = items.filter(
      (i) => !q || i.name.toLowerCase().includes(q) || (i.category ?? "").toLowerCase().includes(q),
    );
    const map = new Map<string, Item[]>();
    for (const it of shown) {
      const key = it.category ?? NO_CATEGORY;
      map.set(key, [...(map.get(key) ?? []), it]);
    }
    return [...map.entries()].sort(([a], [b]) =>
      a === NO_CATEGORY ? 1 : b === NO_CATEGORY ? -1 : a.localeCompare(b, "es"),
    );
  }, [items, filter]);

  return (
    <section className="rounded-lg border bg-card p-4" aria-label="Catálogo del buffet">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Precios del buffet</h2>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (!adding && !open) {
                load();
                setOpen(true);
              }
              setAdding(!adding);
            }}
          >
            {adding ? "Cerrar alta" : "Agregar artículo"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (!open) load();
              setOpen(!open);
            }}
          >
            {open ? "Cerrar" : "Editar artículos"}
          </Button>
        </div>
      </div>

      {adding && (
        <form
          className="mt-3 grid gap-3 rounded-md border p-3 sm:grid-cols-[2fr_1fr_1fr_auto]"
          aria-label="Nuevo artículo"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await createCatalogItemAction({
                name: newName,
                unitPrice: parseARS(newPrice) ?? 0,
                category: newCategory || null,
              });
              if (r.ok) {
                toast.success("Artículo agregado.");
                setNewName("");
                setNewPrice("");
                load();
                router.refresh();
              } else toast.error(r.error);
            });
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="ci-name">Nombre</Label>
            <Input
              id="ci-name"
              value={newName}
              maxLength={80}
              onChange={(e) => setNewName(e.target.value)}
              required
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ci-price">Precio</Label>
            <Input
              id="ci-price"
              inputMode="numeric"
              value={newPrice}
              onChange={(e) => setNewPrice(e.target.value)}
              required
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ci-cat">Categoría</Label>
            <Input
              id="ci-cat"
              list="ci-cats"
              placeholder="ej. Bebidas"
              value={newCategory}
              maxLength={40}
              autoComplete="off"
              onChange={(e) => setNewCategory(e.target.value)}
            />
            <datalist id="ci-cats">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <Button type="submit" className="self-end" disabled={pending}>
            Agregar
          </Button>
        </form>
      )}

      {open && (
        <div className="mt-3 grid gap-3">
          <Input
            aria-label="Buscar artículo"
            placeholder="Buscar por nombre o categoría…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {groups.map(([category, list]) => (
            <section key={category} aria-label={category} className="grid gap-2">
              <h3 className="border-b pb-1 text-sm font-semibold text-muted-foreground">
                {category} ({list.length})
              </h3>
              <ul className="grid gap-2">
                {list.map((it) => {
                  const draft = drafts[it.id] ?? String(it.unitPrice);
                  const price = parseARS(draft);
                  const catDraft = catDrafts[it.id] ?? it.category ?? "";
                  const nameDraft = nameDrafts[it.id] ?? it.name;
                  const nameChanged = !!nameDraft.trim() && nameDraft.trim() !== it.name;
                  const priceChanged = price !== null && price > 0 && price !== it.unitPrice;
                  const catChanged = catDraft.trim() !== (it.category ?? "");
                  const changed = nameChanged || priceChanged || catChanged;
                  return (
                    <li key={it.id} className="flex flex-wrap items-center gap-2">
                      <div
                        className={`flex min-w-40 flex-1 items-center gap-1 ${it.active ? "" : "opacity-50"}`}
                      >
                        <Input
                          aria-label={`Nombre de ${it.name}`}
                          value={nameDraft}
                          maxLength={80}
                          onChange={(e) =>
                            setNameDrafts({ ...nameDrafts, [it.id]: e.target.value })
                          }
                        />
                        {!it.active && (
                          <span className="text-xs text-muted-foreground">(oculto)</span>
                        )}
                      </div>
                      <Input
                        aria-label={`Categoría de ${it.name}`}
                        list="ci-cats"
                        placeholder="Categoría"
                        className="w-36"
                        value={catDraft}
                        maxLength={40}
                        onChange={(e) => setCatDrafts({ ...catDrafts, [it.id]: e.target.value })}
                      />
                      <Input
                        aria-label={`Precio de ${it.name}`}
                        inputMode="numeric"
                        className="w-28"
                        value={draft}
                        onChange={(e) => setDrafts({ ...drafts, [it.id]: e.target.value })}
                      />
                      <Button
                        type="button"
                        disabled={!changed || pending || (price !== null && price <= 0)}
                        onClick={() =>
                          save(it, {
                            ...(nameChanged ? { name: nameDraft.trim() } : {}),
                            ...(priceChanged && price ? { price } : {}),
                            ...(catChanged ? { category: catDraft.trim() || null } : {}),
                          })
                        }
                      >
                        Guardar {priceChanged && price ? formatARS(price) : ""}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={pending}
                        onClick={() => save(it, { active: !it.active })}
                      >
                        {it.active ? "Ocultar" : "Mostrar"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="text-destructive"
                        disabled={pending}
                        onClick={() => remove(it)}
                      >
                        Eliminar
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {!groups.length && !pending && (
            <p className="text-sm text-muted-foreground">
              {items.length
                ? "Ningún artículo coincide con la búsqueda."
                : "Todavía no hay artículos."}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
