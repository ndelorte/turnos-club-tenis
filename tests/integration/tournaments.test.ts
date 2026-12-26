import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { cancelBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { clientBalance } from "@/server/payments";
import {
  addEntry,
  createTournament,
  getTournament,
  listTournaments,
  removeEntry,
  setTournamentStatus,
  updateEntry,
  updateTournament,
} from "@/server/tournaments";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-01T15:00:00Z"); // jueves
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let clientId: string;

beforeAll(async () => {
  ctx = await seedTestDb();
  clientId = (await createClient(ctx.recep, { name: "Cliente T" })).id;
});

async function err(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("se esperaba un error");
}

const mk = (over: Record<string, unknown> = {}) =>
  createTournament(ctx.coord, {
    name: "Copa Primavera",
    kind: "EQUIPOS",
    startDate: "2026-11-06", // viernes
    endDate: "2026-11-08", // domingo
    entryFee: 20000,
    ...over,
  });

describe("torneos e inscriptos", () => {
  it("alta, validaciones y edición", async () => {
    const t = await mk();
    expect(t.status).toBe("ACTIVO");
    expect((await err(mk({ name: " " }))).code).toBe("VALIDATION");
    expect((await err(mk({ endDate: "2026-11-01" }))).message).toMatch(/fin/);
    expect((await err(mk({ kind: "LIGA" }))).code).toBe("VALIDATION");
    await updateTournament(ctx.coord, t.id, {
      name: "Copa 2",
      kind: "DOBLE",
      startDate: "2026-11-06",
      endDate: "2026-11-09",
      entryFee: 1000,
    });
    expect((await getTournament(ctx.recep, t.id)).kind).toBe("DOBLE");
    expect(
      (
        await err(
          updateTournament(ctx.coord, "nope", {
            name: "x",
            kind: "SINGLE",
            startDate: "2026-11-06",
            endDate: "2026-11-07",
          }),
        )
      ).code,
    ).toBe("NOT_FOUND");
    expect((await listTournaments(ctx.recep)).length).toBeGreaterThan(0);
    expect((await err(getTournament(ctx.recep, "nope"))).code).toBe("NOT_FOUND");
  });
  it("inscriptos: alta, edición, estado de pago de la inscripción y baja protegida", async () => {
    const t = await mk();
    const e = await addEntry(ctx.coord, {
      tournamentId: t.id,
      name: "Los Halcones",
      contactPhone: "11 1111-2222",
      clientIds: [clientId],
    });
    await updateEntry(ctx.coord, e.id, { name: "Halcones FC" });
    let det = await getTournament(ctx.recep, t.id);
    expect(det.entries[0]).toMatchObject({ name: "Halcones FC", paid: 0, status: "PENDIENTE" });
    await db.payment.create({
      data: {
        amount: 5000,
        method: "EFECTIVO",
        tournamentEntryId: e.id,
        createdById: ctx.admin.id,
      },
    });
    det = await getTournament(ctx.recep, t.id);
    expect(det.entries[0]).toMatchObject({ paid: 5000, status: "SENA" });
    await db.payment.create({
      data: {
        amount: 15000,
        method: "TRANSFERENCIA",
        tournamentEntryId: e.id,
        createdById: ctx.admin.id,
      },
    });
    expect((await getTournament(ctx.recep, t.id)).entries[0].status).toBe("PAGADO");
    expect((await err(removeEntry(ctx.coord, e.id))).message).toMatch(/pagos/);
    const e2 = await addEntry(ctx.coord, { tournamentId: t.id, name: "Sin pagos" });
    await removeEntry(ctx.coord, e2.id);
    expect(await db.tournamentEntry.count({ where: { id: e2.id } })).toBe(0);
    expect((await err(addEntry(ctx.coord, { tournamentId: "nope", name: "x" }))).code).toBe(
      "NOT_FOUND",
    );
    expect((await err(addEntry(ctx.coord, { tournamentId: t.id, name: "" }))).code).toBe(
      "VALIDATION",
    );
    expect((await err(removeEntry(ctx.coord, "nope"))).code).toBe("NOT_FOUND");
    expect((await err(updateEntry(ctx.coord, "nope", { name: "x" }))).code).toBe("NOT_FOUND");
  });
});

/** Turno de torneo ya cargado (lo que deja createTournamentMatch): base para probar cancelaciones. */
const seedMatch = (tournamentId: string, courtId: string, date: string, startMin = 540) =>
  db.booking.create({
    data: {
      courtId,
      date,
      startMin,
      endMin: startMin + 60,
      type: "TORNEO_EQUIPOS",
      tournamentId,
      price: 0,
      createdById: ctx.admin.id,
    },
  });

describe("torneo cancelado y sus turnos", () => {
  it("cancelar el torneo libera sus turnos futuros; el estado se puede cambiar después", async () => {
    const t = await mk({ name: "Cancelado", startDate: "2027-04-02", endDate: "2027-04-03" });
    for (const date of ["2027-04-02", "2027-04-03"])
      for (const c of [0, 1]) await seedMatch(t.id, ctx.courts[c].id, date);
    const r = await setTournamentStatus(ctx.coord, t.id, "CANCELADO", opts);
    expect(r.released).toBe(4);
    expect(await db.booking.count({ where: { tournamentId: t.id, status: "CONFIRMADO" } })).toBe(0);
    await setTournamentStatus(ctx.coord, t.id, "FINALIZADO", opts);
    expect((await err(setTournamentStatus(ctx.coord, "nope", "ACTIVO"))).code).toBe("NOT_FOUND");
  });
  it("cancelar el torneo no toca los turnos pasados", async () => {
    const t = await mk({ name: "Pasado", startDate: "2026-09-28", endDate: "2026-10-05" });
    const court = ctx.courts[3].id;
    for (const date of ["2026-09-29", "2026-09-30"]) await seedMatch(t.id, court, date);
    for (const date of ["2026-10-02", "2026-10-05"]) await seedMatch(t.id, court, date, 840);
    const r = await setTournamentStatus(ctx.coord, t.id, "CANCELADO", opts);
    expect(r.released).toBe(2);
    expect(await db.booking.count({ where: { tournamentId: t.id, status: "CONFIRMADO" } })).toBe(2); // los pasados siguen
  });
  it("un turno de torneo se puede cancelar como cualquier turno", async () => {
    const t = await mk({
      name: "Cancel individual",
      startDate: "2027-05-07",
      endDate: "2027-05-07",
    });
    const b = await seedMatch(t.id, ctx.courts[0].id, "2027-05-07");
    await cancelBooking(ctx.recep, { id: b.id });
    expect(await db.booking.count({ where: { tournamentId: t.id, status: "CONFIRMADO" } })).toBe(0);
  });
});

describe("inscriptos vinculados a clientes", () => {
  it("inscripto vinculado a 2 clientes: la cuota es deuda de cada uno; el nombre sale de los clientes", async () => {
    const a = (await createClient(ctx.recep, { name: "Ana Dobles", phone: "11 5555-1111" })).id;
    const b = (await createClient(ctx.recep, { name: "Beto Dobles" })).id;
    const t = await mk({ kind: "DOBLE", entryFee: 12000 });
    const e = await addEntry(ctx.coord, { tournamentId: t.id, clientIds: [a, b, a] });
    expect(e.name).toBe("Ana Dobles / Beto Dobles");
    expect(e.contactPhone).toBe("11 5555-1111");
    expect(JSON.parse(e.clientIds!)).toEqual([a, b]);
    for (const c of [a, b]) {
      const bal = await clientBalance(ctx.recep, c, opts);
      expect(bal.debt).toBe(12000);
      expect(bal.items.some((i) => i.type === "INSCRIPCION:Copa Primavera")).toBe(true);
    }
    const det = await getTournament(ctx.recep, t.id);
    expect(det.entries[0].clients.map((c) => c.name)).toEqual(["Ana Dobles", "Beto Dobles"]);
    // editar los vínculos: quitar a Beto -> ya no le debe
    await updateEntry(ctx.coord, e.id, { clientIds: [a] });
    expect((await clientBalance(ctx.recep, b, opts)).debt).toBe(0);
    expect((await clientBalance(ctx.recep, a, opts)).debt).toBe(12000);
    await updateEntry(ctx.coord, e.id, { clientIds: [] });
    expect((await clientBalance(ctx.recep, a, opts)).debt).toBe(0);
    expect(await db.auditLog.count({ where: { action: "ENTRY_UPDATE", entityId: e.id } })).toBe(2);
  });
  it("valida que los clientes existan y que haya nombre o clientes", async () => {
    const t = await mk();
    expect(
      (await err(addEntry(ctx.coord, { tournamentId: t.id, name: "X", clientIds: ["nope"] }))).code,
    ).toBe("VALIDATION");
    const e = await addEntry(ctx.coord, { tournamentId: t.id, name: "Ok" });
    expect((await err(updateEntry(ctx.coord, e.id, { clientIds: ["nope"] }))).code).toBe(
      "VALIDATION",
    );
    expect((await err(addEntry(ctx.coord, { tournamentId: t.id }))).code).toBe("VALIDATION");
  });
});
