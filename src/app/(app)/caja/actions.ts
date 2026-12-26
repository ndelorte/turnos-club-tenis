"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/server/action";
import { setCashClose } from "@/server/cash";
import { createExpense, voidExpense } from "@/server/expenses";

/** Carga o corrige el cierre real de un día (ADMIN; el rol lo verifica el servicio). */
export async function setCashCloseAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await setCashClose(actor, input);
    return undefined;
  });
  if (r.ok) {
    revalidatePath("/caja");
    revalidatePath("/caja/general");
  }
  return r;
}

/** Anota un gasto del club (ADMIN; el rol lo verifica el servicio). */
export async function createExpenseAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await createExpense(actor, input);
    return undefined;
  });
  if (r.ok) revalidatePath("/caja");
  return r;
}

/** Anula un gasto (nunca se borra). */
export async function voidExpenseAction(id: string, reason?: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await voidExpense(actor, id, reason);
    return undefined;
  });
  if (r.ok) revalidatePath("/caja");
  return r;
}
