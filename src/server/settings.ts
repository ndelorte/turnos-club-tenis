import { suggestPrice, type Tariffs } from "@/domain/pricing";
import { DEFAULT_WA_TEMPLATES } from "@/domain/whatsapp";
import { DEFAULT_OPENING_HOURS, type OpeningHoursRow } from "@/domain/schedule";
import { z } from "zod";
import {
  DEFAULT_ENABLED_METHODS,
  PAYMENT_METHODS,
  TIMES_PER_WEEK,
  TIMES_PER_WEEK_PLANS,
  TRAINING_PLANS,
  type PaymentMethod,
  type TrainingPlanKey,
} from "@/domain/types";
import { studentPlanForMonth } from "@/domain/monthly";
import { addDays, monthOf, todayInClub } from "@/domain/time";
import { db, writeTx, type DbLike, type Tx } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertAdmin } from "./auth";
import { notFound, validation } from "./errors";
import { parseInput } from "./validate";

export const SETTING_DEFAULTS: Record<string, string> = {
  club_name: "Club de Tenis Demo",
  payment_methods_enabled: DEFAULT_ENABLED_METHODS.join(","),
  precio_entrenamiento_mensual_default: "0",
  plan_1dia: "0",
  plan_2dias: "0",
  plan_3dias: "0",
  plan_escuelita: "0",
  plan_menores: "0",
  precio_sin_luz: "10000",
  precio_con_luz: "14000",
  precio_particular_manana: "12000",
  precio_particular_tarde: "12000",
  precio_equipos_6: "0",
  precio_equipos_4: "0",
  precio_interparque: "12000",
  precio_torneo_single: "40000",
  precio_torneo_doble: "28000",
  descuento_torneo_single: "20",
  precio_master_single: "40000",
  precio_master_doble: "28000",
  precio_liga_partido: "90000",
  precio_liga_inscripcion: "120000",
  ...DEFAULT_WA_TEMPLATES,
};

export async function getSetting(key: string, client: DbLike = db): Promise<string> {
  const row = await client.setting.findUnique({ where: { key } });
  return row?.value ?? SETTING_DEFAULTS[key] ?? "";
}

export async function getSettings(client: DbLike = db): Promise<Record<string, string>> {
  const rows = await client.setting.findMany();
  return { ...SETTING_DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
}

export async function getOpeningHours(client: DbLike = db): Promise<OpeningHoursRow[]> {
  const rows = await client.openingHours.findMany({ orderBy: { weekday: "asc" } });
  return rows.length ? rows : DEFAULT_OPENING_HOURS;
}

// ------------------------------------------------------------------ tarifas (ADMIN)

/** Clave de `Setting` de cada tarifa (precios en ARS, enteros). */
export const TARIFF_KEYS = {
  sinLuz: "precio_sin_luz",
  conLuz: "precio_con_luz",
  particularManana: "precio_particular_manana",
  particularTarde: "precio_particular_tarde",
  equipos6: "precio_equipos_6",
  equipos4: "precio_equipos_4",
  interparque: "precio_interparque",
  torneoSingle: "precio_torneo_single",
  torneoDoble: "precio_torneo_doble",
  torneoDescuentoSingle: "descuento_torneo_single",
  masterSingle: "precio_master_single",
  masterDoble: "precio_master_doble",
  ligaPartido: "precio_liga_partido",
  ligaInscripcion: "precio_liga_inscripcion",
} as const satisfies Record<keyof Tariffs, string>;

const tariffsSchema = z.object(
  Object.fromEntries(
    (Object.keys(TARIFF_KEYS) as (keyof Tariffs)[]).map((k) => [
      k,
      z
        .number({ message: "Ingresá un precio." })
        .int("El precio debe ser un entero.")
        .min(0, "El precio no puede ser negativo.")
        .max(
          k === "torneoDescuentoSingle" ? 100 : Number.MAX_SAFE_INTEGER,
          "El descuento no puede superar 100%.",
        ),
    ]),
  ) as Record<keyof Tariffs, z.ZodNumber>,
);

/** Tarifas vigentes (cualquier usuario autenticado las usa para sugerir precios). */
export async function getTariffs(client: DbLike = db): Promise<Tariffs> {
  const s = await getSettings(client);
  const n = (k: keyof Tariffs) => Number.parseInt(s[TARIFF_KEYS[k]], 10) || 0;
  return {
    sinLuz: n("sinLuz"),
    conLuz: n("conLuz"),
    particularManana: n("particularManana"),
    particularTarde: n("particularTarde"),
    equipos6: n("equipos6"),
    equipos4: n("equipos4"),
    interparque: n("interparque"),
    torneoSingle: n("torneoSingle"),
    torneoDoble: n("torneoDoble"),
    torneoDescuentoSingle: n("torneoDescuentoSingle"),
    masterSingle: n("masterSingle"),
    masterDoble: n("masterDoble"),
    ligaPartido: n("ligaPartido"),
    ligaInscripcion: n("ligaInscripcion"),
  };
}

export async function listTariffs(actor: SessionUser) {
  assertAdmin(actor);
  return getTariffs();
}

const PRICED_TYPES = ["DIA", "FIJO", "CLASE_PARTICULAR", "INTERPARQUE"];

/**
 * Aplica las tarifas nuevas a los turnos futuros (hoy en adelante) y a los fijos. Sólo toca los que
 * seguían al precio sugerido por las tarifas anteriores (los editados a mano se respetan) y los
 * turnos sin cobros registrados.
 */
async function repriceFuture(tx: DbLike, before: Tariffs, after: Tariffs, today: string) {
  // Días con hora de luz cargada: cada turno se compara con su precio partido sin/con luz.
  const lightsOn = new Map(
    (await tx.dayLights.findMany({ where: { date: { gte: today } } })).map((l) => [
      l.date,
      l.onMin,
    ]),
  );
  const follows = (r: {
    type: string;
    startMin: number;
    endMin: number;
    lights: boolean;
    price: number;
    date?: string;
  }) => {
    const lightsOnMin = r.date ? (lightsOn.get(r.date) ?? null) : null;
    return suggestPrice({ tariffs: before, ...r, lightsOnMin }).price === r.price
      ? suggestPrice({ tariffs: after, ...r, lightsOnMin }).price
      : null;
  };
  let bookings = 0;
  const rows = await tx.booking.findMany({
    where: {
      status: "CONFIRMADO",
      date: { gte: today },
      type: { in: PRICED_TYPES },
      payments: { none: { voided: false } },
    },
  });
  for (const b of rows) {
    const price = follows(b);
    if (price === null || price === b.price) continue;
    await tx.booking.update({ where: { id: b.id }, data: { price } });
    bookings++;
  }
  let series = 0;
  const all = await tx.recurringSeries.findMany({ where: { type: { in: PRICED_TYPES } } });
  for (const r of all) {
    const price = follows(r);
    if (price === null || price === r.price) continue;
    await tx.recurringSeries.update({ where: { id: r.id }, data: { price } });
    series++;
  }
  return { bookings, series };
}

export async function saveTariffs(actor: SessionUser, input: unknown, opts: { now?: Date } = {}) {
  assertAdmin(actor);
  const d = parseInput(tariffsSchema, input);
  return writeTx(async (tx) => {
    const before = await getTariffs(tx);
    for (const k of Object.keys(TARIFF_KEYS) as (keyof Tariffs)[])
      await tx.setting.upsert({
        where: { key: TARIFF_KEYS[k] },
        update: { value: String(d[k]) },
        create: { key: TARIFF_KEYS[k], value: String(d[k]) },
      });
    const repriced = await repriceFuture(tx, before, d, todayInClub(opts.now));
    await audit(tx, actor.id, "TARIFFS_UPDATE", "Setting", "tarifas", {
      from: before,
      to: d,
      repriced,
    });
    return d;
  });
}

// ------------------------------------------------- canchas, horarios y datos del club (ADMIN)

export async function listCourts(actor: SessionUser) {
  assertAdmin(actor);
  return db.court.findMany({ orderBy: { number: "asc" } });
}

const courtSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, "Ingresá el nombre de la cancha.").max(60),
  active: z.boolean().default(true),
});

/** Crea o edita una cancha. Al desactivar informa cuántos turnos futuros confirmados tiene. */
export async function saveCourt(actor: SessionUser, input: unknown, opts: { now?: Date } = {}) {
  assertAdmin(actor);
  const d = parseInput(courtSchema, input);
  return writeTx(async (tx) => {
    if (!d.id) {
      const last = await tx.court.findFirst({ orderBy: { number: "desc" } });
      const court = await tx.court.create({
        data: { number: (last?.number ?? 0) + 1, name: d.name, active: d.active },
      });
      await audit(tx, actor.id, "COURT_CREATE", "Court", court.id, d);
      return { court, futureBookings: 0 };
    }
    const cur = await tx.court.findUnique({ where: { id: d.id } });
    if (!cur) throw notFound("La cancha");
    const court = await tx.court.update({
      where: { id: d.id },
      data: { name: d.name, active: d.active },
    });
    let futureBookings = 0;
    if (cur.active && !d.active) {
      futureBookings = await tx.booking.count({
        where: { courtId: d.id, status: "CONFIRMADO", date: { gte: todayInClub(opts.now) } },
      });
    }
    await audit(tx, actor.id, "COURT_UPDATE", "Court", court.id, { ...d, futureBookings });
    return { court, futureBookings };
  });
}

const hoursSchema = z
  .array(
    z.object({
      weekday: z.number().int().min(0).max(6),
      openMin: z.number().int(),
      closeMin: z.number().int(),
      closed: z.boolean(),
    }),
  )
  .length(7, "Se esperan los 7 días de la semana.");

export async function saveOpeningHours(actor: SessionUser, input: unknown) {
  assertAdmin(actor);
  const rows = parseInput(hoursSchema, input);
  if (new Set(rows.map((r) => r.weekday)).size !== 7)
    throw validation("Hay días de la semana repetidos.");
  for (const r of rows) {
    if (r.closed) continue;
    if (r.openMin % 30 !== 0 || r.closeMin % 30 !== 0)
      throw validation("Los horarios deben ser múltiplos de 30 minutos.");
    if (r.openMin < 0 || r.closeMin > 24 * 60 || r.closeMin - r.openMin < 60)
      throw validation("Cada día abierto debe tener al menos 1 hora de atención.");
  }
  await writeTx(async (tx) => {
    for (const r of rows) {
      await tx.openingHours.upsert({ where: { weekday: r.weekday }, update: r, create: r });
    }
    await audit(tx, actor.id, "HOURS_UPDATE", "OpeningHours", "all", rows);
  });
}

const SETTING_KEYS = [
  "club_name",
  "wa_confirmacion",
  "wa_recordatorio",
  "wa_deuda",
  "payment_methods_enabled",
  "precio_entrenamiento_mensual_default",
  ...TRAINING_PLANS.map((p) => p.setting),
] as const;

export async function saveSettings(actor: SessionUser, input: unknown) {
  assertAdmin(actor);
  const d = parseInput(
    z.record(z.string(), z.string().trim().min(1, "El valor no puede estar vacío.").max(1000)),
    input,
  );
  const keys = Object.keys(d);
  if (keys.some((k) => !(SETTING_KEYS as readonly string[]).includes(k)))
    throw validation("Clave de configuración inválida.");
  if (d.payment_methods_enabled !== undefined) {
    const list = d.payment_methods_enabled.split(",").map((x) => x.trim());
    if (!list.length || list.some((m) => !(PAYMENT_METHODS as readonly string[]).includes(m)))
      throw validation("Medios de pago inválidos.");
    d.payment_methods_enabled = [...new Set(list)].join(",");
  }
  for (const k of ["precio_entrenamiento_mensual_default", ...TRAINING_PLANS.map((p) => p.setting)])
    if (d[k] !== undefined && !/^\d{1,9}$/.test(d[k]))
      throw validation("El precio mensual debe ser un número entero.");
  await writeTx(async (tx) => {
    for (const [key, value] of Object.entries(d)) {
      await tx.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
    }
    await repriceStudentPlans(tx, actor.id, d);
    await audit(tx, actor.id, "SETTINGS_UPDATE", "Setting", keys.join(","), d);
  });
}

/**
 * Al cambiar el precio de un plan «N días por semana», los alumnos que vienen N veces pasan a pagar
 * el precio nuevo desde este mes, o desde el próximo si este mes ya pagaron algo. Los meses anteriores
 * conservan el precio de entonces.
 */
async function repriceStudentPlans(tx: Tx, userId: string, d: Record<string, string>) {
  const changed = TIMES_PER_WEEK.filter((n) => d[TIMES_PER_WEEK_PLANS[n].setting] !== undefined);
  if (!changed.length) return;
  const thisMonth = monthOf(todayInClub());
  const nextMonth = monthOf(addDays(`${thisMonth}-01`, 31));
  const rows = await tx.studentPlanChange.findMany();
  const byStudent = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = `${r.seriesId}:${r.clientId}`;
    byStudent.set(k, [...(byStudent.get(k) ?? []), r]);
  }
  const paidNow = new Set(
    (
      await tx.payment.findMany({
        where: { period: thisMonth, voided: false, seriesId: { not: null } },
        select: { seriesId: true, clientId: true },
      })
    ).map((p) => `${p.seriesId}:${p.clientId}`),
  );
  for (const n of changed) {
    const price = Number(d[TIMES_PER_WEEK_PLANS[n].setting]);
    for (const [k, list] of byStudent) {
      const effectiveFrom = paidNow.has(k) ? nextMonth : thisMonth;
      const cur = studentPlanForMonth(list, effectiveFrom);
      if (!cur || cur.timesPerWeek !== n || cur.monthlyPrice === price) continue;
      const { seriesId, clientId } = list[0];
      await tx.studentPlanChange.upsert({
        where: { seriesId_clientId_effectiveFrom: { seriesId, clientId, effectiveFrom } },
        update: { monthlyPrice: price, createdById: userId },
        create: {
          seriesId,
          clientId,
          effectiveFrom,
          timesPerWeek: n,
          monthlyPrice: price,
          createdById: userId,
        },
      });
    }
  }
}

/** Medios de pago habilitados para nuevos cobros/ventas (los registros históricos siguen válidos). */
export async function getEnabledMethods(client: DbLike = db): Promise<PaymentMethod[]> {
  const raw = await getSetting("payment_methods_enabled", client);
  const list = raw
    .split(",")
    .map((x) => x.trim())
    .filter((m): m is PaymentMethod => (PAYMENT_METHODS as readonly string[]).includes(m));
  return list.length ? list : DEFAULT_ENABLED_METHODS;
}

export async function assertMethodEnabled(method: string, client: DbLike = db) {
  const enabled = await getEnabledMethods(client);
  if (!(enabled as string[]).includes(method)) {
    throw validation(
      "Ese medio de pago no está habilitado. Un administrador puede habilitarlo en Config.",
    );
  }
}

export async function getDefaultMonthlyPrice(client: DbLike = db): Promise<number> {
  const n = Number(await getSetting("precio_entrenamiento_mensual_default", client));
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/** Cuota mensual del plan de entrenamiento elegido (Config → Entrenamientos). */
export async function getPlanPrice(plan: TrainingPlanKey, client: DbLike = db): Promise<number> {
  const def = TRAINING_PLANS.find((p) => p.key === plan)!;
  return Number(await getSetting(def.setting, client)) || 0;
}
