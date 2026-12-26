import { z } from "zod";
import { priceForMonth } from "@/domain/monthly";
import { isValidDateStr, isValidMonth, todayInClub } from "@/domain/time";
import { db, writeTx, type DbLike, type Tx } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAdmin, assertAuthenticated } from "./auth";
import { notFound, validation } from "./errors";
import { parseInput } from "./validate";
import { fillRoster, createSeries, editSeriesFrom, endSeries, type SeriesOpts } from "./recurring";
import type { ServiceOpts } from "./bookings";

/** Un horario del grupo: un día de la semana y una franja, en una o más canchas a la vez. */
const slotSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  startMin: z.number().int(),
  endMin: z.number().int(),
  courtIds: z.array(z.string().min(1)).min(1, "Elegí al menos una cancha.").max(4),
});
export type GroupSlotInput = z.infer<typeof slotSchema>;

const scheduleSchema = z
  .string()
  .trim()
  .max(120)
  .transform((v) => v || null);

const nameSchema = z.string().trim().min(1, "Ingresá el nombre del grupo.").max(80);

const createGroupSchema = z.object({
  name: nameSchema,
  coachId: z.string().min(1, "Elegí el profesor del grupo."),
  capacity: z.number().int().min(1).max(100),
  monthlyPrice: z.number().int().min(0),
  /** Horarios con cancha (opcional): sin ellos el grupo no reserva canchas. */
  slots: z.array(slotSchema).default([]),
  /** Días y horarios en texto libre. */
  schedule: scheduleSchema.optional(),
  /** Primer día del grupo; por defecto hoy. */
  validFrom: z.string().refine(isValidDateStr, "Fecha inválida.").optional(),
});

const updateGroupSchema = z.object({
  groupId: z.string().min(1),
  name: nameSchema.optional(),
  coachId: z.string().min(1).optional(),
  capacity: z.number().int().min(1).max(100).optional(),
  monthlyPrice: z.number().int().min(0).optional(),
  /** Mes (AAAA-MM) desde el que rige la nueva cuota; por defecto el mes actual. */
  monthlyPriceFrom: z.string().refine(isValidMonth, "Mes inválido (AAAA-MM).").optional(),
  /** Reemplaza los horarios del grupo (desde hoy en adelante). */
  slots: z.array(slotSchema).min(1, "Cargá al menos un horario.").optional(),
  schedule: scheduleSchema.optional(),
});

const studentSchema = z.object({ groupId: z.string().min(1), clientId: z.string().min(1) });

type SlotKey = { weekday: number; startMin: number; endMin: number; courtId: string };
const keyOf = (s: SlotKey) => `${s.weekday}|${s.startMin}|${s.endMin}|${s.courtId}`;

function targetsOf(slots: GroupSlotInput[]): SlotKey[] {
  const out: SlotKey[] = [];
  for (const s of slots) {
    if (s.endMin <= s.startMin) throw validation("El horario de fin debe ser posterior al inicio.");
    for (const courtId of new Set(s.courtIds)) {
      const t = { weekday: s.weekday, startMin: s.startMin, endMin: s.endMin, courtId };
      if (out.some((o) => keyOf(o) === keyOf(t))) throw validation("Hay un horario repetido.");
      out.push(t);
    }
  }
  return out;
}

function conflictMessage(conflicts: { date: string }[]) {
  const dates = conflicts.map((c) => c.date).slice(0, 4);
  return `Hay otros turnos en esas canchas y horarios (${dates.join(", ")}${conflicts.length > 4 ? "…" : ""}). Liberalos primero.`;
}

async function loadGroup(tx: DbLike, groupId: string) {
  const g = await tx.classGroup.findUnique({
    where: { id: groupId },
    include: { series: { where: { active: true }, orderBy: { createdAt: "asc" } } },
  });
  if (!g || !g.active) throw notFound("El grupo");
  const head = g.series.find((s) => s.isHead);
  if (!head) throw validation("El grupo no tiene horario principal.");
  return { group: g, series: g.series, head };
}

/** Copia el roster de cobro al alta de una serie nueva del grupo y llena sus clases. */
async function seedFollower(tx: Tx, actorId: string, seriesId: string, headId: string) {
  const roster = await tx.seriesParticipant.findMany({ where: { seriesId: headId } });
  for (const r of roster)
    await tx.seriesParticipant.upsert({
      where: { seriesId_clientId: { seriesId, clientId: r.clientId } },
      update: {},
      create: { seriesId, clientId: r.clientId },
    });
  const s = await tx.recurringSeries.findUniqueOrThrow({ where: { id: seriesId } });
  const bookings = await tx.booking.findMany({
    where: { seriesId, status: "CONFIRMADO" },
    select: { id: true },
  });
  await fillRoster(
    tx,
    s,
    bookings.map((b) => b.id),
    actorId,
  );
}

/** Mueve la cuota mensual, su historial, las frecuencias de los alumnos, los pagos y el roster de una serie a otra del mismo grupo. */
async function promoteHead(tx: Tx, from: string, to: string) {
  const old = await tx.recurringSeries.findUniqueOrThrow({ where: { id: from } });
  await tx.seriesPriceChange.deleteMany({ where: { seriesId: to } });
  await tx.seriesPriceChange.updateMany({ where: { seriesId: from }, data: { seriesId: to } });
  await tx.payment.updateMany({ where: { seriesId: from }, data: { seriesId: to } });
  await tx.studentPlanChange.deleteMany({ where: { seriesId: to } });
  await tx.studentPlanChange.updateMany({ where: { seriesId: from }, data: { seriesId: to } });
  const roster = await tx.seriesParticipant.findMany({ where: { seriesId: from } });
  for (const r of roster)
    await tx.seriesParticipant.upsert({
      where: { seriesId_clientId: { seriesId: to, clientId: r.clientId } },
      update: {},
      create: { seriesId: to, clientId: r.clientId },
    });
  await tx.recurringSeries.update({
    where: { id: to },
    data: {
      isHead: true,
      billing: "MENSUAL",
      monthlyPrice: old.monthlyPrice,
      plan: old.plan,
      price: 0,
    },
  });
  await tx.recurringSeries.update({
    where: { id: from },
    data: { isHead: false, billing: "POR_CLASE", monthlyPrice: null, plan: null },
  });
}

export interface GroupReport {
  groupId: string;
}

/** Alta de un grupo (ADMIN): una serie por día y cancha, la primera lleva la cuota mensual. */
export async function createGroup(
  actor: SessionUser,
  input: unknown,
  opts: ServiceOpts = {},
): Promise<GroupReport> {
  assertAdmin(actor);
  const d = parseInput(createGroupSchema, input);
  const targets = targetsOf(d.slots);
  const today = todayInClub(opts.now);
  const validFrom = d.validFrom ?? today;
  return writeTx(async (tx) => {
    if (!(await tx.coach.findUnique({ where: { id: d.coachId } }))) throw notFound("El profesor");
    const group = await tx.classGroup.create({
      data: { name: d.name, schedule: d.schedule ?? null },
    });
    if (!targets.length) {
      // Sin canchas: una serie «de cobro» (sin turnos en la grilla) lleva la cuota y los alumnos.
      const anyCourt = await tx.court.findFirst({ orderBy: { id: "asc" } });
      if (!anyCourt) throw validation("No hay canchas configuradas.");
      const s = await tx.recurringSeries.create({
        data: {
          type: "CLASE_GRUPAL",
          courtId: anyCourt.id,
          weekday: 0,
          startMin: 0,
          endMin: 60,
          validFrom,
          coachId: d.coachId,
          capacity: d.capacity,
          price: 0,
          billing: "MENSUAL",
          monthlyPrice: d.monthlyPrice,
          groupId: group.id,
          isHead: true,
          offGrid: true,
          materializedUntil: "9999-12-31",
          createdById: actor.id,
        },
      });
      await tx.seriesPriceChange.create({
        data: {
          seriesId: s.id,
          effectiveFrom: validFrom.slice(0, 7),
          monthlyPrice: d.monthlyPrice,
          createdById: actor.id,
        },
      });
    }
    let headId: string | null = null;
    for (const t of targets) {
      const isHead = headId === null;
      const r = await createSeries(
        actor,
        {
          type: "CLASE_GRUPAL",
          courtId: t.courtId,
          weekday: t.weekday,
          startMin: t.startMin,
          endMin: t.endMin,
          validFrom,
          coachId: d.coachId,
          capacity: d.capacity,
          billing: isHead ? "MENSUAL" : undefined,
          monthlyPrice: isHead ? d.monthlyPrice : undefined,
        },
        { ...opts, tx, viaGroup: true },
      );
      if (!r.applied) throw validation(conflictMessage(r.conflicts));
      await tx.recurringSeries.update({
        where: { id: r.seriesId! },
        data: { groupId: group.id, isHead },
      });
      if (isHead) headId = r.seriesId!;
    }
    await audit(tx, actor.id, "GROUP_CREATE", "ClassGroup", group.id, {
      name: d.name,
      series: targets.length,
      monthlyPrice: d.monthlyPrice,
    });
    return { groupId: group.id };
  });
}

/** Convierte una clase grupal mensual suelta (sin grupo) en un grupo con nombre (ADMIN). */
export async function adoptSeriesAsGroup(actor: SessionUser, input: unknown) {
  assertAdmin(actor);
  const d = parseInput(z.object({ seriesId: z.string().min(1), name: nameSchema }), input);
  return writeTx(async (tx) => {
    const s = await tx.recurringSeries.findUnique({ where: { id: d.seriesId } });
    if (!s) throw notFound("La serie");
    if (s.groupId) throw validation("La serie ya pertenece a un grupo.");
    if (s.type !== "CLASE_GRUPAL" || s.billing !== "MENSUAL" || !s.active)
      throw validation("Sólo una clase grupal con cuota mensual puede ser un grupo.");
    const group = await tx.classGroup.create({ data: { name: d.name } });
    await tx.recurringSeries.update({
      where: { id: s.id },
      data: { groupId: group.id, isHead: true },
    });
    await audit(tx, actor.id, "GROUP_CREATE", "ClassGroup", group.id, {
      name: d.name,
      adopted: s.id,
    });
    return { groupId: group.id };
  });
}

/** Edita nombre, profesor, cupo, cuota mensual y/o horarios del grupo (ADMIN, desde hoy en adelante). */
export async function updateGroup(actor: SessionUser, input: unknown, opts: ServiceOpts = {}) {
  assertAdmin(actor);
  const d = parseInput(updateGroupSchema, input);
  const today = todayInClub(opts.now);
  return writeTx(async (tx) => {
    const sopts: SeriesOpts = { ...opts, tx, viaGroup: true };
    const { group, series, head } = await loadGroup(tx, d.groupId);
    if ((d.name && d.name !== group.name) || d.schedule !== undefined)
      await tx.classGroup.update({
        where: { id: group.id },
        data: {
          ...(d.name ? { name: d.name } : {}),
          ...(d.schedule !== undefined ? { schedule: d.schedule } : {}),
        },
      });
    if (d.coachId && !(await tx.coach.findUnique({ where: { id: d.coachId } })))
      throw notFound("El profesor");

    // Horarios: se reemplazan por la lista pedida reutilizando las series que coinciden (o editándolas).
    if (d.slots && head.offGrid)
      throw validation("Este grupo no usa canchas: su horario es el texto del grupo.");
    if (d.slots)
      await replaceSlots(tx, actor, { group, series, head }, targetsOf(d.slots), today, sopts);

    const live = await tx.recurringSeries.findMany({
      where: { groupId: group.id, active: true },
      orderBy: { createdAt: "asc" },
    });
    const liveHead = live.find((s) => s.isHead)!;
    for (const s of live) {
      const patch = {
        ...(d.coachId ? { coachId: d.coachId } : {}),
        ...(d.capacity ? { capacity: d.capacity } : {}),
        ...(s.id === liveHead.id && d.monthlyPrice !== undefined
          ? { monthlyPrice: d.monthlyPrice, monthlyPriceFrom: d.monthlyPriceFrom }
          : {}),
      };
      if (!Object.keys(patch).length) continue;
      const fromDate = s.validFrom > today ? s.validFrom : today;
      const r = await editSeriesFrom(actor, { seriesId: s.id, fromDate, ...patch }, sopts);
      if (!r.applied) throw validation(conflictMessage(r.conflicts));
    }
    await audit(tx, actor.id, "GROUP_UPDATE", "ClassGroup", group.id, {
      ...d,
      groupId: undefined,
      slots: d.slots ? d.slots.length : undefined,
    });
    return { groupId: group.id };
  });
}

async function replaceSlots(
  tx: Tx,
  actor: SessionUser,
  g: {
    group: { id: string };
    series: Awaited<ReturnType<typeof loadGroup>>["series"];
    head: Awaited<ReturnType<typeof loadGroup>>["head"];
  },
  targets: SlotKey[],
  today: string,
  sopts: SeriesOpts,
) {
  const current = g.series;
  const wanted = new Map(targets.map((t) => [keyOf(t), t]));
  const kept = new Set<string>();
  const unmatched = current.filter((s) => {
    const k = keyOf(s);
    if (wanted.has(k) && !kept.has(k)) {
      kept.add(k);
      return false;
    }
    return true;
  });
  const fresh = targets.filter((t) => !kept.has(keyOf(t)));
  // Primero se dan de baja las series que sobran (liberan canchas y horarios), después se reubican
  // las que cambian y por último se crean las nuevas.
  const reusable = unmatched.slice(0, fresh.length);
  const toEnd = unmatched.slice(fresh.length);
  // El horario principal no se baja: si sobra, otro lo reemplaza (o se reubica).
  const headWillEnd = toEnd.some((s) => s.isHead);
  if (headWillEnd) {
    const newHead = current.find((s) => !toEnd.includes(s) && !s.isHead);
    if (newHead && !reusable.includes(newHead)) await promoteHead(tx, g.head.id, newHead.id);
    else if (reusable.length)
      throw validation(
        "No se pudo reordenar el horario principal; probá quitar un horario por vez.",
      );
  }
  for (const s of toEnd) {
    const r = await endSeries(actor, { seriesId: s.id, effectiveFrom: today }, sopts);
    void r;
  }
  // Las series reutilizadas se editan al nuevo día/horario/cancha; la principal primero.
  const order = [...reusable].sort((a, b) => Number(b.isHead) - Number(a.isHead));
  for (const [i, s] of order.entries()) {
    const t = fresh[i];
    const fromDate = s.validFrom > today ? s.validFrom : today;
    const r = await editSeriesFrom(
      actor,
      {
        seriesId: s.id,
        fromDate,
        courtId: t.courtId,
        weekday: t.weekday,
        startMin: t.startMin,
        endMin: t.endMin,
      },
      sopts,
    );
    if (!r.applied) throw validation(conflictMessage(r.conflicts));
  }
  const headId = (
    await tx.recurringSeries.findFirstOrThrow({
      where: { groupId: g.group.id, isHead: true, active: true },
    })
  ).id;
  const head = await tx.recurringSeries.findUniqueOrThrow({ where: { id: headId } });
  for (const t of fresh.slice(reusable.length)) {
    const r = await createSeries(
      actor,
      {
        type: "CLASE_GRUPAL",
        courtId: t.courtId,
        weekday: t.weekday,
        startMin: t.startMin,
        endMin: t.endMin,
        validFrom: today,
        coachId: head.coachId,
        capacity: head.capacity,
      },
      { ...sopts },
    );
    if (!r.applied) throw validation(conflictMessage(r.conflicts));
    await tx.recurringSeries.update({
      where: { id: r.seriesId! },
      data: { groupId: g.group.id, isHead: false },
    });
    await seedFollower(tx, actor.id, r.seriesId!, headId);
  }
}

/** Da de baja el grupo desde una fecha (ADMIN): termina todas sus series. */
export async function endGroup(actor: SessionUser, input: unknown, opts: ServiceOpts = {}) {
  assertAdmin(actor);
  const d = parseInput(
    z.object({
      groupId: z.string().min(1),
      effectiveFrom: z.string().refine(isValidDateStr, "Fecha inválida.").optional(),
    }),
    input,
  );
  const today = todayInClub(opts.now);
  const from = d.effectiveFrom ?? today;
  return writeTx(async (tx) => {
    const { group, series } = await loadGroup(tx, d.groupId);
    for (const s of series)
      await endSeries(
        actor,
        { seriesId: s.id, effectiveFrom: from },
        { ...opts, tx, viaGroup: true },
      );
    const stillLive = await tx.recurringSeries.count({
      where: { groupId: group.id, active: true },
    });
    if (!stillLive)
      await tx.classGroup.update({ where: { id: group.id }, data: { active: false } });
    await audit(tx, actor.id, "GROUP_END", "ClassGroup", group.id, { from });
    return { groupId: group.id };
  });
}

/** Suma un alumno al grupo (ADMIN): queda en todos los días y canchas, y se le carga la cuota del mes. */
export async function addGroupStudent(actor: SessionUser, input: unknown, opts: ServiceOpts = {}) {
  assertAdmin(actor);
  const d = parseInput(studentSchema, input);
  const today = todayInClub(opts.now);
  return writeTx(async (tx) => {
    const { series, head } = await loadGroup(tx, d.groupId);
    if (!(await tx.client.findUnique({ where: { id: d.clientId } }))) throw notFound("El cliente");
    const roster = await tx.seriesParticipant.findMany({ where: { seriesId: head.id } });
    if (roster.some((r) => r.clientId === d.clientId))
      throw validation("El alumno ya está en el grupo.");
    if (head.capacity != null && roster.length >= head.capacity)
      throw validation(`El grupo ya completó su cupo (${head.capacity} alumnos).`);
    for (const s of series) {
      await tx.seriesParticipant.upsert({
        where: { seriesId_clientId: { seriesId: s.id, clientId: d.clientId } },
        update: {},
        create: { seriesId: s.id, clientId: d.clientId },
      });
      const next = await tx.booking.findMany({
        where: { seriesId: s.id, status: "CONFIRMADO", date: { gte: today } },
        select: { id: true },
      });
      for (const b of next)
        await tx.bookingParticipant.upsert({
          where: { bookingId_clientId: { bookingId: b.id, clientId: d.clientId } },
          update: {},
          create: { bookingId: b.id, clientId: d.clientId },
        });
    }
    await audit(tx, actor.id, "GROUP_STUDENT_ADD", "ClassGroup", d.groupId, {
      clientId: d.clientId,
    });
    return { groupId: d.groupId };
  });
}

/** Saca un alumno del grupo (ADMIN) de las clases que vienen; sus pagos y clases pasadas quedan. */
export async function removeGroupStudent(
  actor: SessionUser,
  input: unknown,
  opts: ServiceOpts = {},
) {
  assertAdmin(actor);
  const d = parseInput(studentSchema, input);
  const today = todayInClub(opts.now);
  return writeTx(async (tx) => {
    const { series } = await loadGroup(tx, d.groupId);
    for (const s of series) {
      await tx.seriesParticipant.deleteMany({ where: { seriesId: s.id, clientId: d.clientId } });
      const rows = await tx.bookingParticipant.findMany({
        where: {
          clientId: d.clientId,
          booking: { seriesId: s.id, date: { gte: today }, status: { not: "CANCELADO" } },
          payments: { none: { voided: false } },
        },
      });
      for (const p of rows) {
        await tx.payment.updateMany({
          where: { participantId: p.id },
          data: { participantId: null, bookingId: p.bookingId },
        });
        await tx.bookingParticipant.delete({ where: { id: p.id } });
      }
    }
    await audit(tx, actor.id, "GROUP_STUDENT_REMOVE", "ClassGroup", d.groupId, {
      clientId: d.clientId,
    });
    return { groupId: d.groupId };
  });
}

// ---------------------------------------------------------------------------------------------
// Lecturas (ADMIN y RECEPCION)

export interface GroupSlotView {
  weekday: number;
  startMin: number;
  endMin: number;
  courts: { id: string; name: string }[];
}

export interface GroupView {
  id: string;
  name: string;
  coachId: string | null;
  coachName: string | null;
  capacity: number | null;
  /** Cuota del mes actual (puede cambiar mes a mes). */
  monthlyPrice: number;
  headSeriesId: string;
  /** Días y horarios en texto libre. */
  schedule: string | null;
  /** Sin canchas: no reserva turnos en la grilla. */
  offGrid: boolean;
  slots: GroupSlotView[];
  studentCount: number;
  /** Clase grupal mensual suelta, sin nombre de grupo (se puede convertir en grupo). */
  legacy: boolean;
}

function slotsOf(
  series: {
    weekday: number;
    startMin: number;
    endMin: number;
    court: { id: string; name: string };
  }[],
): GroupSlotView[] {
  const map = new Map<string, GroupSlotView>();
  for (const s of series) {
    const k = `${s.weekday}|${s.startMin}|${s.endMin}`;
    const slot = map.get(k) ?? {
      weekday: s.weekday,
      startMin: s.startMin,
      endMin: s.endMin,
      courts: [],
    };
    slot.courts.push({ id: s.court.id, name: s.court.name });
    map.set(k, slot);
  }
  return [...map.values()].sort(
    (a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.startMin - b.startMin,
  );
}

/** Grupos activos (y clases mensuales sueltas, que se muestran igual). */
export async function listGroups(actor: SessionUser): Promise<GroupView[]> {
  assertAuthenticated(actor);
  const today = todayInClub();
  const rows = await db.recurringSeries.findMany({
    where: {
      type: "CLASE_GRUPAL",
      active: true,
      OR: [{ groupId: { not: null } }, { billing: "MENSUAL" }],
    },
    include: {
      court: true,
      coach: true,
      group: true,
      roster: true,
      priceChanges: true,
    },
    orderBy: [{ createdAt: "asc" }],
  });
  const live = rows.filter((s) => !s.validUntil || s.validUntil >= today);
  const byGroup = new Map<string, typeof live>();
  const singles: typeof live = [];
  for (const s of live) {
    if (s.groupId) byGroup.set(s.groupId, [...(byGroup.get(s.groupId) ?? []), s]);
    else if (s.billing === "MENSUAL") singles.push(s);
  }
  const month = today.slice(0, 7);
  const toView = (
    list: typeof live,
    name: string,
    id: string,
    legacy: boolean,
  ): GroupView | null => {
    const head = list.find((s) => s.isHead) ?? list.find((s) => s.billing === "MENSUAL");
    if (!head) return null;
    return {
      id,
      name,
      coachId: head.coachId,
      coachName: head.coach?.name ?? null,
      capacity: head.capacity,
      monthlyPrice: priceForMonth(head.priceChanges, month),
      headSeriesId: head.id,
      schedule: list[0].group?.schedule ?? null,
      offGrid: head.offGrid,
      slots: head.offGrid ? [] : slotsOf(list),
      studentCount: head.roster.length,
      legacy,
    };
  };
  const out: GroupView[] = [];
  for (const [id, list] of byGroup) {
    const v = toView(list, list[0].group!.name, id, false);
    if (v) out.push(v);
  }
  for (const s of singles) {
    const v = toView([s], s.notes?.trim() || "Clase grupal mensual", `serie:${s.id}`, true);
    if (v) out.push(v);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "es"));
}
