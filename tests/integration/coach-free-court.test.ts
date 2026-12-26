import { beforeAll, describe, expect, it } from "vitest";
import { addDays, todayInClub } from "@/domain/time";
import { db } from "@/server/db";
import { createBooking, getBooking, suggestBookingPrice } from "@/server/bookings";
import { createCoach, updateCoach } from "@/server/coaches";
import { createSeries } from "@/server/recurring";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let courtId: string;
beforeAll(async () => {
  ctx = await seedTestDb();
  courtId = (await db.court.findFirstOrThrow({ orderBy: { number: "asc" } })).id;
});
const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("se esperaba un error");
};
const day = () => addDays(todayInClub(), 3);

describe("profesor sin costo de cancha", () => {
  it("sólo ADMIN lo marca; sus clases particulares valen $0 y el resto no", async () => {
    const paga = await createCoach(ctx.recep, { name: "Profe Paga" });
    const dueno = await createCoach(ctx.admin, { name: "Dueño Profe", freeCourt: true });
    expect((await err(updateCoach(ctx.recep, { id: paga.id, freeCourt: true }))).code).toBe(
      "FORBIDDEN",
    );
    const mk = (coachId: string, startMin: number) =>
      createBooking(ctx.recep, {
        courtId,
        date: day(),
        startMin,
        endMin: startMin + 60,
        type: "CLASE_PARTICULAR",
        coachId,
      });
    const a = await mk(dueno.id, 600);
    expect((await getBooking(ctx.recep, a.id)).price).toBe(0);
    const sug = await suggestBookingPrice(ctx.recep, {
      type: "CLASE_PARTICULAR",
      startMin: 600,
      endMin: 660,
      coachId: dueno.id,
    });
    expect(sug.price).toBe(0);
  });

  it("al marcarlo se ponen en $0 las clases futuras y la serie; al desmarcar vuelve la tarifa", async () => {
    const coach = await createCoach(ctx.admin, { name: "Otro Dueño" });
    const b = await createBooking(ctx.recep, {
      courtId,
      date: day(),
      startMin: 720,
      endMin: 780,
      type: "CLASE_PARTICULAR",
      coachId: coach.id,
    });
    const normal = (await getBooking(ctx.recep, b.id)).price;
    const from = addDays(todayInClub(), 7);
    const serie = await createSeries(ctx.admin, {
      type: "CLASE_PARTICULAR",
      courtId,
      weekday: new Date(`${from}T12:00:00Z`).getUTCDay(),
      startMin: 840,
      endMin: 900,
      validFrom: from,
      validUntil: addDays(from, 14),
      coachId: coach.id,
    });
    expect(serie.applied).toBe(true);
    await updateCoach(ctx.admin, { id: coach.id, freeCourt: true });
    expect((await getBooking(ctx.recep, b.id)).price).toBe(0);
    expect(
      (await db.recurringSeries.findMany({ where: { coachId: coach.id } })).map((s) => s.price),
    ).toEqual([0]);
    await updateCoach(ctx.admin, { id: coach.id, freeCourt: false });
    expect((await getBooking(ctx.recep, b.id)).price).toBe(normal);
    expect(
      await db.auditLog.count({ where: { action: "COACH_FREE_COURT" } }),
    ).toBeGreaterThanOrEqual(2);
  });
});
