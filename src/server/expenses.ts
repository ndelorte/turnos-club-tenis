import { z } from "zod";
import { EXPENSE_CATEGORIES, PAYMENT_METHODS } from "@/domain/types";
import { isValidDateStr, todayInClub } from "@/domain/time";
import { db, writeTx } from "./db";
import { audit } from "./audit";
import { assertAdmin, type SessionUser } from "./auth";
import { notFound, validation } from "./errors";
import { parseInput } from "./validate";

export interface ExpenseRow {
  id: string;
  date: string;
  concept: string;
  amount: number;
  method: string;
  category: string;
  voided: boolean;
  voidReason: string | null;
  createdByName: string;
}

const createSchema = z.object({
  date: z.string().optional(),
  concept: z.string().trim().min(1, "Ingresá el concepto del gasto.").max(120),
  amount: z
    .number()
    .int("El monto debe ser un entero.")
    .min(1, "El monto debe ser mayor a 0.")
    .max(100_000_000),
  method: z.enum(PAYMENT_METHODS),
  category: z.enum(EXPENSE_CATEGORIES.map((c) => c.key) as [string, ...string[]]),
});

/** Anota un gasto (sólo ADMIN). La fecha por defecto es hoy; no puede ser futura. */
export async function createExpense(actor: SessionUser, input: unknown) {
  assertAdmin(actor);
  const d = parseInput(createSchema, input);
  const date = d.date || todayInClub();
  if (!isValidDateStr(date)) throw validation("Fecha inválida.");
  if (date > todayInClub()) throw validation("La fecha del gasto no puede ser futura.");
  return writeTx(async (tx) => {
    const e = await tx.expense.create({
      data: {
        date,
        concept: d.concept,
        amount: d.amount,
        method: d.method,
        category: d.category,
        createdById: actor.id,
      },
    });
    await audit(tx, actor.id, "EXPENSE_CREATE", "Expense", e.id, {
      date,
      amount: e.amount,
      method: e.method,
      category: e.category,
      concept: e.concept,
    });
    return { id: e.id };
  });
}

/** Anula un gasto (sólo ADMIN). Nunca se borra: queda `voided` con auditoría. */
export async function voidExpense(actor: SessionUser, id: string, reason?: string) {
  assertAdmin(actor);
  await writeTx(async (tx) => {
    const e = await tx.expense.findUnique({ where: { id } });
    if (!e) throw notFound("El gasto");
    if (e.voided) throw validation("El gasto ya está anulado.");
    await tx.expense.update({
      where: { id },
      data: {
        voided: true,
        voidedById: actor.id,
        voidedAt: new Date(),
        voidReason: reason?.trim() || null,
      },
    });
    await audit(tx, actor.id, "EXPENSE_VOID", "Expense", id, {
      amount: e.amount,
      reason: reason?.trim() || null,
    });
  });
}

/** Gastos con fecha en [from, to] (días del club, inclusive), incluidos los anulados. Sólo ADMIN. */
export async function listExpenses(
  actor: SessionUser,
  range: { from: string; to: string },
): Promise<ExpenseRow[]> {
  assertAdmin(actor);
  if (!isValidDateStr(range.from) || !isValidDateStr(range.to))
    throw validation("Fechas inválidas.");
  const rows = await db.expense.findMany({
    where: { date: { gte: range.from, lte: range.to } },
    include: { createdBy: true },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
  });
  return rows.map((e) => ({
    id: e.id,
    date: e.date,
    concept: e.concept,
    amount: e.amount,
    method: e.method,
    category: e.category,
    voided: e.voided,
    voidReason: e.voidReason,
    createdByName: e.createdBy.name,
  }));
}
