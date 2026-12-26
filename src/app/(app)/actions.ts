"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { run, type ActionResult } from "@/server/action";
import {
  cancelBooking,
  createBooking,
  suggestBookingPrice,
  swapCourts,
  updateBooking,
} from "@/server/bookings";
import { createClient, searchClients } from "@/server/clients";
import { setDayLights } from "@/server/lights";
import { listCoaches } from "@/server/coaches";
import {
  createTournamentMatch,
  listBookingEntries,
  listTeamsByTournamentName,
  changeMatchTournament,
  setMatchPlayers,
  listTournamentNames,
  listTournamentPlayers,
} from "@/server/tournaments";
import type { MatchFormat } from "@/domain/types";

export async function createBookingAction(input: unknown): Promise<ActionResult<{ id: string }>> {
  const r = await run(async (actor) => {
    const b = await createBooking(actor, input);
    return { id: b.id };
  });
  if (r.ok) revalidatePath("/");
  return r;
}

export async function cancelBookingAction(input: unknown): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await cancelBooking(actor, input);
    return undefined;
  });
  if (r.ok) revalidatePath("/");
  return r;
}

const suggestSchema = z.object({
  type: z.string(),
  startMin: z.number().int(),
  endMin: z.number().int(),
  lights: z.boolean().optional(),
  coachId: z.string().nullable().optional(),
  date: z.string().nullable().optional(),
});

export async function suggestPriceAction(input: unknown) {
  return run((actor) => suggestBookingPrice(actor, suggestSchema.parse(input)));
}

export async function searchClientsAction(query: string) {
  return run((actor) => searchClients(actor, String(query ?? "")));
}

export async function createClientAction(input: unknown) {
  return run(async (actor) => {
    const c = await createClient(actor, input);
    return { id: c.id, name: c.name, phone: c.phone, isMember: c.isMember };
  });
}

export async function listCoachesAction() {
  return run((actor) => listCoaches(actor));
}

/** Edita sólo la etiqueta/notas de un turno (p. ej. la categoría de un bloque de torneo). */
export async function updateBookingTextAction(
  id: string,
  input: { label?: string | null; notes?: string | null; players?: string | null },
): Promise<ActionResult> {
  const r = await run(async (actor) => {
    // Sólo se cambia lo que viene (los torneos mensuales no editan «notas»: tienen resultado).
    await updateBooking(actor, {
      id,
      ...("label" in input ? { label: input.label ?? null } : {}),
      ...("notes" in input ? { notes: input.notes ?? null } : {}),
      ...("players" in input ? { players: input.players ?? null } : {}),
    });
    return undefined;
  });
  if (r.ok) revalidatePath("/");
  return r;
}

/** Carga o corrige el resultado de un partido de torneo (vacío lo borra). */
export async function setMatchResultAction(id: string, result: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await updateBooking(actor, { id, result: result.trim() || null });
    return undefined;
  });
  if (r.ok) revalidatePath("/");
  return r;
}

/** Asigna (o cambia) el cliente de un turno que quedó «Sin cliente». */
export async function assignBookingClientAction(
  id: string,
  clientId: string,
): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await updateBooking(actor, { id, clientId });
    return undefined;
  });
  if (r.ok) {
    revalidatePath("/");
    revalidatePath("/clientes");
  }
  return r;
}

/** Mueve un turno a otra cancha y/o horario (arrastrando en la grilla). */
export async function moveBookingAction(
  id: string,
  to: { courtId: string; startMin: number; endMin: number },
): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await updateBooking(actor, { id, ...to });
    return undefined;
  });
  if (r.ok) revalidatePath("/");
  return r;
}

/** ¿Se pueden intercambiar las canchas de dos turnos? (sin escribir) */
export async function canSwapCourtsAction(
  id: string,
  otherId: string,
): Promise<ActionResult<{ possible: boolean }>> {
  return run(async (actor) => {
    const r = await swapCourts(actor, { id, otherId }, { check: true });
    return { possible: r.possible };
  });
}

/** Intercambia las canchas de dos turnos del mismo día (cada uno conserva su horario). */
export async function swapCourtsAction(id: string, otherId: string): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await swapCourts(actor, { id, otherId });
    return undefined;
  });
  if (r.ok) revalidatePath("/");
  return r;
}

/** Reserva un partido de torneo desde la grilla (crea o reutiliza el torneo por nombre). */
export async function createTournamentMatchAction(
  input: unknown,
): Promise<ActionResult<{ id: string; courtNames: string[] }>> {
  const r = await run(async (actor) => {
    const b = await createTournamentMatch(actor, input);
    return { id: b.id, courtNames: b.courtNames };
  });
  if (r.ok) {
    revalidatePath("/");
    revalidatePath("/torneos");
  }
  return r;
}

/** Equipos ya cargados de un torneo por equipos (para elegir el local en la planilla del día). */
export async function tournamentTeamsAction(tournamentName: string) {
  return run((actor) => listTeamsByTournamentName(actor, tournamentName));
}

export async function tournamentNamesAction(format: MatchFormat) {
  return run((actor) => listTournamentNames(actor, format));
}

/** Jugadores (clientes inscriptos) de un torneo mensual, para elegirlos en el partido. */
export async function tournamentPlayersAction(tournamentName: string) {
  return run((actor) => listTournamentPlayers(actor, tournamentName));
}

/** Inscripciones de torneo cobrables desde un bloque de la planilla del día. */
export async function bookingEntriesAction(bookingId: string) {
  return run((actor) => listBookingEntries(actor, bookingId));
}

/** Hora en que se prendió la luz del día (null la borra); recalcula los precios de ese día. */
export async function setDayLightsAction(
  date: string,
  onMin: number | null,
): Promise<ActionResult<{ onMin: number | null; repriced: number }>> {
  const r = await run((actor) => setDayLights(actor, { date, onMin }));
  if (r.ok) {
    revalidatePath("/");
    revalidatePath("/semana");
  }
  return r;
}

/** Pasa un partido de torneo mensual a otro torneo mensual (ADMIN y la coordinadora). */
export async function changeMatchTournamentAction(
  bookingId: string,
  tournamentName: string,
): Promise<ActionResult<{ tournamentId: string; name: string }>> {
  const r = await run((actor) => changeMatchTournament(actor, { bookingId, tournamentName }));
  if (r.ok) {
    revalidatePath("/");
    revalidatePath("/torneos");
  }
  return r;
}

/** Jugadores inscriptos de un partido de torneo mensual (reemplaza los anteriores). */
export async function setMatchPlayersAction(
  bookingId: string,
  playerIds: string[],
): Promise<ActionResult> {
  const r = await run(async (actor) => {
    await setMatchPlayers(actor, { bookingId, playerIds });
    return undefined;
  });
  if (r.ok) revalidatePath("/");
  return r;
}
