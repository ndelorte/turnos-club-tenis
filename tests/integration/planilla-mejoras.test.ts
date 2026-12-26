import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createBooking, getBooking, listDay, updateBooking } from "@/server/bookings";
import { createClient } from "@/server/clients";
import { registerPayment, registerPayments } from "@/server/payments";
import {
  createTournament,
  createTournamentMatch,
  enrollSingles,
  listBookingEntries,
  listTournamentPlayers,
  setMatchPlayers,
} from "@/server/tournaments";
import { clientBalance } from "@/server/payments";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-15T15:00:00Z");
const opts = { now: NOW };
let ctx: Awaited<ReturnType<typeof seedTestDb>>;
let seq = 0;

beforeAll(async () => {
  ctx = await seedTestDb();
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

const jugador = async (name: string) => (await createClient(ctx.recep, { name })).id;

describe("Interparque con los dos jugadores cargados al reservar", () => {
  const base = (over: Record<string, unknown> = {}) => ({
    courtId: ctx.courts[1].id,
    date: "2026-11-20",
    startMin: 600,
    endMin: 720,
    type: "INTERPARQUE",
    ...over,
  });

  it("queda cada jugador con su parte; no se aceptan más de 2 ni jugadores en otro tipo", async () => {
    const [a, b, c] = [await jugador("Ip Ana"), await jugador("Ip Beto"), await jugador("Ip Cris")];
    const bk = await createBooking(ctx.recep, base({ playerIds: [a, b] }), opts);
    const view = await getBooking(ctx.recep, bk.id);
    expect(view.participants.map((p) => [p.clientId, p.due]).sort()).toEqual(
      [
        [a, 12000],
        [b, 12000],
      ].sort(),
    );
    expect(
      (
        await err(
          createBooking(
            ctx.recep,
            base({ startMin: 780, endMin: 840, playerIds: [a, b, c] }),
            opts,
          ),
        )
      ).code,
    ).toBe("VALIDATION");
    expect(
      (
        await err(
          createBooking(
            ctx.recep,
            { ...base({ startMin: 900, endMin: 960, type: "DIA" }), playerIds: [a] },
            opts,
          ),
        )
      ).code,
    ).toBe("VALIDATION");
  });
});

describe("torneo mensual: jugadores del partido y su inscripción", () => {
  it("sólo se eligen inscriptos del torneo; la planilla muestra lo que deben y se cobra la inscripción", async () => {
    const name = `Mensual Planilla ${++seq}`;
    const t = (
      await createTournament(ctx.coord, {
        name,
        kind: "SINGLE",
        format: "MENSUAL",
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      })
    ).id;
    const [ana, beto, afuera] = [
      await jugador("Mp Ana"),
      await jugador("Mp Beto"),
      await jugador("Mp Afuera"),
    ];
    const [entAna] = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: ana,
      levels: ["PRIMERA"],
    });
    await enrollSingles(ctx.coord, { tournamentId: t, clientId: beto, levels: ["SEGUNDA"] });

    // opciones: sólo los inscriptos de ese torneo
    expect(
      (await listTournamentPlayers(ctx.recep, name.toUpperCase())).map((p) => p.id).sort(),
    ).toEqual([ana, beto].sort());
    expect(await listTournamentPlayers(ctx.recep, "No existe")).toEqual([]);

    const mk = (playerIds: string[], startMin: number) =>
      createTournamentMatch(
        ctx.recep,
        {
          format: "MENSUAL",
          tournamentName: name,
          courtId: ctx.courts[2].id,
          date: "2026-11-12",
          startMin,
          endMin: startMin + 90,
          playerIds,
        },
        opts,
      );
    expect((await err(mk([ana, afuera], 600))).code).toBe("VALIDATION");

    const m = await mk([ana, beto], 600);
    const day = (await listDay(ctx.recep, "2026-11-12")).find((b) => b.id === m.id)!;
    expect(day.players).toBe("Mp Ana / Mp Beto"); // sin texto manual, usa los nombres
    expect(day.playersOwed).toBe(80000); // Ana $40.000 + Beto $40.000 (su primera single)
    expect(day.playersOwing).toEqual([
      { name: "Mp Ana", count: 1 },
      { name: "Mp Beto", count: 1 },
    ]);
    // Beto: single segunda cargada sola = lista $40.000 (el descuento es de la segunda en adelante)
    const entries = await listBookingEntries(ctx.recep, m.id);
    expect(entries.map((e) => e.name).sort()).toEqual(["Mp Ana", "Mp Beto"]);

    // el turno en sí no suma deuda a los jugadores: sólo su inscripción
    const bal = await clientBalance(ctx.recep, ana, opts);
    expect(bal.items.some((i) => i.bookingId === m.id)).toBe(false);

    // cobro de la inscripción desde la planilla: Ana queda al día
    await registerPayment(
      ctx.recep,
      { tournamentEntryId: entAna.id, amount: entAna.fee!, method: "EFECTIVO" },
      opts,
    );
    const after = (await listDay(ctx.recep, "2026-11-12")).find((b) => b.id === m.id)!;
    expect(after.playersOwed).toBe(80000 - entAna.fee!);
    expect(after.playersOwing).toEqual([{ name: "Mp Beto", count: 1 }]); // Ana ya pagó
    // Beto se anota en otra categoría: debe 2 inscripciones (se ve «Mp Beto (2)»)
    await enrollSingles(ctx.coord, { tournamentId: t, clientId: beto, levels: ["TERCERA"] });
    const two = (await listDay(ctx.recep, "2026-11-12")).find((b) => b.id === m.id)!;
    expect(two.playersOwing).toEqual([{ name: "Mp Beto", count: 2 }]);

    // Reservar el lugar sin jugadores y completarlos después (cualquier rol)
    const empty = await mk([], 780);
    expect(
      (await err(setMatchPlayers(ctx.recep, { bookingId: empty.id, playerIds: [afuera] }))).code,
    ).toBe("VALIDATION"); // no inscripto
    await setMatchPlayers(ctx.recep, { bookingId: empty.id, playerIds: [ana, beto] });
    const filled = (await listDay(ctx.recep, "2026-11-12")).find((b) => b.id === empty.id)!;
    expect(filled.participants.map((p) => p.clientId).sort()).toEqual([ana, beto].sort());
    expect(filled.playersOwing).toEqual([{ name: "Mp Beto", count: 2 }]);
    // y se pueden cambiar o sacar
    await setMatchPlayers(ctx.recep, { bookingId: empty.id, playerIds: [ana] });
    expect(await db.bookingParticipant.count({ where: { bookingId: empty.id } })).toBe(1);

    // Dobles: 4 jugadores inscriptos (dos parejas)
    const [cami, dani] = [await jugador("Mp Cami"), await jugador("Mp Dani")];
    for (const c of [cami, dani])
      await enrollSingles(ctx.coord, { tournamentId: t, clientId: c, levels: ["SEGUNDA"] });
    const dobles = await mk([ana, beto, cami, dani], 900);
    expect(dobles.players).toBe("Mp Ana / Mp Beto vs Mp Cami / Mp Dani");
    expect(await db.bookingParticipant.count({ where: { bookingId: dobles.id } })).toBe(4);
    expect((await err(mk([ana, beto, cami, dani, afuera], 1020))).code).toBe("VALIDATION");
    const e2 = await listBookingEntries(ctx.recep, m.id);
    expect(e2.find((e) => e.name === "Mp Ana")).toMatchObject({
      due: entAna.fee,
      paid: entAna.fee,
    });
  });
});

describe("cobrar de más en un alquiler (tiempo extra)", () => {
  const mkTurno = async (startMin: number) => {
    const c = await jugador(`Extra ${startMin}`);
    return createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[3].id,
        date: "2026-11-24",
        startMin,
        endMin: startMin + 60,
        type: "DIA",
        clientId: c,
        price: 10000,
      },
      opts,
    );
  };

  it("sin la marca de tiempo extra, el monto no puede superar el saldo", async () => {
    const b = await mkTurno(540);
    expect(
      (
        await err(
          registerPayment(ctx.recep, { bookingId: b.id, amount: 15000, method: "EFECTIVO" }, opts),
        )
      ).code,
    ).toBe("VALIDATION");
  });

  it("con tiempo extra el monto cargado es el nuevo total: se cobra la diferencia y queda auditado", async () => {
    const b = await mkTurno(660);
    await registerPayment(ctx.recep, { bookingId: b.id, amount: 4000, method: "EFECTIVO" }, opts);
    // seña de 4.000; se quedaron media hora más y el nuevo total es 15.000
    const r = await registerPayment(
      ctx.recep,
      { bookingId: b.id, amount: 15000, method: "EFECTIVO", extra: true },
      opts,
    );
    expect(r).toMatchObject({ paid: 15000, due: 15000, status: "PAGADO" });
    expect((await db.payment.findUniqueOrThrow({ where: { id: r.id } })).amount).toBe(11000);
    const v = await getBooking(ctx.recep, b.id);
    expect(v).toMatchObject({ price: 15000, due: 15000, paid: 15000, paymentStatus: "PAGADO" });
    const log = await db.auditLog.findFirstOrThrow({
      where: { entityId: b.id, action: "BOOKING_UPDATE" },
    });
    expect(JSON.parse(log.data!)).toMatchObject({
      price: { from: 10000, to: 15000 },
      reason: "COBRO_EXTRA",
    });
  });

  it("tiempo extra: un total que no supera lo ya pagado se rechaza", async () => {
    const b = await mkTurno(780);
    await registerPayment(ctx.recep, { bookingId: b.id, amount: 10000, method: "EFECTIVO" }, opts);
    const e = await err(
      registerPayment(
        ctx.recep,
        { bookingId: b.id, amount: 8000, method: "EFECTIVO", extra: true },
        opts,
      ),
    );
    expect(e.message).toMatch(/mayor a lo ya pagado/);
    expect((await getBooking(ctx.recep, b.id)).price).toBe(10000);
  });

  it("tiempo extra con varios montos: sin pagos previos la suma es el nuevo total; con pagos se rechaza", async () => {
    const b = await mkTurno(900);
    await registerPayments(
      ctx.recep,
      {
        bookingId: b.id,
        extra: true,
        parts: [
          { amount: 6000, method: "EFECTIVO" },
          { amount: 6000, method: "MERCADOPAGO" },
        ],
      },
      opts,
    );
    expect(await getBooking(ctx.recep, b.id)).toMatchObject({ price: 12000, paid: 12000 });

    const c = await mkTurno(1020);
    await registerPayment(ctx.recep, { bookingId: c.id, amount: 2000, method: "EFECTIVO" }, opts);
    const e = await err(
      registerPayments(
        ctx.recep,
        {
          bookingId: c.id,
          extra: true,
          parts: [
            { amount: 7000, method: "EFECTIVO" },
            { amount: 7000, method: "EFECTIVO" },
          ],
        },
        opts,
      ),
    );
    expect(e.message).toMatch(/un solo monto/);
    expect(await getBooking(ctx.recep, c.id)).toMatchObject({ price: 10000, paid: 2000 });
  });
});

describe("cambiar la duración de una reserva", () => {
  const mk = async (startMin: number, price?: number) =>
    createBooking(
      ctx.recep,
      {
        courtId: ctx.courts[0].id,
        date: "2026-11-26",
        startMin,
        endMin: startMin + 60,
        type: "DIA",
        ...(price !== undefined ? { price } : {}),
      },
      opts,
    );

  it("de 1 h a 1:30 h el precio sigue a la tarifa y se recalcula solo", async () => {
    const b = await mk(540);
    expect(b.price).toBe(10000);
    const u = await updateBooking(ctx.recep, { id: b.id, endMin: b.endMin + 30 }, opts);
    expect(u.endMin - u.startMin).toBe(90);
    expect((await getBooking(ctx.recep, b.id)).price).toBe(15000);
  });

  it("un precio puesto a mano se respeta al alargar", async () => {
    const b = await mk(720, 9000);
    await updateBooking(ctx.recep, { id: b.id, endMin: b.endMin + 30 }, opts);
    expect((await getBooking(ctx.recep, b.id)).price).toBe(9000);
  });

  it("si ya estaba pago, el saldo pendiente es la diferencia", async () => {
    const b = await mk(900);
    await registerPayment(ctx.recep, { bookingId: b.id, amount: 10000, method: "EFECTIVO" }, opts);
    await updateBooking(ctx.recep, { id: b.id, endMin: b.endMin + 30 }, opts);
    expect(await getBooking(ctx.recep, b.id)).toMatchObject({ due: 15000, paid: 10000 });
  });
});
