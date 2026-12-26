"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/server/action";
import { createClient, deleteClient, updateClient } from "@/server/clients";

export async function saveClientAction(
  input: Record<string, unknown>,
): Promise<ActionResult<{ id: string }>> {
  const r = await run(async (actor) => {
    const c = input.id ? await updateClient(actor, input) : await createClient(actor, input);
    return { id: c.id };
  });
  if (r.ok) revalidatePath("/clientes");
  return r;
}

export async function deleteClientAction(id: string): Promise<ActionResult<{ archived: boolean }>> {
  const r = await run((actor) => deleteClient(actor, id));
  if (r.ok) revalidatePath("/clientes");
  return r;
}
