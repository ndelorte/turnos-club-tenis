/**
 * Vincula los jugadores de partidos de torneos Master cargados como texto libre (`Booking.players`)
 * con los clientes inscriptos, creando los BookingParticipant que alimentan «Debe inscripción».
 * Por defecto es DRY-RUN: sólo con --apply escribe.
 *
 *   npm run link:match-players -- [--tournament "<nombre>"] [--actor <usuario>] [--apply]
 */
import { PrismaClient } from "@prisma/client";
import {
  linkMatchPlayers,
  parseMatchPlayers,
  resolvePlayerName,
  type LinkCandidate,
} from "../src/domain/match-players-link";
import { normalizeName } from "../src/domain/names";
import { minToHHmm } from "../src/domain/time";

function idsOf(raw: string | null): string[] {
  try {
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};

async function main() {
  const apply = process.argv.includes("--apply");
  const tName = arg("--tournament");
  const actorName = arg("--actor");
  const prisma = new PrismaClient({
    datasourceUrl: process.env.DIRECT_URL ?? process.env.DATABASE_URL,
  });
  try {
    const actor = actorName
      ? await prisma.user.findUnique({ where: { username: actorName } })
      : await prisma.user.findFirst({
          where: { role: "ADMIN", active: true },
          orderBy: { createdAt: "asc" },
        });
    if (!actor)
      throw new Error(
        `No se encontró el usuario actor${actorName ? ` «${actorName}»` : " ADMIN"}.`,
      );
    const all = await prisma.tournament.findMany({
      where: { master: true, status: { not: "CANCELADO" } },
      include: { entries: true },
      orderBy: { startDate: "asc" },
    });
    const tournaments = tName
      ? all.filter((t) => normalizeName(t.name) === normalizeName(tName))
      : all;
    if (!tournaments.length) throw new Error("No hay torneos Master que coincidan.");

    console.log(`Modo: ${apply ? "APLICAR" : "DRY-RUN (no escribe)"} · actor: ${actor.username}`);
    const everyone: LinkCandidate[] = (
      await prisma.client.findMany({ select: { id: true, name: true } })
    ).map((c) => ({ clientId: c.id, name: c.name, categories: [] }));
    const total = { linked: 0, unresolved: 0, skipped: 0, warnings: 0 };

    for (const t of tournaments) {
      console.log(`\n=== ${t.name} (${t.startDate} a ${t.endDate}) ===`);
      const clientIds = [...new Set(t.entries.flatMap((e) => idsOf(e.clientIds)))];
      const clients = await prisma.client.findMany({
        where: { id: { in: clientIds } },
        select: { id: true, name: true },
      });
      const nameById = new Map(clients.map((c) => [c.id, c.name]));
      const cands = new Map<string, LinkCandidate>();
      for (const e of t.entries) {
        for (const id of idsOf(e.clientIds)) {
          const name = nameById.get(id);
          if (!name) continue;
          const cur = cands.get(id) ?? { clientId: id, name, categories: [] };
          cur.categories.push({ category: e.category, modality: e.modality, level: e.level });
          cands.set(id, cur);
        }
      }
      const pool = [...cands.values()];
      console.log(
        `Inscripciones (TournamentEntry): ${t.entries.length}${t.entries.length ? "" : "  <-- SIN INSCRIPTOS"}; clientes inscriptos: ${pool.length}`,
      );

      const bookings = await prisma.booking.findMany({
        where: { tournamentId: t.id, status: "CONFIRMADO", players: { not: null } },
        include: { court: true, participants: true, payments: true },
        orderBy: [{ date: "asc" }, { startMin: "asc" }, { courtId: "asc" }],
      });
      for (const b of bookings) {
        const text = (b.players ?? "").trim();
        if (!text) continue;
        const head = `${b.date} ${minToHHmm(b.startMin)} C${b.court.number} [label: ${b.label ?? "-"}] «${text}»`;
        if (b.participants.length || b.payments.length) {
          total.skipped++;
          console.log(
            `SALTEADO  ${head} -> ya tiene ${b.participants.length} participantes y ${b.payments.length} pagos`,
          );
          continue;
        }
        if (!pool.length) {
          // Sin inscriptos todavía: sólo se muestra el parseo y qué clientes existentes matchean.
          total.unresolved++;
          const { names, warnings } = parseMatchPlayers(text);
          console.log(`SIN INSCRIPTOS TODAVÍA ${head}`);
          if (warnings.length) console.log(`          aviso: ${warnings.join("; ")}`);
          for (const n of names) {
            const g = resolvePlayerName(n, everyone, b.label);
            const txt =
              g.status === "none"
                ? "ningún cliente existente matchea"
                : g.status === "ok"
                  ? `cliente «${g.name}»`
                  : `varios clientes: ${g.candidates.map((c) => c.name).join(" | ")}`;
            console.log(`          «${n}» -> ${txt}`);
          }
          continue;
        }
        const r = linkMatchPlayers(text, pool, b.label);
        if (r.warnings.length) {
          total.warnings++;
          console.log(`AVISO     ${head} -> ${r.warnings.join("; ")}`);
        }
        if (!r.ok) {
          total.unresolved++;
          console.log(`NO RESUELTO ${head}\n          ${r.reason}`);
          for (const n of r.unresolved) {
            const g = resolvePlayerName(n, everyone);
            const txt =
              g.status === "none"
                ? "no existe ningún cliente con ese nombre"
                : g.status === "ok"
                  ? `existe el cliente «${g.name}» pero NO está inscripto en el torneo`
                  : `existen varios clientes: ${g.candidates.map((c) => c.name).join(" | ")} (¿inscriptos? no)`;
            console.log(`          «${n}»: ${txt}`);
          }
          continue;
        }
        if (apply) {
          await prisma.$transaction(async (tx) => {
            const fresh = await tx.booking.findUnique({
              where: { id: b.id },
              include: { participants: true, payments: true },
            });
            if (!fresh || fresh.participants.length || fresh.payments.length)
              throw new Error("el partido cambió mientras se procesaba");
            await tx.bookingParticipant.createMany({
              data: r.clientIds.map((clientId) => ({ bookingId: b.id, clientId })),
            });
            await tx.auditLog.create({
              data: {
                userId: actor.id,
                action: "MATCH_PLAYERS_SET",
                entity: "Booking",
                entityId: b.id,
                data: JSON.stringify({
                  from: [],
                  to: r.clientIds,
                  source: "script-link-from-text",
                }),
              },
            });
          });
        }
        total.linked++;
        console.log(
          `OK${apply ? " (aplicado)" : ""}  ${head} -> ${r.names.join(" / ")}${r.approx.length ? `  ~ (aprox: ${r.approx.join("; ")})` : ""}`,
        );
      }
    }
    console.log(
      `\nResumen: ${total.linked} ${apply ? "vinculados" : "vinculables"}, ${total.unresolved} no resueltos, ${total.skipped} salteados, ${total.warnings} con aviso.${apply ? "" : " (dry-run: no se escribió nada)"}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
