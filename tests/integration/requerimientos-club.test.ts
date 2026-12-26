import { beforeAll, describe, expect, it } from "vitest";
import { addDays, todayInClub } from "@/domain/time";
import { db } from "@/server/db";
import { createBooking, getBooking, updateBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { listPriceList } from "@/server/buffet";
import { otherDebtForBooking } from "@/server/payments";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
beforeAll(async () => {
  ctx = await seedTestDb();
});

describe("aviso de deuda activa al cobrar", () => {
  it("cuenta lo que debe el cliente sin contar el mismo turno", async () => {
    const c = await createClient(ctx.recep, { name: "Cliente Deuda Activa" });
    const mk = (courtIdx: number, startMin: number, days: number) =>
      createBooking(ctx.admin, {
        courtId: ctx.courts[courtIdx].id,
        date: addDays(todayInClub(), days),
        startMin,
        endMin: startMin + 60,
        type: "DIA",
        clientId: c.id,
        price: 7000,
        confirmPast: true,
      });
    const hoy = await mk(0, 600, -1);
    expect(await otherDebtForBooking(ctx.recep, hoy.id)).toEqual({
      clientName: "Cliente Deuda Activa",
      debt: 0,
    });
    const otro = await mk(1, 600, -2);
    expect((await otherDebtForBooking(ctx.recep, hoy.id))?.debt).toBe(7000);
    expect((await otherDebtForBooking(ctx.recep, otro.id))?.debt).toBe(7000);
    // un turno sin cliente no tiene aviso
    const sin = await createBooking(ctx.recep, {
      courtId: ctx.courts[2].id,
      date: addDays(todayInClub(), 4),
      startMin: 600,
      endMin: 660,
      type: "DIA",
      label: "Temporal",
    });
    expect(await otherDebtForBooking(ctx.recep, sin.id)).toBeNull();
  });
});

describe("lista de precios", () => {
  it("agrupa por categoría, sólo artículos activos, 'Sin categoría' al final", async () => {
    await db.buffetItem.createMany({
      data: [
        { key: "cuerda a", name: "Cuerda A", unitPrice: 5000, category: "Cuerdas" },
        { key: "cuerda b", name: "Cuerda B", unitPrice: 6000, category: "Cuerdas" },
        {
          key: "cuerda vieja",
          name: "Cuerda vieja",
          unitPrice: 1,
          category: "Cuerdas",
          active: false,
        },
        { key: "suelto zz", name: "Suelto ZZ", unitPrice: 100 },
      ],
      skipDuplicates: true,
    });
    const groups = await listPriceList(ctx.recep);
    const cuerdas = groups.find((g) => g.category === "Cuerdas")!;
    expect(cuerdas.items.map((i) => i.name)).toEqual(["Cuerda A", "Cuerda B"]);
    expect(groups[groups.length - 1].category).toBe("Sin categoría");
  });
});

describe("Interparque: resultado y jugadores", () => {
  it("se carga el resultado en un partido de Interparque; en un turno común, no", async () => {
    const ip = await createBooking(ctx.recep, {
      courtId: ctx.courts[3].id,
      date: addDays(todayInClub(), 6),
      startMin: 600,
      endMin: 660,
      type: "INTERPARQUE",
    });
    await updateBooking(ctx.recep, { id: ip.id, result: "Pérez 6/3 6/4" });
    expect((await getBooking(ctx.recep, ip.id)).result).toBe("Pérez 6/3 6/4");
    const dia = await createBooking(ctx.recep, {
      courtId: ctx.courts[0].id,
      date: addDays(todayInClub(), 6),
      startMin: 900,
      endMin: 960,
      type: "DIA",
      label: "X",
    });
    await expect(updateBooking(ctx.recep, { id: dia.id, result: "x" })).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });
});
