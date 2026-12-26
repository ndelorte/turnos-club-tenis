"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/server/action";

import { saveCourt, saveOpeningHours, saveSettings, saveTariffs } from "@/server/settings";
import { createUser, resetUserPassword, updateUser } from "@/server/users";

export async function saveCourtAction(
  input: unknown,
): Promise<ActionResult<{ futureBookings: number }>> {
  const r = await run(async (actor) => ({
    futureBookings: (await saveCourt(actor, input)).futureBookings,
  }));
  if (r.ok) {
    revalidatePath("/config");
    revalidatePath("/");
  }
  return r;
}

export async function saveHoursAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await saveOpeningHours(actor, input);
    return undefined;
  });
  if (r.ok) {
    revalidatePath("/config");
    revalidatePath("/");
  }
  return r;
}

export async function saveSettingsAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await saveSettings(actor, input);
    return undefined;
  });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

export async function createUserAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await createUser(actor, input);
    return undefined;
  });
  if (r.ok) revalidatePath("/config");
  return r;
}

export async function updateUserAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await updateUser(actor, input);
    return undefined;
  });
  if (r.ok) revalidatePath("/config");
  return r;
}

export async function resetPasswordAction(userId: string, password: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await resetUserPassword(actor, userId, password);
    return undefined;
  });
  if (r.ok) revalidatePath("/config");
  return r;
}

export async function saveTariffsAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await saveTariffs(actor, input);
    return undefined;
  });
  if (r.ok) {
    revalidatePath("/config");
    revalidatePath("/");
  }
  return r;
}
