import { beforeAll, describe, expect, it } from "vitest";
import { addDays, todayInClub } from "@/domain/time";
import { db } from "@/server/db";
import { getCashSummary } from "@/server/cash";
import { createExpense, listExpenses, voidExpense } from "@/server/expenses";
import { revenueReport } from "@/server/reports";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
beforeAll(async () => {
  ctx = await seedTestDb();
});
const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("se esperaba un error");
};

describe("gastos del club", () => {
  it("sólo ADMIN anota, lista y anula gastos", async () => {
    const input = { concept: "Pelotas", amount: 5000, method: "EFECTIVO", category: "OTROS" };
    expect((await err(createExpense(ctx.recep, input))).code).toBe("FORBIDDEN");
    const e = await createExpense(ctx.admin, input);
    const t = todayInClub();
    expect((await err(listExpenses(ctx.recep, { from: t, to: t }))).code).toBe("FORBIDDEN");
    expect((await err(voidExpense(ctx.recep, e.id))).code).toBe("FORBIDDEN");
  });

  it("valida monto, categoría, medio y fecha (no futura)", async () => {
    const ok = { concept: "Luz", amount: 1000, method: "TRANSFERENCIA", category: "SERVICIOS" };
    for (const bad of [
      { ...ok, amount: 0 },
      { ...ok, concept: " " },
      { ...ok, category: "XX" },
      { ...ok, method: "CHEQUE" },
      { ...ok, date: addDays(todayInClub(), 1) },
      { ...ok, date: "2027-02-31" },
    ])
      expect((await err(createExpense(ctx.admin, bad))).code).toBe("VALIDATION");
  });

  it("anular no borra: queda voided con auditoría, no suma y no se anula dos veces", async () => {
    const e = await createExpense(ctx.admin, {
      concept: "Error de carga",
      amount: 700,
      method: "EFECTIVO",
      category: "OTROS",
    });
    await voidExpense(ctx.admin, e.id, "me equivoqué");
    const row = await db.expense.findUniqueOrThrow({ where: { id: e.id } });
    expect(row).toMatchObject({
      voided: true,
      voidedById: ctx.admin.id,
      voidReason: "me equivoqué",
    });
    expect((await err(voidExpense(ctx.admin, e.id))).message).toMatch(/ya está anulado/);
    expect((await err(voidExpense(ctx.admin, "nope"))).code).toBe("NOT_FOUND");
    expect(await db.auditLog.count({ where: { action: "EXPENSE_VOID", entityId: e.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "EXPENSE_CREATE", entityId: e.id } })).toBe(
      1,
    );
  });

  it("la caja muestra gastos aparte (sin restar) y el reporte calcula el resultado", async () => {
    const day = "2026-09-10";
    const month = "2026-09";
    const before = await getCashSummary(ctx.admin, { from: day, to: day });
    const mk = (amount: number, category: string, method = "EFECTIVO", date = day) =>
      createExpense(ctx.admin, { concept: `g${amount}`, amount, method, category, date });
    await mk(3000, "SERVICIOS");
    await mk(2000, "MANTENIMIENTO", "TRANSFERENCIA");
    const gone = await mk(9999, "OTROS");
    await voidExpense(ctx.admin, gone.id);
    await mk(1500, "SERVICIOS", "EFECTIVO", "2026-09-20");

    const cash = await getCashSummary(ctx.admin, { from: day, to: day });
    // entradas intactas: los gastos no se restan
    expect(cash.total).toBe(before.total);
    expect(cash.byMethod).toEqual(before.byMethod);
    expect(cash.expenses.total).toBe(5000);
    expect(cash.expenses.byMethod).toEqual({ EFECTIVO: 3000, TRANSFERENCIA: 2000 });
    expect(cash.expenses.items.filter((x) => x.voided)).toHaveLength(1);

    const rep = await revenueReport(ctx.admin, { from: "2026-09-01", to: "2026-09-30" });
    const d = rep.rows.find((r) => r.period === day)!;
    expect(d).toMatchObject({ expenses: 5000, net: d.total - 5000 });
    expect(rep.expenses).toBe(6500);
    expect(rep.net).toBe(rep.total - 6500);
    expect(rep.expensesByCategory.map((c) => [c.category, c.amount])).toEqual([
      ["SERVICIOS", 4500],
      ["MANTENIMIENTO", 2000],
    ]);
    const m = await revenueReport(ctx.admin, {
      from: "2026-09-01",
      to: "2026-09-30",
      groupBy: "month",
    });
    expect(m.rows.find((r) => r.period === month)?.expenses).toBe(6500);
  });
});
