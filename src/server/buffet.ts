import { randomUUID } from "node:crypto";
import { z } from "zod";
import { clubDayRange, todayInClub } from "@/domain/time";
import { PAYMENT_METHODS } from "@/domain/types";
import { db, writeTx } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAdmin, assertAuthenticated } from "./auth";
import type { ServiceOpts } from "./bookings";
import { notFound, validation } from "./errors";
import { closedCashOn, paidAtFor, paidOnSchema } from "./payments";
import { assertMethodEnabled } from "./settings";
import { parseInput } from "./validate";

const lineSchema = z.object({
  item: z.string().trim().min(1, "Ingresá el artículo.").max(80),
  quantity: z
    .number()
    .int("La cantidad debe ser un entero.")
    .min(1, "La cantidad mínima es 1.")
    .max(1000),
  unitPrice: z
    .number()
    .int("El precio debe ser un entero.")
    .min(1, "El precio debe ser mayor a 0."),
});

/** Hasta cuántos artículos distintos entran en una misma venta. */
export const MAX_SALE_ITEMS = 30;

const paySchema = {
  /** Medio con el que se cobra en el momento. No va si la venta queda «a cuenta». */
  method: z.enum(PAYMENT_METHODS).optional().nullable(),
  /** Venta «a cuenta» (fiado): se carga a `clientId` y se cobra después. */
  onAccount: z.boolean().optional().default(false),
  clientId: z.string().min(1).optional().nullable(),
};

type PayFields = { onAccount: boolean; clientId?: string | null; method?: string | null };
function checkPay(d: PayFields, ctx: z.RefinementCtx) {
  if (d.onAccount && !d.clientId)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Elegí a qué cliente se le carga la venta a cuenta.",
      path: ["clientId"],
    });
  if (!d.onAccount && !d.method)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Elegí el medio de pago.",
      path: ["method"],
    });
}

const saleSchema = lineSchema.extend(paySchema).superRefine(checkPay);
const ticketSchema = z
  .object({
    items: z
      .array(lineSchema)
      .min(1, "Agregá al menos un artículo.")
      .max(MAX_SALE_ITEMS, `Hasta ${MAX_SALE_ITEMS} artículos por venta.`),
    ...paySchema,
  })
  .superRefine(checkPay);

/**
 * Registra una venta del buffet de un solo artículo. El total lo calcula el servidor (cantidad × precio).
 * - Cobrada al momento: `paid`, `paidAt` = ahora y `paidMethod` = medio (entra en caja hoy).
 * - «A cuenta»: `paid=false`, sin medio, cargada a un cliente. No entra en caja hasta cobrarla
 *   (`settleBuffetSales`).
 */
export async function createSale(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const { item, quantity, unitPrice, ...pay } = parseInput(saleSchema, input);
  const [sale] = await createTicketTx(actor, [{ item, quantity, unitPrice }], pay);
  return sale;
}

/**
 * Venta con varios artículos de una vez (mismo medio, o toda a cuenta del mismo cliente). Cada
 * artículo queda como un renglón propio (`BuffetSale`, con su total) y todos comparten `ticketId`:
 * la caja, el fiado y la anulación siguen funcionando por renglón. Todo o nada.
 */
export async function createTicket(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const { items, ...pay } = parseInput(ticketSchema, input);
  const sales = await createTicketTx(actor, items, pay);
  return { sales, total: sales.reduce((a, x) => a + x.total, 0) };
}

async function createTicketTx(
  actor: SessionUser,
  lines: z.infer<typeof lineSchema>[],
  d: {
    onAccount: boolean;
    clientId?: string | null;
    method?: (typeof PAYMENT_METHODS)[number] | null;
  },
) {
  return writeTx(async (tx) => {
    if (d.clientId && !(await tx.client.findUnique({ where: { id: d.clientId } })))
      throw validation("El cliente elegido no existe.");
    if (!d.onAccount) await assertMethodEnabled(d.method!, tx);
    const now = new Date();
    const ticketId = lines.length > 1 ? randomUUID() : null;
    const sales = [];
    for (const line of lines) {
      const sale = await tx.buffetSale.create({
        data: {
          ticketId,
          item: line.item,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          total: line.quantity * line.unitPrice,
          createdAt: now,
          createdById: actor.id,
          clientId: d.clientId ?? null,
          ...(d.onAccount
            ? { method: null, paid: false, paidAt: null, paidMethod: null, paidById: null }
            : {
                method: d.method!,
                paid: true,
                paidAt: now,
                paidMethod: d.method!,
                paidById: actor.id,
              }),
        },
      });
      // Catálogo para la carga rápida: último precio + frecuencia de uso.
      const key = line.item.toLowerCase();
      await tx.buffetItem.upsert({
        where: { key },
        update: {
          unitPrice: line.unitPrice,
          name: line.item,
          uses: { increment: 1 },
          active: true,
        },
        create: { key, name: line.item, unitPrice: line.unitPrice, uses: 1 },
      });
      await audit(tx, actor.id, "BUFFET_SALE_CREATE", "BuffetSale", sale.id, {
        item: sale.item,
        quantity: sale.quantity,
        unitPrice: sale.unitPrice,
        total: sale.total,
        method: sale.method,
        onAccount: d.onAccount,
        clientId: sale.clientId,
        ...(ticketId ? { ticketId } : {}),
      });
      sales.push(sale);
    }
    return sales;
  });
}

const settleSchema = z
  .object({
    saleIds: z.array(z.string().min(1)).min(1).max(500).optional(),
    clientId: z.string().min(1).optional(),
    method: z.enum(PAYMENT_METHODS),
    /** Fecha de pago elegida (por defecto, ahora). */
    paidOn: paidOnSchema,
  })
  .refine((d) => !!d.saleIds !== !!d.clientId, {
    message: "Indicá las ventas a cobrar o el cliente (no ambos).",
  });

/**
 * Cobra ventas «a cuenta» pendientes: por ids o todas las de un cliente. Marca `paid`, `paidAt` = ahora
 * (o el día elegido en `paidOn`) y `paidMethod`; suman a la caja del día del cobro, no al de la venta.
 * Cualquier usuario autenticado puede cobrar. Las anuladas y las ya cobradas no se pueden cobrar.
 */
export async function settleBuffetSales(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const d = parseInput(settleSchema, input);
  return writeTx(async (tx) => {
    await assertMethodEnabled(d.method, tx);
    const rows = await tx.buffetSale.findMany({
      where: d.saleIds
        ? { id: { in: d.saleIds } }
        : { clientId: d.clientId, paid: false, voided: false },
    });
    if (d.saleIds) {
      if (rows.length !== new Set(d.saleIds).size) throw notFound("La venta");
      if (rows.some((r) => r.voided)) throw validation("Hay ventas anuladas: no se pueden cobrar.");
      if (rows.some((r) => r.paid)) throw validation("Alguna venta ya está cobrada.");
    }
    if (!rows.length) throw validation("No hay ventas a cuenta pendientes para cobrar.");
    const now = d.paidOn ? paidAtFor(d.paidOn) : new Date();
    // Condición en el update: dos cobros simultáneos no cobran dos veces la misma venta.
    const r = await tx.buffetSale.updateMany({
      where: { id: { in: rows.map((x) => x.id) }, paid: false, voided: false },
      data: { paid: true, paidAt: now, paidMethod: d.method, paidById: actor.id },
    });
    if (r.count !== rows.length)
      throw validation("Alguna venta ya fue cobrada. Recargá e intentá de nuevo.");
    const total = rows.reduce((a, x) => a + x.total, 0);
    for (const x of rows)
      await audit(tx, actor.id, "BUFFET_SALE_SETTLE", "BuffetSale", x.id, {
        total: x.total,
        item: x.item,
        clientId: x.clientId,
        method: d.method,
        ...(d.paidOn ? { paidOn: d.paidOn } : {}),
      });
    return {
      count: rows.length,
      total,
      cashClosed: d.paidOn ? await closedCashOn(tx, now) : false,
    };
  });
}

/** Anula una venta (cualquier rol). Nunca se borra; queda en la auditoría. */
export async function voidSale(actor: SessionUser, saleId: string, reason?: string) {
  assertAuthenticated(actor);
  return writeTx(async (tx) => {
    const s = await tx.buffetSale.findUnique({ where: { id: saleId } });
    if (!s) throw notFound("La venta");
    if (s.voided) throw validation("La venta ya está anulada.");
    await tx.buffetSale.update({
      where: { id: s.id },
      data: { voided: true, voidedById: actor.id, voidedAt: new Date() },
    });
    await audit(tx, actor.id, "BUFFET_SALE_VOID", "BuffetSale", s.id, {
      total: s.total,
      item: s.item,
      reason: reason ?? null,
    });
    return { id: s.id };
  });
}

export interface SaleRow {
  id: string;
  /** Renglones de una misma venta de varios artículos comparten este id. */
  ticketId: string | null;
  item: string;
  quantity: number;
  unitPrice: number;
  total: number;
  /** Medio con el que se cobró; null mientras la venta está a cuenta. */
  method: string | null;
  voided: boolean;
  createdAt: string;
  createdByName: string;
  clientId: string | null;
  clientName: string | null;
  paid: boolean;
  paidAt: string | null;
}

/**
 * Ventas de un día (hora del club): las vendidas ese día y las cobradas ese día (un fiado cobrado
 * hoy aparece hoy). RECEPCION ve sólo las que vendió o cobró ella, de hoy; ADMIN ve cualquier fecha
 * y recibe los totales: la plata cuenta por `paidAt`/`paidMethod` (cuando se cobra), sin anuladas ni
 * pendientes.
 */
export async function listSales(
  actor: SessionUser,
  date?: string,
  opts: ServiceOpts = {},
): Promise<{
  date: string;
  sales: SaleRow[];
  total: number | null;
  byMethod: Record<string, number> | null;
  /** Total a cuenta sin cobrar (informativo, no es caja). */
  pendingTotal: number | null;
}> {
  assertAuthenticated(actor);
  const today = todayInClub(opts.now);
  const isAdmin = actor.role === "ADMIN";
  const day = isAdmin && date ? date : today;
  const { from, to } = clubDayRange(day);
  const rows = await db.buffetSale.findMany({
    where: {
      AND: [
        {
          OR: [{ createdAt: { gte: from, lt: to } }, { paid: true, paidAt: { gte: from, lt: to } }],
        },
        ...(isAdmin ? [] : [{ OR: [{ createdById: actor.id }, { paidById: actor.id }] }]),
      ],
    },
    include: { createdBy: true, client: true },
    orderBy: { createdAt: "desc" },
  });
  const sales: SaleRow[] = rows.map((s) => ({
    id: s.id,
    ticketId: s.ticketId,
    item: s.item,
    quantity: s.quantity,
    unitPrice: s.unitPrice,
    total: s.total,
    method: s.paidMethod ?? s.method,
    voided: s.voided,
    createdAt: s.createdAt.toISOString(),
    createdByName: s.createdBy.name,
    clientId: s.clientId,
    clientName: s.client?.name ?? null,
    paid: s.paid,
    paidAt: s.paidAt?.toISOString() ?? null,
  }));
  if (!isAdmin) return { date: day, sales, total: null, byMethod: null, pendingTotal: null };
  const byMethod: Record<string, number> = {};
  let total = 0;
  let pendingTotal = 0;
  for (const s of rows) {
    if (s.voided) continue;
    if (!s.paid) {
      pendingTotal += s.total;
      continue;
    }
    // Sólo lo cobrado dentro del día (un fiado vendido hoy y cobrado mañana no suma hoy).
    if (!s.paidAt || s.paidAt < from || s.paidAt >= to || !s.paidMethod) continue;
    total += s.total;
    byMethod[s.paidMethod] = (byMethod[s.paidMethod] ?? 0) + s.total;
  }
  return { date: day, sales, total, byMethod, pendingTotal };
}

/** Artículos del catálogo (más usados primero) con su último precio, para autocompletar y chips. */
export async function suggestItems(actor: SessionUser, query = "", limit = 10) {
  assertAuthenticated(actor);
  const q = query.trim().toLowerCase();
  const rows = await db.buffetItem.findMany({
    where: { active: true, ...(q ? { key: { contains: q, mode: "insensitive" } } : {}) },
    orderBy: [{ uses: "desc" }, { name: "asc" }],
    take: limit,
  });
  return rows.map((r) => ({
    item: r.name,
    unitPrice: r.unitPrice,
    uses: r.uses,
    category: r.category,
  }));
}

/** Alta/actualización de un artículo del catálogo (importación de la planilla). Idempotente. */
export async function upsertCatalogItem(actor: SessionUser, name: string, unitPrice: number) {
  assertAdmin(actor);
  const item = name.trim();
  if (!item || !Number.isInteger(unitPrice) || unitPrice < 0)
    throw validation("Artículo inválido.");
  const key = item.toLowerCase();
  const existing = await db.buffetItem.findUnique({ where: { key } });
  if (existing) return { created: false };
  await db.buffetItem.create({ data: { key, name: item, unitPrice } });
  return { created: true };
}

/** Ventas a cuenta sin cobrar ni anular de un cliente (más antiguas primero). */
export async function listPendingSales(actor: SessionUser, clientId: string) {
  assertAuthenticated(actor);
  const rows = await db.buffetSale.findMany({
    where: { clientId, paid: false, voided: false },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((s) => ({
    id: s.id,
    item: s.item,
    quantity: s.quantity,
    unitPrice: s.unitPrice,
    total: s.total,
    createdAt: s.createdAt.toISOString(),
  }));
}

/** Lista de precios: artículos activos agrupados por categoría (la lee cualquier rol). */
export async function listPriceList(actor: SessionUser) {
  assertAuthenticated(actor);
  const rows = await db.buffetItem.findMany({
    where: { active: true },
    orderBy: [{ name: "asc" }],
  });
  const groups = new Map<string, { name: string; unitPrice: number }[]>();
  for (const r of rows) {
    const cat = r.category?.trim() || "Sin categoría";
    groups.set(cat, [...(groups.get(cat) ?? []), { name: r.name, unitPrice: r.unitPrice }]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) =>
      a === "Sin categoría" ? 1 : b === "Sin categoría" ? -1 : a.localeCompare(b, "es"),
    )
    .map(([category, items]) => ({ category, items }));
}

/** Catálogo completo (activos e inactivos) para que el ADMIN edite precios. */
export async function listCatalog(actor: SessionUser) {
  assertAdmin(actor);
  const rows = await db.buffetItem.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    unitPrice: r.unitPrice,
    active: r.active,
    category: r.category,
  }));
}

const categorySchema = z
  .string()
  .trim()
  .max(40, "La categoría admite hasta 40 caracteres.")
  .optional()
  .nullable()
  .transform((v) => v || null);

const catalogCreateSchema = z.object({
  name: z.string().trim().min(1, "Ingresá el nombre del artículo.").max(80),
  unitPrice: z
    .number()
    .int("El precio debe ser un entero.")
    .min(1, "El precio debe ser mayor a 0."),
  category: categorySchema,
});

/** Alta de un artículo del catálogo con su categoría (sólo ADMIN). Si ya existe, avisa. */
export async function createCatalogItem(actor: SessionUser, input: unknown) {
  assertAdmin(actor);
  const d = parseInput(catalogCreateSchema, input);
  return writeTx(async (tx) => {
    const key = d.name.toLowerCase();
    const existing = await tx.buffetItem.findUnique({ where: { key } });
    if (existing)
      throw validation(
        existing.active
          ? "Ya existe un artículo con ese nombre."
          : "Ya existe un artículo con ese nombre, está oculto: mostralo desde «Editar artículos» en Precios.",
      );
    const item = await tx.buffetItem.create({
      data: { key, name: d.name, unitPrice: d.unitPrice, category: d.category },
    });
    await audit(tx, actor.id, "BUFFET_ITEM_CREATE", "BuffetItem", item.id, {
      name: item.name,
      unitPrice: item.unitPrice,
      category: item.category,
    });
    return { id: item.id };
  });
}

const catalogUpdateSchema = z.object({
  id: z.string().min(1),
  /** undefined = no cambia el nombre. */
  name: z.string().trim().min(1, "Ingresá el nombre del artículo.").max(80).optional(),
  unitPrice: z
    .number()
    .int("El precio debe ser un entero.")
    .min(1, "El precio debe ser mayor a 0."),
  active: z.boolean().optional(),
  /** undefined = no cambia; null o vacío = sin categoría. */
  category: categorySchema,
});

/**
 * Cambia el precio, la categoría y/o activa/desactiva un artículo del catálogo. Sólo ADMIN.
 * No toca ventas ya registradas: cada venta guarda su propio precio unitario.
 */
export async function updateCatalogItem(actor: SessionUser, input: unknown) {
  assertAdmin(actor);
  const d = parseInput(catalogUpdateSchema, input);
  return writeTx(async (tx) => {
    const before = await tx.buffetItem.findUnique({ where: { id: d.id } });
    if (!before) throw notFound("El artículo");
    const key = d.name?.toLowerCase();
    if (key && key !== before.key) {
      const clash = await tx.buffetItem.findUnique({ where: { key } });
      if (clash) throw validation("Ya existe otro artículo con ese nombre.");
    }
    const after = await tx.buffetItem.update({
      where: { id: d.id },
      data: {
        ...(d.name ? { name: d.name, key } : {}),
        unitPrice: d.unitPrice,
        ...(d.active === undefined ? {} : { active: d.active }),
        ...(input && typeof input === "object" && "category" in input
          ? { category: d.category }
          : {}),
      },
    });
    await audit(tx, actor.id, "BUFFET_ITEM_UPDATE", "BuffetItem", d.id, {
      name: { from: before.name, to: after.name },
      unitPrice: { from: before.unitPrice, to: after.unitPrice },
      active: { from: before.active, to: after.active },
      category: { from: before.category, to: after.category },
    });
    return { id: after.id, unitPrice: after.unitPrice, active: after.active };
  });
}

/**
 * Elimina un artículo del catálogo (sólo ADMIN). Es sólo la entrada de la lista de precios:
 * las ventas ya registradas guardan su propio nombre y precio y no se tocan. Queda auditado.
 */
export async function deleteCatalogItem(actor: SessionUser, id: string) {
  assertAdmin(actor);
  return writeTx(async (tx) => {
    const before = await tx.buffetItem.findUnique({ where: { id: String(id) } });
    if (!before) throw notFound("El artículo");
    await tx.buffetItem.delete({ where: { id: before.id } });
    await audit(tx, actor.id, "BUFFET_ITEM_DELETE", "BuffetItem", before.id, {
      name: before.name,
      unitPrice: before.unitPrice,
      category: before.category,
      active: before.active,
    });
    return { id: before.id };
  });
}
