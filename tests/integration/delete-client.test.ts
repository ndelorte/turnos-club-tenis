import { beforeAll, describe, expect, it } from "vitest";
import { addDays, todayInClub } from "@/domain/time";
import { db } from "@/server/db";
import { createBooking } from "@/server/bookings";
import { createClient, deleteClient } from "@/server/clients";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
beforeAll(async () => {
  ctx = await seedTestDb();
});

describe("eliminar cliente", () => {
  it("sin historial se borra de verdad", async () => {
    const c = await createClient(ctx.recep, { name: "Para Borrar" });
    expect(await deleteClient(ctx.recep, c.id)).toEqual({ archived: false });
    expect(await db.client.findUnique({ where: { id: c.id } })).toBeNull();
  });

  it("con deuda no se puede", async () => {
    const c = await createClient(ctx.recep, { name: "Deudor Borrar" });
    await createBooking(ctx.admin, {
      courtId: ctx.courts[0].id,
      date: addDays(todayInClub(), -2),
      startMin: 600,
      endMin: 660,
      type: "DIA",
      clientId: c.id,
      price: 5000,
      confirmPast: true,
    });
    await expect(deleteClient(ctx.recep, c.id)).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await db.client.findUnique({ where: { id: c.id } }))?.active).toBe(true);
  });

  it("con historial pero sin deuda queda inactivo", async () => {
    const c = await createClient(ctx.recep, { name: "Historial Borrar" });
    await createBooking(ctx.recep, {
      courtId: ctx.courts[1].id,
      date: addDays(todayInClub(), 3),
      startMin: 600,
      endMin: 660,
      type: "DIA",
      clientId: c.id,
    });
    expect(await deleteClient(ctx.recep, c.id)).toEqual({ archived: true });
    expect((await db.client.findUniqueOrThrow({ where: { id: c.id } })).active).toBe(false);
  });
});
