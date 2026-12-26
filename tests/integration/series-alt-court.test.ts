import { beforeAll, describe, expect, it } from "vitest";
import { addDays, todayInClub } from "@/domain/time";
import { createBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { createSeries } from "@/server/recurring";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
beforeAll(async () => {
  ctx = await seedTestDb();
});

describe("turno fijo con la cancha ocupada", () => {
  it("ofrece las canchas que están libres en todo el horario de la serie", async () => {
    const [c1, c2, c3] = ctx.courts;
    const from = addDays(todayInClub(), 10);
    const cl = (await createClient(ctx.recep, { name: "Fijo Alt" })).id;
    // Cancha 1 ocupada en la primera fecha; Cancha 3 ocupada también (no sirve de alternativa)
    for (const c of [c1, c3])
      await createBooking(ctx.recep, {
        courtId: c.id,
        date: from,
        startMin: 18 * 60,
        endMin: 19 * 60,
        type: "DIA",
      });
    const serie = {
      type: "FIJO" as const,
      courtId: c1.id,
      weekday: new Date(`${from}T12:00:00Z`).getUTCDay(),
      startMin: 18 * 60,
      endMin: 19 * 60,
      validFrom: from,
      validUntil: addDays(from, 14),
      clientId: cl,
    };
    const r = await createSeries(ctx.recep, serie);
    expect(r.applied).toBe(false);
    expect(r.conflicts).toHaveLength(1);
    expect(r.alternativeCourts?.map((c) => c.id)).toEqual([
      c2.id,
      ...ctx.courts.slice(3).map((c) => c.id),
    ]);
    // aceptar el cambio = crear en la cancha libre
    const ok = await createSeries(ctx.recep, { ...serie, courtId: r.alternativeCourts![0].id });
    expect(ok.applied).toBe(true);
    expect(ok.created).toBe(3);
  });
});
