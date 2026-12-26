"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { changeOwnPassword } from "@/server/auth";
import { run, type ActionResult } from "@/server/action";
import { parseInput } from "@/server/validate";

const schema = z.object({
  current: z.string().min(1),
  next: z.string().min(8, "Mínimo 8 caracteres."),
});

export async function changePasswordAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    const d = parseInput(schema, input);
    await changeOwnPassword(actor, d.current, d.next);
    return undefined;
  });
  // El cartel de «contraseña inicial» está en el layout: se actualiza en todas las pantallas.
  if (r.ok) revalidatePath("/", "layout");
  return r;
}
