"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/server/action";
import { addParticipant, removeParticipant, type ParticipantReport } from "@/server/classes";
import {
  addGroupStudent,
  adoptSeriesAsGroup,
  createGroup,
  endGroup,
  removeGroupStudent,
  updateGroup,
} from "@/server/groups";
import { setStudentPlan } from "@/server/student-plans";

function refresh() {
  revalidatePath("/");
  revalidatePath("/clases");
  revalidatePath("/clientes");
  revalidatePath("/caja");
}

export async function addParticipantAction(
  input: unknown,
): Promise<ActionResult<ParticipantReport>> {
  const r = await run((actor) => addParticipant(actor, input));
  if (r.ok) refresh();
  return r;
}

export async function removeParticipantAction(
  input: unknown,
): Promise<ActionResult<ParticipantReport>> {
  const r = await run((actor) => removeParticipant(actor, input));
  if (r.ok) refresh();
  return r;
}

async function runGroup(
  fn: (actor: Parameters<typeof createGroup>[0]) => Promise<unknown>,
): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await fn(actor);
    return undefined;
  });
  if (r.ok) refresh();
  return r;
}

// Todas son de ADMIN: el rol lo verifica el servicio.
export async function createGroupAction(input: unknown): Promise<ActionResult> {
  return runGroup((a) => createGroup(a, input));
}
export async function updateGroupAction(input: unknown): Promise<ActionResult> {
  return runGroup((a) => updateGroup(a, input));
}
export async function endGroupAction(input: unknown): Promise<ActionResult> {
  return runGroup((a) => endGroup(a, input));
}
export async function addGroupStudentAction(input: unknown): Promise<ActionResult> {
  return runGroup((a) => addGroupStudent(a, input));
}
export async function removeGroupStudentAction(input: unknown): Promise<ActionResult> {
  return runGroup((a) => removeGroupStudent(a, input));
}
export async function adoptSeriesAsGroupAction(input: unknown): Promise<ActionResult> {
  return runGroup((a) => adoptSeriesAsGroup(a, input));
}

/** Veces por semana de un alumno (define su cuota). Sólo ADMIN: lo verifica el servicio. */
export async function setStudentPlanAction(input: unknown): Promise<ActionResult> {
  const r = await runGroup((a) => setStudentPlan(a, input));
  if (r.ok) revalidatePath("/fijos");
  return r;
}
