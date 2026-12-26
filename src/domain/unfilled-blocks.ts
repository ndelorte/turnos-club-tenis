/**
 * Bloque de torneo mensual reservado sin jugadores (se baja para guardar la cancha mientras se
 * confirman los rivales): si a las 6:00 del día del partido sigue sin jugadores, el sistema lo
 * cancela y avisa a la coordinadora de torneos.
 */
export const UNFILLED_CANCEL_MIN = 6 * 60;

export const UNFILLED_CANCEL_REASON = "sin rivales (cancelado automáticamente a las 6:00)";

/** Sin rivales = ni jugadores elegidos de la lista ni nombres escritos a mano. */
export function hasPlayers(players: string | null | undefined, participantCount: number): boolean {
  return participantCount > 0 || !!players?.trim();
}

/** El bloque ya se puede cancelar: es el día del partido (o pasó) y son las 6:00 o más. */
export function unfilledCancelDue(
  blockDate: string,
  club: { date: string; minutes: number },
): boolean {
  return blockDate < club.date || (blockDate === club.date && club.minutes >= UNFILLED_CANCEL_MIN);
}
