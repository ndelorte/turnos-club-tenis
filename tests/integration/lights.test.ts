import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createBooking, updateBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { setDayLights } from "@/server/lights";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-11-01T15:00:00Z");
const opts = { now: NOW };
const DAY = "2026-11-10"; // martes

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;

beforeAll(async () => {
  ctx = await seedTestDb();
  for (const [key, value] of [
    ["precio_sin_luz", "10000"],
    ["precio_con_luz", "14000"],
  ])
    await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
  clientId = (await createClient(ctx.recep, { name: "Luz Test", phone: "11 2222-3333" })).id;
});

const dia = (courtIdx: number, startMin: number, endMin: number) =>
  createBooking(
    ctx.recep,
    { courtId: ctx.courts[courtIdx].id, date: DAY, startMin, endMin, type: "DIA", clientId },
    opts,
  );

describe("hora en que se prendió la luz", () => {
  it("recalcula los turnos del día que seguían la tarifa y respeta los editados a mano", async () => {
    const a = await dia(0, 1080, 1140); // 18–19
    const b = await dia(1, 1110, 1170); // 18:30–19:30
    const c = await dia(2, 1050, 1110); // 17:30–18:30
    const manual = await dia(3, 1080, 1140);
    await updateBooking(ctx.recep, { id: manual.id, price: 5000 }, opts);

    const r = await setDayLights(ctx.recep, { date: DAY, onMin: 1110 });
    expect(r.repriced).toBe(2);
    const price = async (id: string) =>
      (await db.booking.findUniqueOrThrow({ where: { id } })).price;
    expect(await price(a.id)).toBe(12000);
    expect(await price(b.id)).toBe(14000);
    expect(await price(c.id)).toBe(10000);
    expect(await price(manual.id)).toBe(5000);

    // un turno nuevo ese día ya sale con el precio partido
    const later = await createBooking(
      ctx.recep,
      { courtId: ctx.courts[2].id, date: DAY, startMin: 1140, endMin: 1200, type: "DIA", clientId },
      opts,
    );
    expect(later.price).toBe(14000);

    // borrar la hora vuelve a la tarifa sin luz
    await setDayLights(ctx.recep, { date: DAY, onMin: null });
    expect(await price(a.id)).toBe(10000);
    expect(await price(b.id)).toBe(10000);
    expect(await db.auditLog.count({ where: { action: "DAY_LIGHTS_SET", entityId: DAY } })).toBe(2);
  });

  it("valida la hora (en punto o y media)", async () => {
    await expect(setDayLights(ctx.recep, { date: DAY, onMin: 1100 })).rejects.toThrow();
  });
});
