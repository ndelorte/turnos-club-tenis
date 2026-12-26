import { z } from "zod";
import { suggestLigaTeams } from "@/domain/liga-convert";
import { todayInClub } from "@/domain/time";
import { db, writeTx, type DbLike } from "./db";
import { audit } from "./audit";
import { type SessionUser, assertTournamentManager } from "./auth";
import type { ServiceOpts } from "./bookings";
import { notFound, validation } from "./errors";
import { getTariffs } from "./settings";
import { parseInput } from "./validate";

/**
 * Pasa a una liga los partidos de hoy en adelante que ya estaban cargados en otros torneos por
 * equipos (los de antes de que existiera la liga), con el cobro de la liga: el partido lo pagan los
 * dos equipos. La localía vieja del partido pasa a ser el partido del equipo local (conserva sus
 * pagos) y se carga el del visitante. Los partidos pasados no se tocan.
 */

async function ligaOf(tx: DbLike, tournamentId: string) {
  const t = await tx.tournament.findUnique({
    where: { id: tournamentId },
    include: { teams: { include: { captain: true }, orderBy: { name: "asc" } } },
  });
  if (!t) throw notFound("El torneo");
  if (!t.liga) throw validation("Sólo se pasan partidos a una liga.");
  if (t.status === "CANCELADO") throw validation("El torneo está cancelado.");
  return t;
}

/** Bloques confirmados, de hoy en adelante, de torneos por equipos que no son liga. */
function candidateBlocks(tx: DbLike, today: string, ids?: string[]) {
  return tx.booking.findMany({
    where: {
      status: "CONFIRMADO",
      date: { gte: today },
      tournament: { format: "EQUIPOS", liga: false },
      ...(ids ? { id: { in: ids } } : {}),
    },
    include: { tournament: true, team: true, court: true },
    orderBy: [{ date: "asc" }, { startMin: "asc" }, { court: { number: "asc" } }],
  });
}

/** Un encuentro = los bloques (canchas) del mismo torneo, fecha, hora y equipo local. */
const encounterKey = (b: {
  tournamentId: string | null;
  date: string;
  startMin: number;
  teamId: string | null;
}) => `${b.tournamentId}|${b.date}|${b.startMin}|${b.teamId ?? ""}`;

/** Vista previa: los partidos que se pueden pasar y los equipos de la liga sugeridos para cada uno. */
export async function previewLigaConversion(
  actor: SessionUser,
  tournamentId: string,
  opts: ServiceOpts = {},
) {
  assertTournamentManager(actor);
  const liga = await ligaOf(db, tournamentId);
  const blocks = await candidateBlocks(db, todayInClub(opts.now));
  const teams = liga.teams.map((t) => ({ id: t.id, name: t.name, category: t.category }));
  const groups = new Map<string, typeof blocks>();
  for (const b of blocks) groups.set(encounterKey(b), [...(groups.get(encounterKey(b)) ?? []), b]);
  return {
    teams,
    fee: (await getTariffs(db)).ligaPartido,
    matches: [...groups.values()].map((g) => ({
      /** Identifica al encuentro: su primer bloque. */
      bookingId: g[0].id,
      date: g[0].date,
      startMin: g[0].startMin,
      endMin: g[0].endMin,
      courts: g.map((b) => b.court.name),
      tournamentName: g[0].tournament!.name,
      teamName: g[0].team?.name ?? null,
      category: g[0].label,
      rival: g[0].players,
      ...suggestLigaTeams(teams, { teamName: g[0].team?.name ?? null, rival: g[0].players }),
    })),
  };
}

const convertSchema = z.object({
  tournamentId: z.string().min(1),
  matches: z
    .array(
      z.object({
        bookingId: z.string().min(1),
        homeTeamId: z.string().min(1, "Elegí los dos equipos."),
        awayTeamId: z.string().min(1, "Elegí los dos equipos."),
      }),
    )
    .min(1, "Elegí al menos un partido.")
    .max(500),
});

/** Pasa los partidos elegidos a la liga. Todo o nada, con auditoría. */
export async function convertMatchesToLiga(
  actor: SessionUser,
  input: unknown,
  opts: ServiceOpts = {},
) {
  assertTournamentManager(actor);
  const d = parseInput(convertSchema, input);
  const today = todayInClub(opts.now);
  return writeTx(async (tx) => {
    const liga = await ligaOf(tx, d.tournamentId);
    const teamById = new Map(liga.teams.map((t) => [t.id, t]));
    const fee = (await getTariffs(tx)).ligaPartido;
    let converted = 0;
    let from = liga.startDate;
    let to = liga.endDate;
    const done = new Set<string>();
    for (const m of d.matches) {
      if (done.has(m.bookingId)) continue; // otro bloque de un encuentro ya pasado
      const home = teamById.get(m.homeTeamId);
      const away = teamById.get(m.awayTeamId);
      if (!home || !away) throw validation("Los equipos tienen que ser de esta liga.");
      if (home.id === away.id)
        throw validation("Los dos equipos del partido tienen que ser distintos.");
      const [first] = await candidateBlocks(tx, today, [m.bookingId]);
      if (!first)
        throw validation("Alguno de los partidos ya no se puede pasar (cambió o se canceló).");
      const group = (await candidateBlocks(tx, today)).filter(
        (b) => encounterKey(b) === encounterKey(first),
      );
      const ids = group.map((b) => b.id);
      for (const id of ids) done.add(id);
      await tx.booking.updateMany({
        where: { id: { in: ids } },
        data: {
          tournamentId: liga.id,
          teamId: home.id,
          awayTeamId: away.id,
          clientId: home.captainId,
          label: home.category ?? first.label,
          players: null, // liga: sin club rival, los equipos van en `teamId` / `awayTeamId`
        },
      });
      // La localía vieja pasa a ser el partido del local: conserva sus pagos, con el precio de la liga.
      const nameOf = (side: typeof home) =>
        `Partido ${side.name} (${side.captain.name}) · ${first.date}`.slice(0, 120);
      const entryData = (side: typeof home) => ({
        tournamentId: liga.id,
        name: nameOf(side),
        contactPhone: side.captain.phone,
        clientIds: JSON.stringify([side.captainId]),
        category: side.name,
        teamId: side.id,
        fee,
      });
      await tx.tournamentEntry.updateMany({
        where: { bookingId: { in: ids } },
        data: entryData(home),
      });
      // Un equipo paga una sola vez por fecha: si ya tiene el partido de ese día, no se repite.
      const sameDay = await tx.booking.findMany({
        where: { tournamentId: liga.id, date: first.date, status: "CONFIRMADO" },
        select: { id: true },
      });
      for (const side of [home, away]) {
        const charged = await tx.tournamentEntry.count({
          where: { teamId: side.id, bookingId: { in: sameDay.map((b) => b.id) } },
        });
        if (charged) continue;
        const e = await tx.tournamentEntry.create({
          data: { ...entryData(side), bookingId: ids[0] },
        });
        await audit(tx, actor.id, "ENTRY_ADD", "TournamentEntry", e.id, {
          name: e.name,
          clientIds: [side.captainId],
          teamId: side.id,
          fee,
          fromConversion: true,
        });
      }
      await audit(tx, actor.id, "MATCH_TOURNAMENT_CHANGE", "Booking", ids[0], {
        from: first.tournamentId,
        to: liga.id,
        bookingIds: ids,
        homeTeamId: home.id,
        awayTeamId: away.id,
        fee,
      });
      if (first.date < from) from = first.date;
      if (first.date > to) to = first.date;
      converted++;
    }
    if (from !== liga.startDate || to !== liga.endDate)
      await tx.tournament.update({
        where: { id: liga.id },
        data: { startDate: from, endDate: to },
      });
    return { converted };
  });
}
