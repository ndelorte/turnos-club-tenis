import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createBooking } from "@/server/bookings";
import { createSale, settleBuffetSales } from "@/server/buffet";
import { setCashClose } from "@/server/cash";
import { createClient } from "@/server/clients";
import { clientBalance, registerPayment, registerPayments } from "@/server/payments";
import { clubDateOf } from "@/domain/time";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-11-06T15:00:00Z"); // viernes 06/11, 12:00 BA
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;

beforeAll(async () => {
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Pago Atrasado" })).id;
});

const turno = (startMin: number) =>
  createBooking(
    ctx.recep,
    {
      courtId: ctx.courts[0].id,
      date: "2026-11-06",
      startMin,
      endMin: startMin + 60,
      type: "DIA",
      clientId,
      price: 10000,
      confirmPast: true,
    },
    opts,
  );

describe("fecha de pago elegida al cobrar una deuda", () => {
  it("un pago con fecha de hace dos días entra en la caja de ese día", async () => {
    const b = await turno(600);
    const r = await registerPayment(
      ctx.recep,
      { bookingId: b.id, amount: 10000, method: "EFECTIVO", paidOn: "2026-11-04" },
      opts,
    );
    expect(r.cashClosed).toBe(false);
    const p = await db.payment.findFirstOrThrow({ where: { bookingId: b.id } });
    expect(clubDateOf(p.paidAt)).toBe("2026-11-04");
  });

  it("dos medios con fecha: los dos pagos quedan en ese día", async () => {
    const b = await turno(720);
    await registerPayments(
      ctx.recep,
      {
        bookingId: b.id,
        parts: [
          { amount: 4000, method: "EFECTIVO" },
          { amount: 6000, method: "MERCADOPAGO" },
        ],
        paidOn: "2026-11-05",
      },
      opts,
    );
    const ps = await db.payment.findMany({ where: { bookingId: b.id } });
    expect(ps.map((p) => clubDateOf(p.paidAt))).toEqual(["2026-11-05", "2026-11-05"]);
  });

  it("no admite fechas futuras y avisa si la caja de ese día ya estaba cerrada", async () => {
    const b = await turno(840);
    await expect(
      registerPayment(
        ctx.recep,
        { bookingId: b.id, amount: 1000, method: "EFECTIVO", paidOn: "2026-11-07" },
        opts,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await setCashClose(ctx.admin, {
      date: "2026-11-03",
      realEfectivo: 0,
      realTransferencia: null,
      realMercadoPago: null,
    });
    const r = await registerPayment(
      ctx.recep,
      { bookingId: b.id, amount: 1000, method: "EFECTIVO", paidOn: "2026-11-03" },
      opts,
    );
    expect(r.cashClosed).toBe(true);
    // pago parcial: el resto sigue como deuda
    expect(
      (await clientBalance(ctx.recep, clientId, opts)).items.find((i) => i.bookingId === b.id),
    ).toMatchObject({ owed: 9000, pay: { bookingId: b.id } });
  });

  it("buffet a cuenta cobrado con fecha pasada", async () => {
    await createSale(ctx.recep, {
      item: "Agua",
      quantity: 1,
      unitPrice: 1500,
      clientId,
      onAccount: true,
    });
    const r = await settleBuffetSales(ctx.recep, {
      clientId,
      method: "EFECTIVO",
      paidOn: "2026-11-04",
    });
    expect(r.count).toBeGreaterThan(0);
    const sale = await db.buffetSale.findFirstOrThrow({ where: { clientId, paid: true } });
    expect(clubDateOf(sale.paidAt!)).toBe("2026-11-04");
  });
});
