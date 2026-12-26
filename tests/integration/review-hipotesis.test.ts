/**
 * Revisión 2026-11: confirma tres hipótesis de deuda que «no cierra».
 * Cada test afirma el comportamiento CORRECTO. H1 está confirmada como bug (12/11/2026) y va con `it.fails`
 * para no romper la suite: al corregirla, el test avisa y hay que pasarlo a `it`. H2 no se reprodujo. H3 se
 * corrigió: la localía se deriva de los bloques confirmados del encuentro (`cancelledLocalias`).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { cancelBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { createCoach } from "@/server/coaches";
import { addGroupStudent, createGroup, updateGroup } from "@/server/groups";
import { clientBalance, registerPayment } from "@/server/payments";
import { createTournamentMatch } from "@/server/tournaments";
import { seedTestDb } from "../helpers/fixtures";

const OCT = { now: new Date("2026-10-15T15:00:00Z") }; // jueves 15/10, 12:00 BA
const NOV = { now: new Date("2026-11-16T15:00:00Z") }; // lunes 16/11
const AFTER = { now: new Date("2027-04-01T15:00:00Z") };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let coachId: string;

beforeAll(async () => {
  ctx = await seedTestDb();
  coachId = (await createCoach(ctx.recep, { name: "Profe Review" })).id;
});

describe("review 2026-11: hipótesis de deuda", () => {
  it.fails(
    "H1: grupo sin cancha — la cuota impaga de octubre sigue siendo deuda en noviembre",
    async () => {
      const { groupId } = await createGroup(
        ctx.admin,
        {
          name: "Sin cancha H1",
          coachId,
          capacity: 5,
          monthlyPrice: 25000,
          schedule: "Sáb 11 a 12",
        },
        OCT,
      );
      const a = (await createClient(ctx.recep, { name: "Alumna H1" })).id;
      await addGroupStudent(ctx.admin, { groupId, clientId: a }, OCT);
      expect((await clientBalance(ctx.recep, a, OCT)).debt).toBe(25000);
      // un mes después, sin haber pagado nada: debe octubre + noviembre
      expect((await clientBalance(ctx.recep, a, NOV)).debt).toBe(50000);
    },
  );

  it("H2: grupo con cancha — cambiar los horarios no borra la cuota impaga de octubre", async () => {
    const [c1] = ctx.courts;
    const { groupId } = await createGroup(
      ctx.admin,
      {
        name: "Con cancha H2",
        coachId,
        capacity: 5,
        monthlyPrice: 30000,
        validFrom: "2026-10-16",
        slots: [{ weekday: 5, startMin: 18 * 60, endMin: 19 * 60, courtIds: [c1.id] }],
      },
      OCT,
    );
    const a = (await createClient(ctx.recep, { name: "Alumna H2" })).id;
    await addGroupStudent(ctx.admin, { groupId, clientId: a }, OCT);
    const before = (await clientBalance(ctx.recep, a, NOV)).debt;
    expect(before).toBe(60000); // octubre + noviembre
    await updateGroup(
      ctx.admin,
      {
        groupId,
        slots: [{ weekday: 2, startMin: 10 * 60, endMin: 11 * 60, courtIds: [c1.id] }],
      },
      NOV,
    );
    expect((await clientBalance(ctx.recep, a, NOV)).debt).toBe(before);
  });

  it("H3: equipos — cancelar el partido cancela la localía del capitán", async () => {
    await db.setting.upsert({
      where: { key: "precio_equipos_4" },
      update: { value: "40000" },
      create: { key: "precio_equipos_4", value: "40000" },
    });
    const cap = (await createClient(ctx.recep, { name: "Capitana H3" })).id;
    await createTournamentMatch(
      ctx.recep,
      {
        format: "EQUIPOS",
        tournamentName: "Copa H3",
        teamName: "Las H3",
        captainId: cap,
        teamSize: 4,
        category: "Libre",
        courtId: ctx.courts[0].id,
        date: "2026-11-28",
        startMin: 600,
        endMin: 690,
      },
      OCT,
    );
    const before = (await clientBalance(ctx.recep, cap, AFTER)).debt;
    expect(before).toBeGreaterThan(0);
    const blocks = await db.booking.findMany({
      where: { date: "2026-11-28", type: "TORNEO_EQUIPOS", status: "CONFIRMADO" },
    });
    for (const b of blocks) await cancelBooking(ctx.recep, { id: b.id, reason: "lluvia" });
    expect((await clientBalance(ctx.recep, cap, AFTER)).debt).toBe(0);
  });

  async function localiaMatch(name: string, date: string, courtCount: number, price = 40000) {
    await db.setting.upsert({
      where: { key: "precio_equipos_4" },
      update: { value: String(price) },
      create: { key: "precio_equipos_4", value: String(price) },
    });
    const cap = (await createClient(ctx.recep, { name: `Capitana ${name}` })).id;
    await createTournamentMatch(
      ctx.recep,
      {
        format: "EQUIPOS",
        tournamentName: `Copa ${name}`,
        teamName: `Las ${name}`,
        captainId: cap,
        teamSize: 4,
        category: "Libre",
        courtId: ctx.courts[0].id,
        courtCount,
        date,
        startMin: 600,
        endMin: 690,
      },
      OCT,
    );
    const blocks = await db.booking.findMany({
      where: { date, type: "TORNEO_EQUIPOS", clientId: cap },
      orderBy: { courtId: "asc" },
    });
    return { cap, blocks };
  }

  it("localía: cancelar sólo una cancha del encuentro mantiene la deuda", async () => {
    const { cap, blocks } = await localiaMatch("Parcial", "2026-12-05", 2);
    expect(blocks.length).toBeGreaterThan(1);
    expect((await clientBalance(ctx.recep, cap, AFTER)).debt).toBe(40000);
    await cancelBooking(ctx.recep, { id: blocks[0].id, reason: "lluvia" });
    expect((await clientBalance(ctx.recep, cap, AFTER)).debt).toBe(40000);
    // al cancelar también el resto ya no se debe
    for (const b of blocks.slice(1)) await cancelBooking(ctx.recep, { id: b.id, reason: "lluvia" });
    expect((await clientBalance(ctx.recep, cap, AFTER)).debt).toBe(0);
  });

  it("localía: pago parcial + cancelación total deja deuda 0 y el pago como saldo a favor", async () => {
    const { cap, blocks } = await localiaMatch("Saldo", "2026-12-12", 2);
    const entry = await db.tournamentEntry.findFirstOrThrow({
      where: { bookingId: { in: blocks.map((b) => b.id) } },
    });
    await registerPayment(
      ctx.recep,
      { tournamentEntryId: entry.id, amount: 15000, method: "EFECTIVO" },
      AFTER,
    );
    expect((await clientBalance(ctx.recep, cap, AFTER)).debt).toBe(25000);
    for (const b of blocks) await cancelBooking(ctx.recep, { id: b.id, reason: "lluvia" });
    const bal = await clientBalance(ctx.recep, cap, AFTER);
    expect(bal.debt).toBe(0);
    expect(bal.credit).toBe(15000);
    // nada se borra: la inscripción y el pago siguen ahí
    const after = await db.tournamentEntry.findUnique({
      where: { id: entry.id },
      include: { payments: true },
    });
    expect(after?.payments.filter((p) => !p.voided)).toHaveLength(1);
    // y ya no se puede cobrar
    await expect(
      registerPayment(
        ctx.recep,
        { tournamentEntryId: entry.id, amount: 1000, method: "EFECTIVO" },
        AFTER,
      ),
    ).rejects.toThrow(/cancelado/);
  });
});
