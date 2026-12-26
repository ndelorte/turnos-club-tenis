import { z } from "zod";
import { db, writeTx } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAuthenticated } from "./auth";
import { notFound, validation } from "./errors";
import type { ServiceOpts } from "./bookings";
import { clientBalance, debtSummary } from "./payments";
import { parseInput } from "./validate";

const clientSchema = z.object({
  name: z.string().trim().min(1, "Ingresá el nombre del cliente.").max(120),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .nullable()
    .transform((v) => v || null),
  isMember: z.boolean().optional().default(false),
  notes: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .nullable()
    .transform((v) => v || null),
});

export async function createClient(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const data = parseInput(clientSchema, input);
  return writeTx(async (tx) => {
    const c = await tx.client.create({ data });
    await audit(tx, actor.id, "CLIENT_CREATE", "Client", c.id, { name: c.name });
    return c;
  });
}

const updateSchema = clientSchema.partial().extend({
  id: z.string().min(1),
  active: z.boolean().optional(),
});

export async function updateClient(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const { id, ...rest } = parseInput(updateSchema, input);
  const patch = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  if (!(await db.client.findUnique({ where: { id } }))) throw notFound("El cliente");
  return writeTx(async (tx) => {
    const c = await tx.client.update({ where: { id }, data: patch });
    await audit(tx, actor.id, "CLIENT_UPDATE", "Client", id, patch);
    // La ficha de un profesor y el profesor son la misma persona: nombre y teléfono van juntos.
    const shared = {
      ...(typeof patch.name === "string" ? { name: patch.name } : {}),
      ...("phone" in patch ? { phone: patch.phone as string | null } : {}),
    };
    if (c.isCoach && Object.keys(shared).length)
      await tx.coach.updateMany({ where: { clientId: id }, data: shared });
    return c;
  });
}

/** Búsqueda para autocompletar (nombre o teléfono). */
export async function searchClients(actor: SessionUser, query: string, limit = 8) {
  assertAuthenticated(actor);
  const q = query.trim();
  return db.client.findMany({
    where: {
      active: true,
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" as const } },
              { phone: { contains: q } },
            ],
          }
        : {}),
    },
    orderBy: { name: "asc" },
    take: limit,
    select: { id: true, name: true, phone: true, isMember: true },
  });
}

export async function listClients(actor: SessionUser, query = "") {
  assertAuthenticated(actor);
  const q = query.trim();
  return db.client.findMany({
    where: q
      ? {
          OR: [{ name: { contains: q, mode: "insensitive" as const } }, { phone: { contains: q } }],
        }
      : {},
    orderBy: { name: "asc" },
    take: 300,
  });
}

/**
 * Listado con deuda por cliente (una consulta en lote, no una por cliente). Con `onlyDebtors` sólo los
 * que deben (deuda > 0), ordenados por deuda descendente y sin el tope de 300.
 */
export async function listClientsWithDebt(
  actor: SessionUser,
  filter: { q?: string; onlyDebtors?: boolean } = {},
  opts: ServiceOpts = {},
) {
  assertAuthenticated(actor);
  const q = (filter.q ?? "").trim();
  const search = q
    ? { OR: [{ name: { contains: q, mode: "insensitive" as const } }, { phone: { contains: q } }] }
    : {};
  if (filter.onlyDebtors) {
    const all = await debtSummary(actor, undefined, opts);
    const ids = Object.keys(all).filter((id) => all[id].debt > 0);
    const rows = await db.client.findMany({ where: { id: { in: ids }, ...search } });
    return rows
      .map((c) => ({ ...c, debt: all[c.id].debt, credit: all[c.id].credit }))
      .sort((a, b) => b.debt - a.debt || a.name.localeCompare(b.name));
  }
  const rows = await listClients(actor, q);
  const sum = await debtSummary(
    actor,
    rows.map((c) => c.id),
    opts,
  );
  return rows.map((c) => ({ ...c, debt: sum[c.id]?.debt ?? 0, credit: sum[c.id]?.credit ?? 0 }));
}

/**
 * Elimina un cliente. No se puede si tiene deuda o es profesor. Si ya tiene historial (turnos, pagos,
 * ventas…) no se borra —los pagos nunca se borran—: queda inactivo y fuera del autocompletado.
 */
export async function deleteClient(
  actor: SessionUser,
  id: string,
  opts: ServiceOpts = {},
): Promise<{ archived: boolean }> {
  assertAuthenticated(actor);
  const c = await db.client.findUnique({ where: { id } });
  if (!c) throw notFound("El cliente");
  if (c.isCoach) throw validation("Es profesor: se administra desde Profesores.");
  const bal = await clientBalance(actor, id, opts);
  if (bal.debt > 0) throw validation("No se puede eliminar: el cliente tiene deuda.");
  return writeTx(async (tx) => {
    const n = await Promise.all([
      tx.booking.count({ where: { clientId: id } }),
      tx.recurringSeries.count({ where: { clientId: id } }),
      tx.bookingParticipant.count({ where: { clientId: id } }),
      tx.seriesParticipant.count({ where: { clientId: id } }),
      tx.payment.count({ where: { clientId: id } }),
      tx.buffetSale.count({ where: { clientId: id } }),
      tx.tournamentTeam.count({ where: { captainId: id } }),
    ]);
    const archived = n.some((x) => x > 0) || bal.credit > 0;
    if (archived) await tx.client.update({ where: { id }, data: { active: false } });
    else await tx.client.delete({ where: { id } });
    await audit(tx, actor.id, "CLIENT_DELETE", "Client", id, { name: c.name, archived });
    return { archived };
  });
}
