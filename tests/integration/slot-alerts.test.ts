import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { cancelBooking, createBooking, updateBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { listNotifications } from "@/server/notifications";
import { createSlotAlert, deleteSlotAlert, listMySlotAlerts } from "@/server/slot-alerts";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const opts = { now: new Date("2026-11-02T15:00:00Z") };
const DATE = "2027-03-02"; // martes
const TUE = 2;
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;

beforeAll(async () => {
  // `cancelBooking` usa el reloj del sistema: se fija para que DATE siempre sea futura.
  vi.useFakeTimers({ toFake: ["Date"], now: opts.now });
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Alquila Siempre" })).id;
});

afterAll(() => {
  vi.useRealTimers();
});

const book = (court: number, startMin = 19 * 60, endMin = 21 * 60) =>
  createBooking(
    ctx.recep,
    { courtId: ctx.courts[court].id, date: DATE, startMin, endMin, type: "DIA", clientId },
    opts,
  );

const alertsOf = async (u: typeof ctx.coord) =>
  (await listNotifications(u)).filter((n) => n.message.startsWith("Se liberó lugar"));

describe("alertas de lugar libre", () => {
  it("valida la franja y cada uno ve y borra sólo las suyas", async () => {
    const bad = await createSlotAlert(ctx.coord, {
      weekdays: [TUE],
      startMin: 21 * 60,
      endMin: 19 * 60,
    }).catch((e: AppError) => e);
    expect(bad).toBeInstanceOf(AppError);
    const a = await createSlotAlert(ctx.admin, { weekdays: [3], startMin: 600, endMin: 660 });
    expect(await listMySlotAlerts(ctx.coord)).toEqual([]);
    expect((await deleteSlotAlert(ctx.coord, a.id).catch((e: AppError) => e)).constructor).toBe(
      AppError,
    );
    await deleteSlotAlert(ctx.admin, a.id);
    expect(await listMySlotAlerts(ctx.admin)).toEqual([]);
    // Recepción no tiene campanita ni alertas.
    const denied = await createSlotAlert(ctx.recep, {
      weekdays: [TUE],
      startMin: 19 * 60,
      endMin: 21 * 60,
    }).catch((e: AppError) => e);
    expect((denied as AppError).code).toBe("FORBIDDEN");
  });

  it("avisa cuando una cancelación deja lugar en la franja, y no por cambios de cancha", async () => {
    await createSlotAlert(ctx.coord, { weekdays: [TUE, 4], startMin: 19 * 60, endMin: 21 * 60 });
    await createSlotAlert(ctx.admin, { weekdays: [TUE], startMin: 19 * 60, endMin: 21 * 60 });
    // Otro día de la semana: no le corresponde.
    await createSlotAlert(ctx.admin, { weekdays: [3], startMin: 19 * 60, endMin: 21 * 60 });

    const [c1, , c3] = [await book(0), await book(1), await book(2)];
    const c4 = await book(3);

    // Cancha 3 pasa a la 4 (que se libera antes): no cambia la disponibilidad, no avisa.
    await cancelBooking(ctx.recep, { id: c4.id });
    expect(await alertsOf(ctx.coord)).toHaveLength(1); // la cancelación de la 4 sí avisó
    expect((await alertsOf(ctx.coord))[0].message).toContain(`${ctx.courts[3].name} libre`);
    await updateBooking(ctx.recep, { id: c3.id, courtId: ctx.courts[3].id }, opts);
    expect(await alertsOf(ctx.coord)).toHaveLength(1);

    // Vuelve a llenarse. Cancha 1 se acorta a 19–20: libre 20–21, pero 19–20 sigue lleno (no avisa).
    const c3b = await book(2, 19 * 60, 20 * 60);
    await book(2, 20 * 60, 21 * 60);
    await updateBooking(ctx.recep, { id: c1.id, endMin: 20 * 60 }, opts);
    expect(await alertsOf(ctx.coord)).toHaveLength(1);
    // Cancha 3 pasa de 19–20 a 18–19: libre en canchas distintas por media hora, no continuado.
    // Este cambio lo hace el administrador: a él no se le avisa.
    await updateBooking(ctx.admin, { id: c3b.id, startMin: 18 * 60, endMin: 19 * 60 }, opts);
    const list = await alertsOf(ctx.coord);
    expect(list).toHaveLength(2);
    expect(list[0].date).toBe(DATE);
    expect(list[0].message).toContain("no la misma");

    // Admin: sólo la primera (la segunda la hizo él; su alerta del miércoles no corresponde).
    expect(await alertsOf(ctx.admin)).toHaveLength(1);
    expect(await listNotifications(ctx.recep)).toEqual([]);
    expect(await db.notification.count({ where: { kind: "LUGAR_LIBRE" } })).toBe(3);
  });
});
