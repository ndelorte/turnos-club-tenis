"use server";

import { revalidatePath } from "next/cache";
import { run, type ActionResult } from "@/server/action";
import {
  createSeries,
  editSeriesFrom,
  endSeries,
  releaseDate,
  revertRelease,
  type EditSeriesReport,
  type SeriesReport,
} from "@/server/recurring";

function refresh() {
  revalidatePath("/");
  revalidatePath("/fijos");
  revalidatePath("/clases");
}

export async function createSeriesAction(input: unknown): Promise<ActionResult<SeriesReport>> {
  const r = await run((actor) => createSeries(actor, input));
  if (r.ok && r.data.applied) refresh();
  return r;
}

export async function editSeriesAction(input: unknown): Promise<ActionResult<EditSeriesReport>> {
  const r = await run((actor) => editSeriesFrom(actor, input));
  if (r.ok && r.data.applied) refresh();
  return r;
}

export async function endSeriesAction(input: {
  seriesId: string;
  effectiveFrom: string;
}): Promise<ActionResult<{ cancelled: number; keptPaid: string[]; ended: boolean }>> {
  const r = await run((actor) => endSeries(actor, input));
  if (r.ok) refresh();
  return r;
}

export async function releaseDateAction(bookingId: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await releaseDate(actor, bookingId);
    return undefined;
  });
  if (r.ok) refresh();
  return r;
}

export async function revertReleaseAction(bookingId: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await revertRelease(actor, bookingId);
    return undefined;
  });
  if (r.ok) refresh();
  return r;
}
