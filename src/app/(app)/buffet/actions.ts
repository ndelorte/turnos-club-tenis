"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/server/action";
import { db } from "@/server/db";
import { clientBalance, type PayTarget } from "@/server/payments";
import {
  createTicket,
  createCatalogItem,
  deleteCatalogItem,
  listCatalog,
  settleBuffetSales,
  suggestItems,
  updateCatalogItem,
  voidSale,
} from "@/server/buffet";

/** Venta de uno o varios artículos (`items`), con un mismo medio o a cuenta de un cliente. */
export async function createSaleAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await createTicket(actor, input);
    return undefined;
  });
  if (r.ok) {
    revalidatePath("/buffet");
    revalidatePath("/caja");
    revalidatePath("/clientes");
  }
  return r;
}

/** Cobra ventas a cuenta (por ids o todas las de un cliente) con el medio elegido. */
export async function settleBuffetAction(
  input: unknown,
): Promise<ActionResult<{ count: number; total: number; cashClosed: boolean }>> {
  const r = await run((actor) => settleBuffetSales(actor, input));
  if (r.ok) {
    revalidatePath("/buffet");
    revalidatePath("/caja");
    revalidatePath("/clientes");
  }
  return r;
}

export async function voidSaleAction(id: string, reason?: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await voidSale(actor, id, reason);
    return undefined;
  });
  if (r.ok) {
    revalidatePath("/buffet");
    revalidatePath("/caja");
  }
  return r;
}

export async function suggestItemsAction(q: string) {
  return run((actor) => suggestItems(actor, q, 40));
}

export async function listCatalogAction() {
  return run((actor) => listCatalog(actor));
}

export async function updateCatalogItemAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await updateCatalogItem(actor, input);
    return undefined;
  });
  if (r.ok) {
    revalidatePath("/buffet");
    revalidatePath("/precios");
  }
  return r;
}

export async function deleteCatalogItemAction(id: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await deleteCatalogItem(actor, id);
    return undefined;
  });
  if (r.ok) {
    revalidatePath("/buffet");
    revalidatePath("/precios");
  }
  return r;
}

export async function createCatalogItemAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await createCatalogItem(actor, input);
    return undefined;
  });
  if (r.ok) {
    revalidatePath("/buffet");
    revalidatePath("/precios");
  }
  return r;
}

export interface ClientDebtView {
  id: string;
  name: string;
  phone: string | null;
  debt: number;
  breakdown: Record<"TURNOS" | "CLASES" | "TORNEOS" | "BUFFET", number>;
  /** Sólo lo que hoy suma a la deuda (owed > 0). */
  owing: {
    key: string;
    id: string;
    category: "TURNOS" | "CLASES" | "TORNEOS" | "BUFFET";
    type: string;
    date: string;
    startMin: number;
    owed: number;
    paid: number;
    pay: PayTarget | null;
  }[];
}

/** Deuda de un cliente para la búsqueda del buffet. */
export async function clientDebtAction(clientId: string) {
  return run(async (actor): Promise<ClientDebtView> => {
    const client = await db.client.findUnique({ where: { id: String(clientId) } });
    if (!client) throw new Error("Cliente inexistente.");
    const bal = await clientBalance(actor, client.id);
    return {
      id: client.id,
      name: client.name,
      phone: client.phone,
      debt: bal.debt,
      breakdown: bal.breakdown,
      owing: bal.items
        .filter((i) => i.owed > 0)
        .map((i) => ({
          key: `${i.category}-${i.bookingId}`,
          id: i.bookingId,
          category: i.category,
          type: i.type,
          date: i.date,
          startMin: i.startMin,
          owed: i.owed,
          paid: i.paid,
          pay: i.pay,
        })),
    };
  });
}
