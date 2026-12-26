import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createTournamentMatch } from "@/server/tournaments";
import {
  cancelUnfilledMonthlyBlocks,
  listNotifications,
  markNotificationsRead,
  unreadNotificationCount,
} from "@/server/notifications";
import { seedTestDb } from "../helpers/fixtures";

const CREATE = { now: new Date("2026-11-01T15:00:00Z") };
// 2026-11-20 en Buenos Aires (UTC-3): 5:59 y 6:00.
const BEFORE_SIX = { now: new Date("2026-11-20T08:59:00Z") };
const AT_SIX = { now: new Date("2026-11-20T09:00:00Z") };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;

beforeAll(async () => {
  ctx = await seedTestDb();
});

const block = (over: Record<string, unknown>) =>
  createTournamentMatch(
    ctx.recep,
    {
      format: "MENSUAL",
      tournamentName: "Mensual Noviembre",
      category: "damas +40A",
      courtId: ctx.courts[0].id,
      date: "2026-11-20",
      startMin: 600,
      endMin: 690,
      ...over,
    },
    CREATE,
  );

describe("cancelación automática de bloques de torneo mensual sin rivales", () => {
  it("a las 6:00 cancela los bloques del día sin jugadores y avisa a la coordinadora", async () => {
    const empty = await block({});
    const named = await block({ courtId: ctx.courts[1].id, players: "Pérez vs Gómez" });
    const tomorrow = await block({ date: "2026-11-21" });

    expect((await cancelUnfilledMonthlyBlocks(BEFORE_SIX)).cancelled).toEqual([]);
    expect((await cancelUnfilledMonthlyBlocks(AT_SIX)).cancelled).toEqual([empty.id]);

    const rows = await db.booking.findMany({
      where: { id: { in: [empty.id, named.id, tomorrow.id] } },
    });
    const status = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(status).toEqual({
      [empty.id]: "CANCELADO",
      [named.id]: "CONFIRMADO",
      [tomorrow.id]: "CONFIRMADO",
    });
    const log = await db.auditLog.findFirst({
      where: { entity: "Booking", entityId: empty.id, action: "BOOKING_CANCEL" },
    });
    expect(JSON.parse(log!.data!)).toMatchObject({ auto: true });

    // Idempotente: correrlo de nuevo no cancela ni avisa dos veces.
    expect((await cancelUnfilledMonthlyBlocks(AT_SIX)).cancelled).toEqual([]);

    expect(await unreadNotificationCount(ctx.coord)).toBe(1);
    expect(await unreadNotificationCount(ctx.recep)).toBeNull(); // recepción no ve la campanita
    expect(await unreadNotificationCount(ctx.admin)).toBe(0); // los avisos de rol son de la coordinadora
    const list = await listNotifications(ctx.coord);
    expect(list).toHaveLength(1);
    expect(list[0].message).toContain("sin rivales");
    expect(list[0].date).toBe("2026-11-20");
    expect(await listNotifications(ctx.recep)).toEqual([]);

    await markNotificationsRead(ctx.coord);
    expect(await unreadNotificationCount(ctx.coord)).toBe(0);
    expect((await listNotifications(ctx.coord))[0].read).toBe(true);
  });
});
