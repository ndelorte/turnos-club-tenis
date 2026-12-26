/**
 * Proceso hijo de los tests de concurrencia: simula una instancia independiente de la app (su propio
 * PrismaClient y su propio pool). Avisa "ready", espera "go" del padre —así todos arrancan juntos— y
 * responde con el resultado de un único trabajo.
 */
import { createBooking } from "@/server/bookings";
import { db, isOverlapViolation } from "@/server/db";
import { registerPayment } from "@/server/payments";
import { createTournamentMatch } from "@/server/tournaments";

type Job =
  | { kind: "booking"; actor: never; input: unknown; now: string }
  | { kind: "raw-booking"; data: Parameters<typeof db.booking.create>[0]["data"] }
  | { kind: "payment"; actor: never; input: unknown }
  | { kind: "match"; actor: never; input: unknown; now: string };

const job = JSON.parse(process.env.JOB!) as Job;

/**
 * Con INSERT simultáneos y sin candado, Postgres puede cortar alguno por deadlock (40P01) antes de
 * que la EXCLUDE constraint lo rechace. Es transitorio: se reintenta hasta tener la respuesta
 * definitiva. Postgres destraba un proceso por segundo (`deadlock_timeout`) y quien vuelve antes de
 * tiempo rearma el bloqueo, así que la espera cubre a los 8 procesos del test.
 */
const DEADLOCK_WAIT_MS = 10_000;
async function insertRaw(data: Parameters<typeof db.booking.create>[0]["data"]) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.booking.create({ data });
    } catch (e) {
      if (attempt >= 3 || !/40P01|deadlock detected/i.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, DEADLOCK_WAIT_MS));
    }
  }
}

async function run(): Promise<string> {
  try {
    if (job.kind === "booking")
      await createBooking(job.actor, job.input, { now: new Date(job.now) });
    else if (job.kind === "raw-booking")
      await insertRaw(job.data); // sin writeTx ni candado
    else if (job.kind === "match")
      await createTournamentMatch(job.actor, job.input, { now: new Date(job.now) });
    else await registerPayment(job.actor, job.input);
    return "ok";
  } catch (e) {
    if (isOverlapViolation(e)) return "EXCLUSION";
    return (e as { code?: string }).code ?? `ERROR: ${(e as Error).message.slice(0, 200)}`;
  }
}

process.on("message", async (m) => {
  if (m !== "go") return;
  const result = await run();
  await db.$disconnect();
  process.send!({ result }, () => process.exit(0));
});
process.send!("ready");
