import type { DbLike } from "./db";

/**
 * Localía de un torneo por equipos (en una liga: el partido, que pagan los dos equipos, local y
 * visitante): un equipo paga UNA sola localía por fecha. Antes del fix
 * «una sola vez por fecha» se creaba una localía por bloque, así que una misma fecha puede tener
 * varias inscripciones del equipo. Se tratan como una sola: se debe la tarifa una vez y cuentan
 * los pagos de todas (se cobre desde la planilla, la ficha del torneo o la deuda del capitán).
 */
export function localiaKey(teamId: string, date: string) {
  return `${teamId}|${date}`;
}

/**
 * Inscripciones de localía de un equipo en una fecha (la más antigua primero, que es la que
 * representa a la localía y recibe los cobros nuevos), con sus pagos.
 */
export async function localiaEntries(client: DbLike, teamId: string, date: string) {
  // El equipo juega de local (`teamId`) o, en una liga, de visitante (`awayTeamId`).
  const blocks = await client.booking.findMany({
    where: { date, OR: [{ teamId }, { awayTeamId: teamId }] },
    select: { id: true },
  });
  if (!blocks.length) return [];
  return client.tournamentEntry.findMany({
    where: { teamId, bookingId: { in: blocks.map((b) => b.id) } },
    include: { payments: { orderBy: { paidAt: "asc" } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

/**
 * Localías canceladas: las que ya no tienen ningún bloque CONFIRMADO del encuentro (mismo equipo y
 * fecha que el bloque al que apunta `bookingId`). Se deriva de los bookings: no se guarda ni se borra
 * nada, así que si el partido se vuelve a cargar ese día la localía vuelve a deberse. Las inscripciones
 * que no son localía (sin `teamId`/`bookingId`) nunca figuran. Devuelve los ids de inscripción cancelados;
 * es el único lugar donde vive esta condición (deuda, cobro, detalle del torneo y planilla).
 */
export async function cancelledLocalias(
  client: DbLike,
  entries: { id: string; teamId: string | null; bookingId: string | null }[],
): Promise<Set<string>> {
  const out = new Set<string>();
  const locals = entries.filter((e) => e.teamId && e.bookingId);
  if (!locals.length) return out;
  const anchors = await client.booking.findMany({
    where: { id: { in: [...new Set(locals.map((e) => e.bookingId!))] } },
    select: { id: true, date: true },
  });
  const dateOf = new Map(anchors.map((b) => [b.id, b.date]));
  const teamIds = [...new Set(locals.map((e) => e.teamId!))];
  const alive = new Set(
    (
      await client.booking.findMany({
        where: {
          OR: [{ teamId: { in: teamIds } }, { awayTeamId: { in: teamIds } }],
          date: { in: [...new Set(anchors.map((b) => b.date))] },
          status: "CONFIRMADO",
        },
        select: { teamId: true, awayTeamId: true, date: true },
      })
    ).flatMap((b) =>
      [b.teamId, b.awayTeamId].flatMap((id) => (id ? [localiaKey(id, b.date)] : [])),
    ),
  );
  for (const e of locals) {
    const date = dateOf.get(e.bookingId!);
    if (date && !alive.has(localiaKey(e.teamId!, date))) out.add(e.id);
  }
  return out;
}
