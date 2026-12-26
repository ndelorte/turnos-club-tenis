import { randomUUID } from "node:crypto";
import { z } from "zod";
import { WAIVER_NOTE, sumActive, paymentStatus } from "@/domain/payments";
import { MATCH_MAX_PLAYERS, cleanName, matchPlayersText, normalizeName } from "@/domain/names";
import { assertValidBookingRange, isInPast } from "@/domain/schedule";
import { discountedFee, entryFee } from "@/domain/tournament-fees";
import { isValidDateStr, todayInClub } from "@/domain/time";
import {
  DomainError,
  MATCH_FORMATS,
  MATCH_FORMAT_COLORS,
  MASTER_COLOR,
  TOURNAMENT_KINDS,
  TOURNAMENT_LEVELS,
  categoryLabel,
  type MatchFormat,
  type TournamentLevel,
  type TournamentModality,
} from "@/domain/types";
import { db, writeTx, type DbLike } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAuthenticated, assertTournamentManager } from "./auth";
import {
  type ServiceOpts,
  assertCourtActive,
  conflictsError,
  findDbConflicts,
  mapOverlapError,
} from "./bookings";
import { AppError, notFound, validation } from "./errors";
import { extendHorizon } from "./recurring";
import { getOpeningHours, getTariffs } from "./settings";
import { parseInput } from "./validate";
import { cancelledLocalias, localiaEntries } from "./localia";
import { notifyFreedSlots } from "./slot-alerts";

const dateStr = z.string().refine(isValidDateStr, "Fecha inválida.");

const tournamentFields = z.object({
  name: z.string().trim().min(1, "Ingresá el nombre del torneo.").max(120),
  kind: z.enum(TOURNAMENT_KINDS),
  /** MENSUAL = inscripción por categorías (single, dobles, dobles mixto). Sin formato = alta manual vieja. */
  format: z.enum(["MENSUAL", "EQUIPOS"]).optional().nullable(),
  /** Torneo Master: igual al mensual pero con otros precios y color. Sólo con format MENSUAL. */
  master: z.boolean().default(false),
  /**
   * Liga por equipos (ej. Liga de Verano): format EQUIPOS. Cada equipo paga una inscripción única y
   * los dos equipos pagan cada partido. Los demás torneos por equipos se arman desde la planilla.
   */
  liga: z.boolean().default(false),
  startDate: dateStr,
  endDate: dateStr,
  entryFee: z.number().int().min(0).default(0),
  /** #RRGGBB con el que se ve el torneo en la grilla (opcional). */
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Color inválido (usá #RRGGBB).")
    .optional()
    .nullable(),
  notes: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .nullable()
    .transform((v) => v || null),
});

const datesOk = {
  check: (t: { startDate: string; endDate: string }) => t.endDate >= t.startDate,
  opts: { message: "La fecha de fin no puede ser anterior a la de inicio.", path: ["endDate"] },
};

const tournamentSchema = tournamentFields
  .refine((t) => !t.master || t.format === "MENSUAL", {
    message: "El torneo Master es un torneo mensual.",
    path: ["master"],
  })
  .refine((t) => (t.format === "EQUIPOS") === t.liga, {
    message: "La liga es un torneo por equipos.",
    path: ["liga"],
  })
  .refine(datesOk.check, datesOk.opts);

/** Al editar no se cambian el formato ni el tipo (Master): se ignoran si vienen en el input. */
const tournamentUpdateSchema = tournamentFields
  .omit({ format: true, master: true, liga: true })
  .refine(datesOk.check, datesOk.opts);

function idsOf(raw: string | null): string[] {
  try {
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * La grilla busca los torneos por nombre normalizado dentro de su formato: no puede haber dos
 * activos con el mismo (mensuales entre sí; una liga contra los demás torneos por equipos).
 */
async function assertUniqueMensualName(
  tx: DbLike,
  name: string,
  exceptId?: string,
  format: "MENSUAL" | "EQUIPOS" = "MENSUAL",
) {
  const key = normalizeName(name);
  const same = await tx.tournament.findMany({
    where: { format, status: { not: "CANCELADO" } },
    select: { id: true, name: true },
  });
  if (same.some((t) => t.id !== exceptId && normalizeName(t.name) === key))
    throw validation(
      `Ya existe un torneo ${format === "MENSUAL" ? "mensual" : "por equipos"} llamado «${name}». Usá otro nombre.`,
    );
}

/** Formato cuyo nombre no puede repetirse: mensual (y Master) o liga. */
const uniqueNameFormat = (t: { format: string | null; liga: boolean }) =>
  t.format === "MENSUAL" ? ("MENSUAL" as const) : t.liga ? ("EQUIPOS" as const) : null;

export async function createTournament(actor: SessionUser, input: unknown) {
  assertTournamentManager(actor);
  const data = parseInput(tournamentSchema, input);
  return writeTx(async (tx) => {
    const unique = uniqueNameFormat({ format: data.format ?? null, liga: data.liga });
    if (unique) await assertUniqueMensualName(tx, data.name, undefined, unique);
    const t = await tx.tournament.create({
      data: {
        ...data,
        kind: data.liga ? "EQUIPOS" : data.kind,
        format: data.format ?? null,
        color:
          data.color ??
          (data.master ? MASTER_COLOR : data.format ? MATCH_FORMAT_COLORS[data.format] : null),
      },
    });
    await audit(tx, actor.id, "TOURNAMENT_CREATE", "Tournament", t.id, {
      name: t.name,
      format: t.format,
      master: t.master,
      liga: t.liga,
    });
    return t;
  });
}

export async function updateTournament(actor: SessionUser, id: string, input: unknown) {
  assertTournamentManager(actor);
  const data = parseInput(tournamentUpdateSchema, input);
  const cur = await db.tournament.findUnique({ where: { id } });
  if (!cur) throw notFound("El torneo");
  return writeTx(async (tx) => {
    const unique = uniqueNameFormat(cur);
    if (unique && cur.status !== "CANCELADO")
      await assertUniqueMensualName(tx, data.name, id, unique);
    // Sin color en el input se conserva el actual; un Master nunca queda sin color.
    const color =
      (data.color === undefined ? cur.color : data.color) ?? (cur.master ? MASTER_COLOR : null);
    const editable = { ...data, color };
    const t = await tx.tournament.update({ where: { id }, data: editable });
    await audit(tx, actor.id, "TOURNAMENT_UPDATE", "Tournament", id, editable);
    return t;
  });
}

export async function setTournamentStatus(
  actor: SessionUser,
  id: string,
  status: "ACTIVO" | "FINALIZADO" | "CANCELADO",
  opts: ServiceOpts = {},
) {
  assertTournamentManager(actor);
  if (!["ACTIVO", "FINALIZADO", "CANCELADO"].includes(status)) throw validation("Estado inválido.");
  const today = todayInClub(opts.now);
  return writeTx(async (tx) => {
    const t = await tx.tournament.findUnique({ where: { id } });
    if (!t) throw notFound("El torneo");
    // Reactivar un mensual cancelado: su nombre pudo haberse reutilizado mientras tanto.
    const unique = uniqueNameFormat(t);
    if (unique && t.status === "CANCELADO" && status !== "CANCELADO")
      await assertUniqueMensualName(tx, t.name, id, unique);
    let released = 0;
    if (status === "CANCELADO") {
      // El torneo cancelado libera sus bloqueos futuros.
      const where = { tournamentId: id, status: "CONFIRMADO", date: { gte: today } };
      const freed = await tx.booking.findMany({ where });
      const r = await tx.booking.updateMany({
        where,
        data: { status: "CANCELADO", cancelReason: "torneo cancelado", cancelSource: "USER" },
      });
      released = r.count;
      await notifyFreedSlots(tx, freed, { actorId: actor.id, now: opts.now });
    }
    await tx.tournament.update({ where: { id }, data: { status } });
    await audit(tx, actor.id, "TOURNAMENT_STATUS", "Tournament", id, { status, released });
    return { released };
  });
}

export async function listTournaments(actor: SessionUser) {
  assertAuthenticated(actor);
  const rows = await db.tournament.findMany({
    orderBy: { startDate: "desc" },
    include: { _count: { select: { entries: true } } },
  });
  return rows.map((t) => ({ ...t, entryCount: t._count.entries }));
}

export async function getTournament(actor: SessionUser, id: string) {
  assertAuthenticated(actor);
  const t = await db.tournament.findUnique({
    where: { id },
    include: {
      entries: { include: { payments: true }, orderBy: [{ createdAt: "asc" }, { name: "asc" }] },
      teams: {
        include: { captain: { select: { id: true, name: true } } },
        orderBy: { name: "asc" },
      },
      bookings: {
        where: { status: "CONFIRMADO" },
        include: { court: true },
        orderBy: [{ date: "asc" }, { startMin: "asc" }],
      },
    },
  });
  if (!t) throw notFound("El torneo");
  const allIds = [...new Set(t.entries.flatMap((e) => idsOf(e.clientIds)))];
  const linked = allIds.length
    ? await db.client.findMany({
        where: { id: { in: allIds } },
        select: { id: true, name: true, phone: true, isMember: true },
      })
    : [];
  const clientById = new Map(linked.map((c) => [c.id, c]));
  const cancelledLocalia = await cancelledLocalias(db, t.entries);
  return {
    ...t,
    entries: t.entries.map((e) => {
      const paid = sumActive(e.payments);
      return {
        /** Localía de un partido cancelado: no se debe ni se cobra (lo pagado queda a favor). */
        cancelled: cancelledLocalia.has(e.id),
        id: e.id,
        name: e.name,
        contactPhone: e.contactPhone,
        clientIds: e.clientIds,
        clients: idsOf(e.clientIds).flatMap((cid) => clientById.get(cid) ?? []),
        paid,
        category: e.category,
        modality: e.modality,
        level: e.level,
        pairId: e.pairId,
        listPrice: e.listPrice,
        discountPct: e.discountPct,
        teamId: e.teamId,
        bookingId: e.bookingId,
        fee: e.fee ?? t.entryFee,
        status: paymentStatus(e.fee ?? t.entryFee, paid),
        payments: e.payments,
      };
    }),
    teams: t.teams.map((x) => ({
      id: x.id,
      name: x.name,
      category: x.category,
      captain: x.captain,
      teamSize: x.teamSize,
    })),
    bookings: t.bookings.map((b) => ({
      id: b.id,
      date: b.date,
      startMin: b.startMin,
      endMin: b.endMin,
      courtId: b.courtId,
      courtName: b.court.name,
      label: b.label,
      players: b.players,
    })),
  };
}

// ------------------------------------------------------------------ inscriptos

const nullablePhone = z
  .string()
  .trim()
  .max(40)
  .optional()
  .nullable()
  .transform((v) => v || null);

const clientIdsSchema = z
  .array(z.string().min(1))
  .max(50, "Demasiados clientes en una inscripción.")
  .transform((ids) => [...new Set(ids)]);

const entrySchema = z.object({
  tournamentId: z.string().min(1),
  /** Opcional si hay clientes vinculados: por defecto se arma con sus nombres. */
  name: z.string().trim().max(120).optional().default(""),
  contactPhone: nullablePhone,
  clientIds: clientIdsSchema.optional(),
  /** Categoría del jugador (torneos mensuales). */
  category: z
    .string()
    .trim()
    .max(80)
    .optional()
    .nullable()
    .transform((v) => v || null),
});

/** Valida que todos los clientes existan y los devuelve en el orden pedido. */
async function loadClients(tx: DbLike, ids: string[]) {
  if (!ids.length) return [];
  const rows = await tx.client.findMany({ where: { id: { in: ids } } });
  if (rows.length !== ids.length) throw validation("Alguno de los clientes elegidos no existe.");
  const byId = new Map(rows.map((c) => [c.id, c]));
  return ids.map((id) => byId.get(id)!);
}

const joinNames = (names: string[]) => names.join(" / ").slice(0, 120);

export async function addEntry(actor: SessionUser, input: unknown) {
  assertTournamentManager(actor);
  const d = parseInput(entrySchema, input);
  const t = await db.tournament.findUnique({ where: { id: d.tournamentId } });
  if (!t) throw notFound("El torneo");
  if (t.format === "MENSUAL")
    throw validation("En un torneo mensual la inscripción se carga por categoría.");
  return writeTx(async (tx) => {
    const clients = await loadClients(tx, d.clientIds ?? []);
    const name = d.name || joinNames(clients.map((c) => c.name));
    if (!name) throw validation("Ingresá el nombre del inscripto o elegí al menos un cliente.");
    const e = await tx.tournamentEntry.create({
      data: {
        tournamentId: d.tournamentId,
        name,
        contactPhone: d.contactPhone ?? clients.find((c) => c.phone)?.phone ?? null,
        clientIds: clients.length ? JSON.stringify(clients.map((c) => c.id)) : null,
        category: d.category,
      },
    });
    await audit(tx, actor.id, "ENTRY_ADD", "TournamentEntry", e.id, {
      name: e.name,
      clientIds: clients.map((c) => c.id),
    });
    return e;
  });
}

/** Edita nombre, teléfono y/o los clientes vinculados (`clientIds` reemplaza la lista completa). */
export async function updateEntry(
  actor: SessionUser,
  id: string,
  input: { name?: string; contactPhone?: string | null; clientIds?: string[] },
) {
  assertTournamentManager(actor);
  const parsed = parseInput(
    z.object({
      name: z.string().trim().min(1).max(120).optional(),
      contactPhone: nullablePhone,
      clientIds: clientIdsSchema.optional(),
    }),
    input,
  );
  if (!(await db.tournamentEntry.findUnique({ where: { id } }))) throw notFound("El inscripto");
  return writeTx(async (tx) => {
    const { clientIds, ...rest } = parsed;
    const data: Record<string, unknown> = {};
    if (rest.name !== undefined) data.name = rest.name;
    if (input.contactPhone !== undefined) data.contactPhone = rest.contactPhone;
    if (clientIds !== undefined) {
      const clients = await loadClients(tx, clientIds);
      data.clientIds = clients.length ? JSON.stringify(clients.map((c) => c.id)) : null;
    }
    const e = await tx.tournamentEntry.update({ where: { id }, data });
    await audit(tx, actor.id, "ENTRY_UPDATE", "TournamentEntry", id, { ...data });
    return e;
  });
}

/**
 * Un inscripto con pagos registrados (aunque estén anulados) no se borra: el dinero no se pierde. Una
 * pareja de dobles se quita entera (nunca queda uno solo). Al quitar una single, las demás singles del
 * jugador sin pagos se recalculan: la primera vuelve al precio de lista.
 */
export async function removeEntry(actor: SessionUser, id: string) {
  assertTournamentManager(actor);
  const e = await db.tournamentEntry.findUnique({ where: { id }, include: { payments: true } });
  if (!e) throw notFound("El inscripto");
  const group = e.pairId
    ? await db.tournamentEntry.findMany({
        where: { pairId: e.pairId },
        include: { payments: true },
      })
    : [e];
  if (group.some((x) => x.payments.length > 0))
    throw validation(
      e.pairId
        ? "La pareja tiene pagos registrados y no puede eliminarse."
        : "El inscripto tiene pagos registrados y no puede eliminarse.",
    );
  await writeTx(async (tx) => {
    await tx.tournamentEntry.deleteMany({ where: { id: { in: group.map((x) => x.id) } } });
    for (const x of group)
      await audit(tx, actor.id, "ENTRY_REMOVE", "TournamentEntry", x.id, {
        name: x.name,
        category: x.category,
      });
    if (e.modality === "SINGLE") {
      const t = await tx.tournament.findUnique({ where: { id: e.tournamentId } });
      const [clientId] = idsOf(e.clientIds);
      if (t && clientId) {
        const discount = (await getTariffs(tx)).torneoDescuentoSingle;
        const rest = await tx.tournamentEntry.findMany({
          where: {
            tournamentId: e.tournamentId,
            modality: "SINGLE",
            clientIds: { contains: `"${clientId}"` },
          },
          include: { payments: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        for (const [i, r] of rest.entries()) {
          if (r.payments.length > 0 || r.listPrice == null) continue;
          const pct = i >= 1 ? discount : 0;
          const fee = discountedFee(r.listPrice, pct);
          if (fee === r.fee && pct === r.discountPct) continue;
          await tx.tournamentEntry.update({ where: { id: r.id }, data: { fee, discountPct: pct } });
          await audit(tx, actor.id, "ENTRY_UPDATE", "TournamentEntry", r.id, {
            fee,
            discountPct: pct,
          });
        }
      }
    }
  });
}

/**
 * Bonifica (regala) lo que falta de una inscripción: sólo ADMIN y la coordinadora de torneos. Queda
 * registrada como cobrada con un «pago» de $0 (nota `WAIVER_NOTE`) y el precio de la inscripción
 * baja a lo ya pagado, así no queda deuda. Anular ese pago de $0 revierte la bonificación.
 */
export async function waiveEntryFee(actor: SessionUser, entryId: string) {
  assertTournamentManager(actor);
  return writeTx(async (tx) => {
    const e = await tx.tournamentEntry.findUnique({
      where: { id: entryId },
      include: { payments: true, tournament: true },
    });
    if (!e) throw notFound("La inscripción");
    if (e.teamId) throw validation("Sólo se pueden bonificar inscripciones de jugadores.");
    if (e.tournament.status === "CANCELADO")
      throw validation("El torneo está cancelado: no se pueden registrar pagos.");
    const due = e.fee ?? e.tournament.entryFee;
    const paid = sumActive(e.payments);
    if (due - paid <= 0) throw validation("La inscripción ya está paga.");
    const pay = await tx.payment.create({
      data: {
        amount: 0,
        method: "EFECTIVO",
        tournamentEntryId: e.id,
        notes: `${WAIVER_NOTE}: se bonificaron $ ${(due - paid).toLocaleString("es-AR")}`,
        createdById: actor.id,
      },
    });
    await tx.tournamentEntry.update({ where: { id: e.id }, data: { fee: paid } });
    await audit(tx, actor.id, "ENTRY_WAIVE", "TournamentEntry", e.id, {
      paymentId: pay.id,
      prevFee: e.fee,
      due,
      paid,
      waived: due - paid,
    });
    return { id: pay.id, waived: due - paid };
  });
}

// ------------------------------------------------- inscripción por categoría (torneo mensual)

const levelsSchema = z
  .array(z.enum(TOURNAMENT_LEVELS))
  .min(1, "Elegí al menos una categoría.")
  .transform((l) => TOURNAMENT_LEVELS.filter((x) => l.includes(x)));

const singlesSchema = z.object({
  tournamentId: z.string().min(1),
  clientId: z.string().min(1, "Elegí el jugador."),
  levels: levelsSchema,
});

const pairSchema = z.object({
  tournamentId: z.string().min(1),
  modality: z.enum(["DOBLE", "DOBLE_MIXTO"]),
  level: z.enum(TOURNAMENT_LEVELS),
  clientIds: z
    .array(z.string().min(1))
    .length(2, "Una pareja necesita dos jugadores.")
    .refine((ids) => ids[0] !== ids[1], "Los dos jugadores de la pareja deben ser distintos."),
});

async function mensualTournament(tx: DbLike, id: string) {
  const t = await tx.tournament.findUnique({ where: { id } });
  if (!t) throw notFound("El torneo");
  if (t.format !== "MENSUAL") throw validation("Este torneo no se inscribe por categorías.");
  if (t.status === "CANCELADO") throw validation("El torneo está cancelado.");
  return t;
}

/** Inscripciones del jugador (mismo torneo) en una modalidad, de la más vieja a la más nueva. */
function playerEntries(
  tx: DbLike,
  tournamentId: string,
  clientId: string,
  modality?: TournamentModality,
) {
  return tx.tournamentEntry.findMany({
    where: {
      tournamentId,
      ...(modality ? { modality } : { modality: { not: null } }),
      clientIds: { contains: `"${clientId}"` },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

function dupMessage(modality: TournamentModality, level: TournamentLevel, who?: string) {
  return `${who ?? "El jugador"} ya está anotado en ${categoryLabel(modality, level)}.`;
}

/** Anota a un jugador en una o más categorías single: la segunda en adelante lleva descuento. */
export async function enrollSingles(actor: SessionUser, input: unknown) {
  assertTournamentManager(actor);
  const d = parseInput(singlesSchema, input);
  return writeTx(async (tx) => {
    const tournament = await mensualTournament(tx, d.tournamentId);
    const [client] = await loadClients(tx, [d.clientId]);
    const existing = await playerEntries(tx, d.tournamentId, client.id, "SINGLE");
    for (const l of d.levels)
      if (existing.some((x) => x.level === l))
        throw validation(dupMessage("SINGLE", l, client.name));
    const tariffs = await getTariffs(tx);
    const created = [];
    for (const [i, level] of d.levels.entries()) {
      const f = entryFee(tariffs, "SINGLE", existing.length + i, tournament.master);
      const e = await tx.tournamentEntry.create({
        data: {
          tournamentId: d.tournamentId,
          name: client.name,
          contactPhone: client.phone,
          clientIds: JSON.stringify([client.id]),
          category: categoryLabel("SINGLE", level),
          modality: "SINGLE",
          level,
          listPrice: f.listPrice,
          discountPct: f.discountPct,
          fee: f.fee,
        },
      });
      await audit(tx, actor.id, "ENTRY_ADD", "TournamentEntry", e.id, {
        name: e.name,
        clientIds: [client.id],
        category: e.category,
        fee: e.fee,
        discountPct: f.discountPct,
      });
      created.push(e);
    }
    return created;
  });
}

/** Anota una pareja de dobles (o dobles mixto): dos inscripciones, una deuda por jugador, todo o nada. */
export async function enrollPair(actor: SessionUser, input: unknown) {
  assertTournamentManager(actor);
  const d = parseInput(pairSchema, input);
  return writeTx(async (tx) => {
    const tournament = await mensualTournament(tx, d.tournamentId);
    const clients = await loadClients(tx, d.clientIds);
    for (const c of clients) {
      const existing = await playerEntries(tx, d.tournamentId, c.id, d.modality);
      if (existing.some((x) => x.level === d.level))
        throw validation(dupMessage(d.modality, d.level, c.name));
    }
    const f = entryFee(await getTariffs(tx), d.modality, 0, tournament.master);
    const pairId = randomUUID();
    const created = [];
    for (const c of clients) {
      const e = await tx.tournamentEntry.create({
        data: {
          tournamentId: d.tournamentId,
          name: c.name,
          contactPhone: c.phone,
          clientIds: JSON.stringify([c.id]),
          category: categoryLabel(d.modality, d.level),
          modality: d.modality,
          level: d.level,
          pairId,
          listPrice: f.listPrice,
          discountPct: 0,
          fee: f.fee,
        },
      });
      await audit(tx, actor.id, "ENTRY_ADD", "TournamentEntry", e.id, {
        name: e.name,
        clientIds: [c.id],
        category: e.category,
        fee: e.fee,
        pairId,
      });
      created.push(e);
    }
    return created;
  });
}

// ------------------------------------------------- equipos de un torneo por equipos

const teamSchema = z.object({
  tournamentId: z.string().min(1),
  name: z
    .string()
    .transform(cleanName)
    .pipe(z.string().min(1, "Ingresá el nombre del equipo.").max(120)),
  category: z
    .string()
    .trim()
    .max(80)
    .optional()
    .nullable()
    .transform((v) => v || null),
  captainId: z.string().min(1, "Elegí el capitán."),
  teamSize: z.union([z.literal(6), z.literal(4)], {
    message: "El equipo es de 6 o de 4 jugadores.",
  }),
});

/**
 * Carga un equipo del torneo (ej. «Caballeros +40 A»): su capitán recibe la deuda de cada localía.
 * En una liga, además, queda cargada la inscripción del equipo (una sola vez) como deuda del capitán.
 */
export async function addTeam(actor: SessionUser, input: unknown) {
  assertTournamentManager(actor);
  const d = parseInput(teamSchema, input);
  return writeTx(async (tx) => {
    const t = await tx.tournament.findUnique({ where: { id: d.tournamentId } });
    if (!t) throw notFound("El torneo");
    if (t.format !== "EQUIPOS") throw validation("Sólo los torneos por equipos tienen equipos.");
    if (t.status === "CANCELADO") throw validation("El torneo está cancelado.");
    await loadClients(tx, [d.captainId]);
    return createTeam(tx, actor, {
      ...d,
      teamName: d.name,
      inscription: t.liga ? (await getTariffs(tx)).ligaInscripcion : null,
    });
  });
}

/**
 * Crea el equipo. `inscription` (liga): monto de la inscripción única, que queda como deuda del
 * capitán en una inscripción del equipo sin partido (`teamId` sin `bookingId`).
 */
export async function createTeam(
  tx: DbLike,
  actor: SessionUser,
  d: {
    tournamentId: string;
    teamName: string;
    category: string | null;
    captainId: string;
    teamSize: number;
    inscription?: number | null;
    /** Id del equipo en la web del club (importación de la liga). */
    externalId?: string | null;
  },
) {
  const nameKey = normalizeName(d.teamName);
  const dup = await tx.tournamentTeam.findUnique({
    where: { tournamentId_nameKey: { tournamentId: d.tournamentId, nameKey } },
  });
  if (dup) throw validation(`Ya existe el equipo «${dup.name}» en este torneo.`);
  const team = await tx.tournamentTeam.create({
    data: {
      tournamentId: d.tournamentId,
      name: d.teamName,
      nameKey,
      category: d.category,
      captainId: d.captainId,
      teamSize: d.teamSize,
      externalId: d.externalId ?? null,
    },
  });
  await audit(tx, actor.id, "TEAM_ADD", "TournamentTeam", team.id, {
    name: team.name,
    captainId: team.captainId,
    teamSize: team.teamSize,
    ...(team.externalId ? { externalId: team.externalId, source: "web-liga" } : {}),
  });
  if (d.inscription != null) {
    const [captain] = await loadClients(tx, [team.captainId]);
    const e = await tx.tournamentEntry.create({
      data: {
        tournamentId: d.tournamentId,
        name: `Inscripción ${team.name} (${captain.name})`.slice(0, 120),
        contactPhone: captain.phone,
        clientIds: JSON.stringify([captain.id]),
        category: team.name,
        teamId: team.id,
        fee: d.inscription,
      },
    });
    await audit(tx, actor.id, "ENTRY_ADD", "TournamentEntry", e.id, {
      name: e.name,
      clientIds: [captain.id],
      teamId: team.id,
      fee: e.fee,
      inscription: true,
    });
  }
  return team;
}

/**
 * Un equipo con localías cargadas no se borra: el dinero no se pierde. En una liga se puede quitar
 * mientras sólo tenga su inscripción sin ningún pago (aun anulado): la inscripción se borra con él.
 */
export async function removeTeam(actor: SessionUser, id: string) {
  assertTournamentManager(actor);
  await writeTx(async (tx) => {
    const team = await tx.tournamentTeam.findUnique({
      where: { id },
      include: {
        tournament: { select: { liga: true } },
        entries: { select: { id: true, bookingId: true, _count: { select: { payments: true } } } },
      },
    });
    if (!team) throw notFound("El equipo");
    const removable = team.entries.every((e) => !e.bookingId && e._count.payments === 0);
    if (team.entries.length > 0 && !(team.tournament.liga && removable))
      throw validation(
        team.tournament.liga
          ? "El equipo tiene partidos o pagos cargados y no puede eliminarse."
          : "El equipo tiene localías cargadas y no puede eliminarse.",
      );
    if (
      (await tx.booking.count({
        where: { status: "CONFIRMADO", OR: [{ teamId: id }, { awayTeamId: id }] },
      })) > 0
    )
      throw validation("El equipo tiene partidos cargados en la planilla y no puede eliminarse.");
    await tx.tournamentEntry.deleteMany({ where: { id: { in: team.entries.map((e) => e.id) } } });
    await tx.tournamentTeam.delete({ where: { id } });
    await audit(tx, actor.id, "TEAM_REMOVE", "TournamentTeam", id, {
      name: team.name,
      ...(team.entries.length ? { inscriptionRemoved: true } : {}),
    });
  });
}

/** Equipos de un torneo por equipos buscado por nombre (para la planilla del día). */
export async function listTeamsByTournamentName(actor: SessionUser, name: string) {
  assertAuthenticated(actor);
  const key = normalizeName(cleanName(name));
  if (!key) return [];
  const ts = await db.tournament.findMany({
    where: { format: "EQUIPOS" },
    include: { teams: { include: { captain: { select: { id: true, name: true } } } } },
  });
  const t = ts.find((x) => normalizeName(x.name) === key);
  return (t?.teams ?? [])
    .map((x) => ({
      name: x.name,
      category: x.category,
      captain: x.captain,
      teamSize: x.teamSize as 6 | 4,
      /** Liga: el partido lleva también equipo visitante, que paga igual que el local. */
      liga: t!.liga,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

// ------------------------------------------------- partidos cargados desde la grilla

const matchSchema = z
  .object({
    format: z.enum(MATCH_FORMATS),
    tournamentName: z
      .string()
      .transform(cleanName)
      .pipe(z.string().min(1, "Ingresá el nombre del torneo.").max(120)),
    category: z
      .string()
      .trim()
      .max(80)
      .optional()
      .nullable()
      .transform((v) => v || null),
    players: z
      .string()
      .trim()
      .max(200)
      .optional()
      .nullable()
      .transform((v) => v || null),
    courtId: z.string().min(1, "Elegí una cancha."),
    /**
     * Torneo por equipos: cuántas canchas usa el encuentro (suelen ser 3). Se reservan esa cantidad de
     * canchas activas consecutivas desde `courtId`. Los demás formatos usan siempre 1.
     */
    courtCount: z.number().int().min(1).max(20).optional().default(1),
    date: dateStr,
    startMin: z.number().int(),
    endMin: z.number().int(),
    /** Torneo por equipos: equipo que juega de local (se crea la primera vez; después se reutiliza). */
    teamName: z
      .string()
      .transform(cleanName)
      .optional()
      .nullable()
      .transform((v) => v || null),
    /** Liga: el otro equipo del partido (ya cargado en el torneo); los dos pagan por igual. */
    awayTeamName: z
      .string()
      .transform(cleanName)
      .optional()
      .nullable()
      .transform((v) => v || null),
    /** Equipo nuevo: capitán, a quien se le carga la localía. Un equipo existente usa el suyo. */
    captainId: z.string().min(1).optional().nullable(),
    /** Equipo nuevo: jugadores del equipo (define el precio de la localía). */
    teamSize: z
      .union([z.literal(6), z.literal(4)])
      .optional()
      .nullable(),
    /** Torneo mensual: los jugadores del partido (2 en single, 4 en dobles); deben estar inscriptos. */
    playerIds: z
      .array(z.string().min(1))
      .max(MATCH_MAX_PLAYERS, "Un partido tiene hasta 4 jugadores (dobles).")
      .optional()
      .default([]),
    /** Cualquier rol puede confirmar explícitamente un partido en el pasado. */
    confirmPast: z.boolean().optional(),
  })
  .refine((d) => d.format !== "EQUIPOS" || !!d.teamName, {
    message: "Ingresá el equipo que juega de local.",
    path: ["teamName"],
  });

/**
 * Jugadores (clientes vinculados a alguna inscripción) de un torneo mensual, buscado por nombre.
 * Alimenta las opciones de «jugadores del partido» al cargarlo desde la grilla. Torneo inexistente = [].
 */
export async function listTournamentPlayers(actor: SessionUser, tournamentName: string) {
  assertAuthenticated(actor);
  const key = normalizeName(cleanName(tournamentName));
  if (!key) return [];
  const all = await db.tournament.findMany({
    where: { format: "MENSUAL", status: { not: "CANCELADO" } },
    select: { id: true, name: true },
  });
  const t = all.find((x) => normalizeName(x.name) === key);
  if (!t) return [];
  const entries = await db.tournamentEntry.findMany({
    where: { tournamentId: t.id },
    select: { clientIds: true },
  });
  const ids = [...new Set(entries.flatMap((e) => idsOf(e.clientIds)))];
  const clients = await db.client.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  });
  return clients.sort((a, b) => a.name.localeCompare(b.name, "es"));
}

/** Nombres de los torneos de un formato (para autocompletar), los más recientes primero. */
export async function listTournamentNames(actor: SessionUser, format: MatchFormat) {
  assertAuthenticated(actor);
  if (!(MATCH_FORMATS as readonly string[]).includes(format)) throw validation("Formato inválido.");
  const rows = await db.tournament.findMany({
    where: { format, status: { not: "CANCELADO" } },
    orderBy: { startDate: "desc" },
    select: { name: true },
  });
  return rows.map((r) => r.name);
}

const matchPlayersSchema = z.object({
  bookingId: z.string().min(1),
  playerIds: z
    .array(z.string().min(1))
    .max(MATCH_MAX_PLAYERS, "Un partido tiene hasta 4 jugadores (dobles)."),
});

/**
 * Jugadores (inscriptos) de un partido de torneo mensual ya cargado: reemplaza los anteriores. Sirve
 * para reservar el lugar sin jugadores y completarlos después. Cualquier rol. Queda en AuditLog.
 */
export async function setMatchPlayers(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const d = parseInput(matchPlayersSchema, input);
  const playerIds = [...new Set(d.playerIds)];
  return writeTx(async (tx) => {
    const b = await tx.booking.findUnique({
      where: { id: d.bookingId },
      include: { tournament: true, participants: { include: { payments: true } } },
    });
    if (!b) throw notFound("El partido");
    if (b.tournament?.format !== "MENSUAL")
      throw validation("Sólo los partidos del torneo mensual llevan jugadores.");
    if (b.status !== "CONFIRMADO") throw validation("Sólo se pueden editar partidos confirmados.");
    if (b.participants.some((p) => p.payments.length))
      throw validation("Hay pagos cargados a los jugadores del partido: no se pueden cambiar.");
    if (playerIds.length) {
      const entries = await tx.tournamentEntry.findMany({
        where: { tournamentId: b.tournament.id },
        select: { clientIds: true },
      });
      const enrolled = new Set(entries.flatMap((e) => idsOf(e.clientIds)));
      if (playerIds.some((id) => !enrolled.has(id)))
        throw validation("Los jugadores tienen que estar inscriptos en este torneo.");
    }
    const before = b.participants.map((p) => p.clientId);
    await tx.bookingParticipant.deleteMany({ where: { bookingId: b.id } });
    if (playerIds.length)
      await tx.bookingParticipant.createMany({
        data: playerIds.map((clientId) => ({ bookingId: b.id, clientId })),
      });
    await audit(tx, actor.id, "MATCH_PLAYERS_SET", "Booking", b.id, {
      from: before,
      to: playerIds,
    });
    return { playerIds };
  });
}

const changeTournamentSchema = z.object({
  bookingId: z.string().min(1),
  tournamentName: z
    .string()
    .transform(cleanName)
    .pipe(z.string().min(1, "Elegí el torneo.").max(120)),
});

/**
 * Pasa un partido de torneo mensual a otro torneo mensual existente (sólo ADMIN y la coordinadora).
 * Los jugadores cargados en el partido tienen que estar inscriptos en el torneo nuevo; las fechas
 * del torneo se amplían para incluir el partido. Queda en AuditLog.
 */
export async function changeMatchTournament(actor: SessionUser, input: unknown) {
  assertTournamentManager(actor);
  const d = parseInput(changeTournamentSchema, input);
  return writeTx(async (tx) => {
    const b = await tx.booking.findUnique({
      where: { id: d.bookingId },
      include: { tournament: true, participants: { select: { clientId: true } } },
    });
    if (!b) throw notFound("El partido");
    if (b.tournament?.format !== "MENSUAL")
      throw validation("Sólo los partidos del torneo mensual pueden cambiar de torneo.");
    if (b.status !== "CONFIRMADO") throw validation("Sólo se pueden editar partidos confirmados.");
    const key = normalizeName(d.tournamentName);
    const all = await tx.tournament.findMany({ where: { format: "MENSUAL" } });
    const sameName = (x: { name: string }) => normalizeName(x.name) === key;
    // Si el nombre quedó repetido (uno cancelado), se prefiere el no cancelado.
    let t = all.find((x) => sameName(x) && x.status !== "CANCELADO") ?? all.find(sameName);
    if (!t) throw validation(`No existe el torneo mensual «${d.tournamentName}».`);
    if (t.status === "CANCELADO") throw validation(`El torneo «${t.name}» está cancelado.`);
    if (t.id === b.tournamentId) return { tournamentId: t.id, name: t.name };

    const playerIds = b.participants.map((p) => p.clientId);
    if (playerIds.length) {
      const entries = await tx.tournamentEntry.findMany({
        where: { tournamentId: t.id },
        select: { clientIds: true },
      });
      const enrolled = new Set(entries.flatMap((e) => idsOf(e.clientIds)));
      if (playerIds.some((id) => !enrolled.has(id)))
        throw validation(`Los jugadores del partido tienen que estar inscriptos en «${t.name}».`);
    }
    if (b.date < t.startDate || b.date > t.endDate) {
      const range = {
        startDate: b.date < t.startDate ? b.date : t.startDate,
        endDate: b.date > t.endDate ? b.date : t.endDate,
      };
      t = await tx.tournament.update({ where: { id: t.id }, data: range });
      await audit(tx, actor.id, "TOURNAMENT_UPDATE", "Tournament", t.id, range);
    }
    await tx.booking.update({ where: { id: b.id }, data: { tournamentId: t.id } });
    await audit(tx, actor.id, "MATCH_TOURNAMENT_CHANGE", "Booking", b.id, {
      from: b.tournamentId,
      to: t.id,
    });
    return { tournamentId: t.id, name: t.name };
  });
}

/**
 * Reserva un partido de torneo como un turno más de la grilla (ADMIN y RECEPCION). Busca el torneo por
 * nombre normalizado dentro del mismo formato o lo crea; amplía sus fechas para incluir el partido.
 * Mismas reglas que `createBooking`: horario/grilla/duración, pasado, cancha activa y conflictos.
 */
export async function createTournamentMatch(
  actor: SessionUser,
  input: unknown,
  opts: ServiceOpts = {},
) {
  assertAuthenticated(actor);
  const d = parseInput(matchSchema, input);
  const now = opts.now ?? new Date();
  if (d.courtCount > 1 && d.format !== "EQUIPOS")
    throw validation("Sólo los torneos por equipos pueden usar varias canchas a la vez.");

  const hours = await getOpeningHours();
  try {
    assertValidBookingRange({ hours, date: d.date, startMin: d.startMin, endMin: d.endMin });
  } catch (e) {
    if (e instanceof DomainError) throw validation(e.message);
    throw e;
  }
  if (isInPast(d.date, d.startMin, now)) {
    if (!d.confirmPast) {
      throw new AppError("VALIDATION", "El turno está en el pasado. Confirmá para crearlo igual.", {
        needsPastConfirmation: true,
      });
    }
  }

  // Materializar fijos hasta esa fecha para que el chequeo de solapamiento los vea (fuera de la tx).
  await extendHorizon({ upTo: d.date, now });
  return writeTx(async (tx) => {
    await assertCourtActive(tx, d.courtId);
    // Canchas del encuentro: la elegida y las siguientes activas (por número), todo o nada.
    const active = await tx.court.findMany({
      where: { active: true },
      orderBy: { number: "asc" },
    });
    const from = active.findIndex((c) => c.id === d.courtId);
    const courts = active.slice(from, from + d.courtCount);
    if (courts.length < d.courtCount)
      throw validation(
        `No hay ${d.courtCount} canchas seguidas desde ${active[from].name}: elegí una cancha anterior o menos canchas.`,
      );
    for (const c of courts) {
      const conflicts = await findDbConflicts(tx, { ...d, courtId: c.id });
      if (conflicts.length) {
        const e = conflictsError(conflicts);
        if (courts.length > 1) e.message = `${c.name}: ${e.message}`;
        throw e;
      }
    }

    const key = normalizeName(d.tournamentName);
    const sameFormat = await tx.tournament.findMany({ where: { format: d.format } });
    const sameName = (x: { name: string }) => normalizeName(x.name) === key;
    // Si el nombre quedó repetido (uno cancelado), se prefiere el no cancelado.
    let t =
      sameFormat.find((x) => sameName(x) && x.status !== "CANCELADO") ?? sameFormat.find(sameName);
    let created = false;
    if (t?.status === "CANCELADO")
      throw validation(`El torneo «${t.name}» está cancelado: no admite nuevos partidos.`);
    if (!t) {
      t = await tx.tournament.create({
        data: {
          name: d.tournamentName,
          kind: d.format === "EQUIPOS" ? "EQUIPOS" : "SINGLE",
          format: d.format,
          color: MATCH_FORMAT_COLORS[d.format],
          startDate: d.date,
          endDate: d.date,
        },
      });
      created = true;
      await audit(tx, actor.id, "TOURNAMENT_CREATE", "Tournament", t.id, {
        name: t.name,
        format: d.format,
        fromGrid: true,
      });
    } else if (d.date < t.startDate || d.date > t.endDate) {
      const range = {
        startDate: d.date < t.startDate ? d.date : t.startDate,
        endDate: d.date > t.endDate ? d.date : t.endDate,
      };
      t = await tx.tournament.update({ where: { id: t.id }, data: range });
      await audit(tx, actor.id, "TOURNAMENT_UPDATE", "Tournament", t.id, range);
    }

    // Equipo local: el existente (con su capitán) o uno nuevo con el capitán y tamaño indicados.
    // Liga: se juega toda en el club, sin localía: los dos equipos ya están cargados en el torneo (con
    // su inscripción) y los dos pagan el partido. `teamId` / `awayTeamId` son sólo el primero y el segundo.
    type Team = Awaited<ReturnType<typeof createTeam>>;
    let team: Team | null = null;
    let away: Team | null = null;
    if (d.format === "EQUIPOS") {
      const tournamentId = t.id;
      const teamByName = (name: string) =>
        tx.tournamentTeam.findUnique({
          where: { tournamentId_nameKey: { tournamentId, nameKey: normalizeName(name) } },
        });
      team = await teamByName(d.teamName!);
      if (t.liga) {
        const missing = (name: string) =>
          validation(`«${name}» no es un equipo de ${t!.name}: cargalo primero en el torneo.`);
        if (!team) throw missing(d.teamName!);
        if (!d.awayTeamName) throw validation("Elegí los dos equipos del partido.");
        away = await teamByName(d.awayTeamName);
        if (!away) throw missing(d.awayTeamName);
        if (away.id === team.id)
          throw validation("Los dos equipos del partido tienen que ser distintos.");
      } else if (!team) {
        if (!d.captainId || !d.teamSize)
          throw validation("Equipo nuevo: elegí el capitán y si es de 6 o de 4 jugadores.");
        await loadClients(tx, [d.captainId]);
        team = await createTeam(tx, actor, {
          tournamentId: t.id,
          teamName: d.teamName!,
          category: d.category,
          captainId: d.captainId,
          teamSize: d.teamSize,
        });
      }
    }

    // Torneo mensual: los jugadores del partido tienen que estar inscriptos en el torneo.
    const playerIds = [...new Set(d.playerIds)];
    let playerNames: string[] = [];
    if (playerIds.length) {
      if (d.format !== "MENSUAL")
        throw validation("Sólo los partidos del torneo mensual llevan jugadores.");
      const entries = await tx.tournamentEntry.findMany({
        where: { tournamentId: t.id },
        select: { clientIds: true },
      });
      const enrolled = new Set(entries.flatMap((e) => idsOf(e.clientIds)));
      if (playerIds.some((id) => !enrolled.has(id)))
        throw validation("Los jugadores tienen que estar inscriptos en este torneo.");
      playerNames = (await loadClients(tx, playerIds)).map((c) => c.name);
    }

    try {
      const bookings: Awaited<ReturnType<typeof tx.booking.create>>[] = [];
      for (const c of courts) {
        const booking = await tx.booking.create({
          data: {
            courtId: c.id,
            date: d.date,
            startMin: d.startMin,
            endMin: d.endMin,
            type: d.format === "EQUIPOS" ? "TORNEO_EQUIPOS" : "TORNEO_SINGLE_DOBLE",
            tournamentId: t.id,
            clientId: d.format === "EQUIPOS" ? team!.captainId : null,
            teamId: d.format === "EQUIPOS" ? team!.id : null,
            awayTeamId: away?.id ?? null,
            label: d.category ?? team?.category ?? null,
            players:
              d.players ??
              (away
                ? null // liga: los equipos van en `teamId` / `awayTeamId`, no hay club rival
                : playerNames.length
                  ? matchPlayersText(playerNames, playerNames.length === MATCH_MAX_PLAYERS)
                  : null),
            price: 0,
            createdById: actor.id,
          },
        });
        await audit(tx, actor.id, "BOOKING_CREATE", "Booking", booking.id, {
          courtId: c.id,
          date: d.date,
          startMin: d.startMin,
          endMin: d.endMin,
          type: booking.type,
          tournamentId: t.id,
          format: d.format,
          category: d.category,
          players: d.players,
          ...(playerIds.length ? { playerIds } : {}),
          ...(courts.length > 1 ? { courtCount: courts.length } : {}),
        });
        bookings.push(booking);
      }
      if (playerIds.length)
        await tx.bookingParticipant.createMany({
          data: playerIds.map((clientId) => ({ bookingId: bookings[0].id, clientId })),
        });
      // Torneo por equipos: la localía se cobra en cada partido y queda como deuda del capitán del equipo.
      // Un equipo paga una sola localía por fecha: otro bloque del mismo equipo y día no la repite.
      // Liga: el partido lo pagan los dos equipos (local y visitante), cada uno su parte.
      if (d.format === "EQUIPOS") {
        const sameDay = await tx.booking.findMany({
          where: { tournamentId: t.id, date: d.date, status: "CONFIRMADO" },
          select: { id: true },
        });
        const others = sameDay.map((b) => b.id).filter((id) => !bookings.some((b) => b.id === id));
        const tariffs = await getTariffs(tx);
        for (const side of away ? [team!, away] : [team!]) {
          const alreadyCharged =
            others.length > 0 &&
            (await tx.tournamentEntry.count({
              where: { teamId: side.id, bookingId: { in: others } },
            })) > 0;
          if (alreadyCharged) continue;
          const [captain] = await loadClients(tx, [side.captainId]);
          const e = await tx.tournamentEntry.create({
            data: {
              tournamentId: t.id,
              name: `${t.liga ? "Partido" : "Localía"} ${side.name} (${captain.name}) · ${d.date}`.slice(
                0,
                120,
              ),
              contactPhone: captain.phone,
              clientIds: JSON.stringify([captain.id]),
              category: side.name,
              teamId: side.id,
              fee: t.liga
                ? tariffs.ligaPartido
                : side.teamSize === 6
                  ? tariffs.equipos6
                  : tariffs.equipos4,
              bookingId: bookings[0].id,
            },
          });
          await audit(tx, actor.id, "ENTRY_ADD", "TournamentEntry", e.id, {
            name: e.name,
            clientIds: [captain.id],
            teamId: side.id,
            teamSize: side.teamSize,
            fee: e.fee,
            fromGrid: true,
          });
        }
      }
      return {
        ...bookings[0],
        bookingIds: bookings.map((b) => b.id),
        courtNames: courts.map((c) => c.name),
        tournamentName: t.name,
        tournamentCreated: created,
      };
    } catch (e) {
      return mapOverlapError(e);
    }
  });
}

/**
 * Inscripciones cobrables desde la planilla del día para un bloque de torneo: la del capitán
 * (torneo por equipos) o las de la categoría del bloque (torneo mensual; todas si no coincide ninguna).
 */
async function playersOf(bookingId: string): Promise<Set<string>> {
  const rows = await db.bookingParticipant.findMany({
    where: { bookingId },
    select: { clientId: true },
  });
  return new Set(rows.map((r) => r.clientId));
}

export async function listBookingEntries(actor: SessionUser, bookingId: string) {
  assertAuthenticated(actor);
  const b = await db.booking.findUnique({
    where: { id: bookingId },
    include: { tournament: true },
  });
  if (!b?.tournament) return [];
  const rows = await db.tournamentEntry.findMany({
    where: { tournamentId: b.tournament.id },
    include: {
      payments: { orderBy: { paidAt: "asc" } },
      team: { select: { teamSize: true } },
    },
    orderBy: { name: "asc" },
  });
  type Row = Omit<(typeof rows)[number], "team"> & { team?: { teamSize: number } | null };
  const view = (e: Row, payments = e.payments, teamSize = e.team?.teamSize ?? null) => ({
    id: e.id,
    name: e.name,
    category: e.category,
    /** PARTIDO = liga: lo que paga cada equipo (local y visitante) por el partido. */
    kind: (e.teamId ? (b.tournament!.liga ? "PARTIDO" : "LOCALIA") : "INSCRIPCION") as
      "LOCALIA" | "PARTIDO" | "INSCRIPCION",
    due: e.fee ?? b.tournament!.entryFee,
    paid: sumActive(payments),
    /** Localía: jugadores del equipo (6 o 4), para cobrarla en partes, una por jugador. */
    teamSize,
    payments: payments.map((p) => ({
      id: p.id,
      amount: p.amount,
      method: p.method,
      voided: p.voided,
      paidAt: p.paidAt.toISOString(),
      notes: p.notes,
      participantName: null as string | null,
    })),
  });
  if (b.tournament.format === "EQUIPOS" && b.teamId) {
    // Una sola localía por equipo y fecha, la vea desde el bloque que la vea: la más antigua junta
    // los pagos de todas las de ese día (mismo cálculo que la deuda del capitán y que el cobro).
    // Liga: una por cada equipo del partido (local y visitante).
    const out: ReturnType<typeof view>[] = [];
    for (const teamId of b.awayTeamId ? [b.teamId, b.awayTeamId] : [b.teamId]) {
      const group = await localiaEntries(db, teamId, b.date);
      if (!group.length || (await cancelledLocalias(db, group)).size) continue;
      const payments = group
        .flatMap((x) => x.payments)
        .sort((p, q) => p.paidAt.getTime() - q.paidAt.getTime());
      const team = await db.tournamentTeam.findUnique({
        where: { id: teamId },
        select: { teamSize: true },
      });
      out.push(view(group[0], payments, team?.teamSize ?? null));
    }
    return out;
  }
  let mine = rows;
  if (b.tournament.format === "EQUIPOS") {
    // La localía de este partido (los bloques de un mismo partido comparten fecha, hora y capitán).
    const siblings = await db.booking.findMany({
      where: {
        tournamentId: b.tournament.id,
        date: b.date,
        startMin: b.startMin,
        clientId: b.clientId,
      },
      select: { id: true },
    });
    const ids = new Set(siblings.map((x) => x.id));
    mine = rows.filter((e) => e.bookingId && ids.has(e.bookingId));
  } else if (b.tournament.format === "MENSUAL" && (await playersOf(b.id)).size) {
    // Partido con jugadores cargados: sus inscripciones (las pagas figuran al día).
    const players = await playersOf(b.id);
    mine = rows.filter((e) => idsOf(e.clientIds).some((id) => players.has(id)));
  } else if (b.label) {
    const cat = normalizeName(b.label);
    const byCat = rows.filter((e) => e.category && normalizeName(e.category) === cat);
    if (byCat.length) mine = byCat;
  }
  return mine.map((e) => view(e));
}

export type BookingEntry = Awaited<ReturnType<typeof listBookingEntries>>[number];
