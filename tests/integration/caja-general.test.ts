import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createSale } from "@/server/buffet";
import { getCashSummary, getGeneralCash, setCashClose } from "@/server/cash";
import { AppError } from "@/server/errors";
import { todayInClub } from "@/domain/time";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;

beforeAll(async () => {
  ctx = await seedTestDb();
  await createSale(ctx.recep, { item: "Agua", quantity: 2, unitPrice: 1000, method: "EFECTIVO" });
  await createSale(ctx.recep, {
    item: "Gatorade",
    quantity: 1,
    unitPrice: 3000,
    method: "MERCADOPAGO",
  });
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

const none = { realEfectivo: null, realTransferencia: null, realMercadoPago: null };

describe("caja general", () => {
  it("sin cierre cargado, el día vale lo automático y coincide con la caja", async () => {
    const d = todayInClub();
    const g = await getGeneralCash(ctx.admin, { from: d, to: d });
    const c = await getCashSummary(ctx.admin, { from: d, to: d });
    expect(g.days).toHaveLength(1);
    expect(g.days[0].auto).toEqual({ EFECTIVO: 2000, TRANSFERENCIA: 0, MERCADOPAGO: 3000 });
    expect(g.days[0].effective).toEqual(g.days[0].auto);
    expect(g.effectiveTotal).toBe(c.total);
    expect(g.difference).toBe(0);
  });

  it("lo real reemplaza al automático sólo en los medios cargados y muestra la diferencia", async () => {
    const d = todayInClub();
    await setCashClose(ctx.admin, { date: d, ...none, realEfectivo: 1800, notes: "faltaron 200" });
    const g = await getGeneralCash(ctx.admin, { from: d, to: d });
    expect(g.days[0].effective).toEqual({ EFECTIVO: 1800, TRANSFERENCIA: 0, MERCADOPAGO: 3000 });
    expect(g.days[0].difference).toBe(-200);
    expect(g.days[0].notes).toBe("faltaron 200");
    expect(g.effectiveTotal).toBe(4800);
    expect(g.autoTotal).toBe(5000);
    expect(await db.auditLog.count({ where: { action: "CASH_CLOSE_SET", entityId: d } })).toBe(1);
  });

  it("dejar todo vacío borra el cierre y vuelve al automático", async () => {
    const d = todayInClub();
    const r = await setCashClose(ctx.admin, { date: d, ...none });
    expect(r.cleared).toBe(true);
    expect(await db.cashClose.count({ where: { date: d } })).toBe(0);
    const g = await getGeneralCash(ctx.admin, { from: d, to: d });
    expect(g.effectiveTotal).toBe(5000);
  });

  it("un real en 0 cuenta como corregido (no es lo mismo que vacío)", async () => {
    const d = todayInClub();
    await setCashClose(ctx.admin, { date: d, ...none, realEfectivo: 0 });
    const g = await getGeneralCash(ctx.admin, { from: d, to: d });
    expect(g.days[0].effective.EFECTIVO).toBe(0);
    expect(g.days[0].difference).toBe(-2000);
  });

  it("sólo ADMIN; valida fecha y montos", async () => {
    const d = todayInClub();
    for (const actor of [ctx.recep, ctx.coord]) {
      expect((await err(getGeneralCash(actor, { from: d, to: d }))).code).toBe("FORBIDDEN");
      expect((await err(setCashClose(actor, { date: d, ...none, realEfectivo: 1 }))).code).toBe(
        "FORBIDDEN",
      );
    }
    const bad = (over: Record<string, unknown>) =>
      err(setCashClose(ctx.admin, { date: d, ...none, ...over }));
    expect((await bad({ date: "2026-13-40" })).code).toBe("VALIDATION");
    expect((await bad({ realEfectivo: -5 })).code).toBe("VALIDATION");
    expect((await bad({ realEfectivo: 10.5 })).code).toBe("VALIDATION");
    expect(
      (await err(getGeneralCash(ctx.admin, { from: "2024-01-01", to: "2026-01-01" }))).code,
    ).toBe("VALIDATION");
  });
});
