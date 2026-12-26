"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, type ActionResult } from "@/server/action";
import { parseInput } from "@/server/validate";
import {
  addEntry,
  addTeam,
  createTournament,
  enrollPair,
  enrollSingles,
  removeEntry,
  removeTeam,
  waiveEntryFee,
} from "@/server/tournaments";
import { importFromWeb, previewWebImport } from "@/server/web-import";
import { importLigaTeams, previewLigaImport } from "@/server/liga-import";
import { convertMatchesToLiga, previewLigaConversion } from "@/server/liga-convert";

function refresh(id?: string) {
  revalidatePath("/torneos");
  if (id) revalidatePath(`/torneos/${id}`);
  revalidatePath("/");
}

export async function createTournamentAction(
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  const r = await run(async (actor) => ({ id: (await createTournament(actor, input)).id }));
  if (r.ok) refresh();
  return r;
}

export async function addEntryAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await addEntry(actor, input);
    return undefined;
  });
  if (r.ok) {
    refresh((input as { tournamentId?: string })?.tournamentId);
    revalidatePath("/clientes");
    revalidatePath("/buffet");
  }
  return r;
}

export async function removeEntryAction(
  tournamentId: string,
  entryId: string,
): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await removeEntry(actor, entryId);
    return undefined;
  });
  if (r.ok) refresh(tournamentId);
  return r;
}

function afterEnroll(input: unknown) {
  refresh((input as { tournamentId?: string })?.tournamentId);
  revalidatePath("/clientes");
  revalidatePath("/buffet");
}

/** Anota a un jugador en una o más categorías single. */
export async function enrollSinglesAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await enrollSingles(actor, input);
    return undefined;
  });
  if (r.ok) afterEnroll(input);
  return r;
}

/** Anota una pareja de dobles o dobles mixto (los dos jugadores, o ninguno). */
export async function enrollPairAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await enrollPair(actor, input);
    return undefined;
  });
  if (r.ok) afterEnroll(input);
  return r;
}

export async function addTeamAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await addTeam(actor, input);
    return undefined;
  });
  if (r.ok) afterEnroll(input);
  return r;
}

export async function removeTeamAction(
  tournamentId: string,
  teamId: string,
): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await removeTeam(actor, teamId);
    return undefined;
  });
  if (r.ok) refresh(tournamentId);
  return r;
}

/** Bonifica (regala) lo que falta de una inscripción: queda cobrada a $0 (sólo ADMIN y coordinadora). */
export async function waiveEntryFeeAction(
  entryId: unknown,
  tournamentId?: string,
): Promise<ActionResult<{ waived: number }>> {
  const r = await run(async (actor) => {
    const id = parseInput(z.string().min(1, "Falta la inscripción."), entryId);
    const { waived } = await waiveEntryFee(actor, id);
    return { waived };
  });
  if (r.ok) {
    refresh(tournamentId);
    revalidatePath("/clientes");
    revalidatePath("/buffet");
  }
  return r;
}

/** Torneo Master: vista previa de lo que se importaría desde la web del club. */
export async function previewWebImportAction(
  input: unknown,
): Promise<ActionResult<Awaited<ReturnType<typeof previewWebImport>>>> {
  return run((actor) => previewWebImport(actor, input));
}

/** Torneo Master: anota en el torneo los inscriptos de la web (el servidor vuelve a leerla). */
export async function importWebAction(
  input: unknown,
): Promise<ActionResult<Awaited<ReturnType<typeof importFromWeb>>>> {
  const r = await run((actor) => importFromWeb(actor, input));
  if (r.ok) {
    afterEnroll(input);
  }
  return r;
}

/** Liga: vista previa de los equipos que se cargarían desde la web del club. */
export async function previewLigaImportAction(
  input: unknown,
): Promise<ActionResult<Awaited<ReturnType<typeof previewLigaImport>>>> {
  return run((actor) => previewLigaImport(actor, input));
}

/** Liga: carga los equipos de la web con su inscripción (el servidor vuelve a leerla). */
export async function importLigaTeamsAction(
  input: unknown,
): Promise<ActionResult<Awaited<ReturnType<typeof importLigaTeams>>>> {
  const r = await run((actor) => importLigaTeams(actor, input));
  if (r.ok) afterEnroll(input);
  return r;
}

/** Liga: partidos de otros torneos por equipos (de hoy en adelante) que se pueden pasar a la liga. */
export async function previewLigaConversionAction(
  tournamentId: string,
): Promise<ActionResult<Awaited<ReturnType<typeof previewLigaConversion>>>> {
  return run((actor) => previewLigaConversion(actor, tournamentId));
}

/** Liga: pasa los partidos elegidos, con el cobro de la liga (pagan los dos equipos). */
export async function convertMatchesToLigaAction(
  input: unknown,
): Promise<ActionResult<{ converted: number }>> {
  const r = await run((actor) => convertMatchesToLiga(actor, input));
  if (r.ok) afterEnroll(input);
  return r;
}
