"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/server/action";
import { markNotificationsRead } from "@/server/notifications";
import { createSlotAlert, deleteSlotAlert } from "@/server/slot-alerts";

export async function markNotificationsReadAction(): Promise<ActionResult<{ marked: number }>> {
  const r = await run((actor) => markNotificationsRead(actor));
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

export async function createSlotAlertAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await createSlotAlert(actor, input);
    return undefined;
  });
  if (r.ok) revalidatePath("/avisos");
  return r;
}

export async function deleteSlotAlertAction(id: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await deleteSlotAlert(actor, id);
    return undefined;
  });
  if (r.ok) revalidatePath("/avisos");
  return r;
}
