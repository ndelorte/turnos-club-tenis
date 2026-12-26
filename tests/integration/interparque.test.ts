import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createBooking, getBooking } from "@/server/bookings";
import { addParticipant } from "@/server/classes";
import { clientBalance, registerPayment } from "@/server/payments";
import { createClient } from "@/server/clients";
import { saveTariffs, getTariffs } from "@/server/settings";
import { occupancyReport } from "@/server/reports";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-01T15:00:00Z");
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;

beforeAll(async () => {
  ctx = await seedTestDb();
});

async function err(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("se esperaba un error");
}

const mk = async (name: string) => createClient(ctx.recep, { name });

describe("reserva «Interparque»", () => {
  it("el precio sugerido es el fijo por jugador de Config (editable)", async () => {
    const t = await getTariffs();
    expect(t.interparque).toBe(12000);
    await saveTariffs(ctx.admin, { ...t, interparque: 13000 }, opts);
    expect((await getTariffs()).interparque).toBe(13000);
    await saveTariffs(ctx.admin, { ...t, interparque: 12000 }, opts);
  });

  it("2 jugadores, cada uno con su deuda; cobrar a uno no toca al otro; el tercero no entra", async () => {
    const [a, b, c] = [await mk("Ip Uno"), await mk("Ip Dos"), await mk("Ip Tres")];
    const bk = await createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2026-11-05",
        startMin: 600,
        endMin: 720,
        type: "INTERPARQUE",
        price: 12000,
      },
      opts,
    );
    expect(bk.capacity).toBe(2);
    await addParticipant(ctx.recep, { bookingId: bk.id, clientId: a.id });
    await addParticipant(ctx.recep, { bookingId: bk.id, clientId: b.id });
    const full = await err(addParticipant(ctx.recep, { bookingId: bk.id, clientId: c.id }));
    expect(full.code).toBe("VALIDATION");

    const view = await getBooking(ctx.recep, bk.id);
    expect(view.participants.map((p) => p.due)).toEqual([12000, 12000]);

    const pa = view.participants.find((p) => p.clientId === a.id)!;
    await registerPayment(
      ctx.recep,
      { participantId: pa.id, amount: 12000, method: "EFECTIVO" },
      opts,
    );
    // la deuda de cada uno es su parte (el partido todavía no se jugó: figura en el detalle)
    const itemOf = async (id: string) =>
      (await clientBalance(ctx.recep, id, opts)).items.find((i) => i.bookingId === bk.id)!;
    expect(await itemOf(a.id)).toMatchObject({ due: 12000, paid: 12000 });
    expect(await itemOf(b.id)).toMatchObject({ due: 12000, paid: 0 });
  });

  it("no se cobra el turno completo y sí cuenta como ocupación", async () => {
    const bk = await db.booking.findFirstOrThrow({ where: { type: "INTERPARQUE" } });
    const e = await err(
      registerPayment(ctx.recep, { bookingId: bk.id, amount: 100, method: "EFECTIVO" }, opts),
    );
    expect(e.code).toBe("VALIDATION");
    const r = await occupancyReport(ctx.admin, { from: "2026-11-05", to: "2026-11-05" });
    expect(r.byType.some((x) => x.type === "INTERPARQUE")).toBe(true);
  });
});
