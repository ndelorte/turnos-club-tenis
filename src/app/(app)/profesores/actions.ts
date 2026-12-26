"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/server/action";
import { createCoach, updateCoach } from "@/server/coaches";

export async function saveCoachAction(input: {
  id?: string;
  name: string;
  phone?: string | null;
  active?: boolean;
  freeCourt?: boolean;
}): Promise<ActionResult> {
  const r = await run(async (actor) => {
    if (input.id) await updateCoach(actor, input);
    else await createCoach(actor, input);
    return undefined;
  });
  if (r.ok) revalidatePath("/profesores");
  return r;
}
