import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createClient } from "@/server/clients";
import { clientBalance, registerPayment, registerPayments, voidPayment } from "@/server/payments";
import {
  addEntry,
  createTournament,
  enrollPair,
  enrollSingles,
  getTournament,
  removeEntry,
  waiveEntryFee,
} from "@/server/tournaments";
import { balanceItemLabel } from "@/lib/debt-labels";
import { AppError } from "@/server/errors";
import { seedTestDb } from "../helpers/fixtures";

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

const torneo = async () =>
  (
    await createTournament(ctx.coord, {
      name: `Mensual ${++seq}`,
      kind: "SINGLE",
      format: "MENSUAL",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
    })
  ).id;
const jugador = async (name: string) => (await createClient(ctx.recep, { name })).id;

describe("torneo mensual: inscripción por categorías", () => {
  it("single: $40.000; la segunda single en adelante $32.000 (20% off)", async () => {
    const t = await torneo();
    const ana = await jugador("Ana Single");
    const a = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: ana,
      levels: ["PRIMERA"],
    });
    expect(a[0]).toMatchObject({
      category: "Single primera",
      modality: "SINGLE",
      level: "PRIMERA",
      fee: 40000,
      discountPct: 0,
    });
    // más tarde se anota en otras dos: ambas con descuento
    const b = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: ana,
      levels: ["TERCERA", "SEGUNDA"],
    });
    expect(b.map((e) => [e.category, e.fee, e.listPrice, e.discountPct])).toEqual([
      ["Single segunda", 32000, 40000, 20],
      ["Single tercera", 32000, 40000, 20],
    ]);
    const bal = await clientBalance(ctx.recep, ana);
    expect(bal.debt).toBe(104000);
    expect(bal.items.map((i) => balanceItemLabel(i.type)).sort()).toEqual([
      expect.stringContaining("Single primera"),
      expect.stringContaining("Single segunda (20% off)"),
      expect.stringContaining("Single tercera (20% off)"),
    ]);
  });

  it("en una sola carga, la primera categoría va a precio completo y las demás con descuento", async () => {
    const t = await torneo();
    const id = await jugador("Beto Single");
    const r = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: id,
      levels: ["INTERMEDIA", "PRIMERA"],
    });
    expect(r.map((e) => e.fee)).toEqual([40000, 32000]); // primera, intermedia (orden de niveles)
  });

  it("dobles y dobles mixto: $28.000 por jugador, una deuda cada uno, sin descuento", async () => {
    const t = await torneo();
    const [x, y, z] = [await jugador("Dob X"), await jugador("Dob Y"), await jugador("Dob Z")];
    const p = await enrollPair(ctx.coord, {
      tournamentId: t,
      modality: "DOBLE",
      level: "SEGUNDA",
      clientIds: [x, y],
    });
    expect(p).toHaveLength(2);
    expect(p[0].pairId).toBeTruthy();
    expect(p[0].pairId).toBe(p[1].pairId);
    expect(p.map((e) => e.fee)).toEqual([28000, 28000]);
    const m = await enrollPair(ctx.coord, {
      tournamentId: t,
      modality: "DOBLE_MIXTO",
      level: "PRIMERA",
      clientIds: [x, z],
    });
    expect(m.map((e) => [e.category, e.fee])).toEqual([
      ["Doble mixto primera", 28000],
      ["Doble mixto primera", 28000],
    ]);
    expect((await clientBalance(ctx.recep, x)).debt).toBe(56000);
    expect((await clientBalance(ctx.recep, y)).debt).toBe(28000);
  });

  it("las dobles no disparan ni reciben el descuento de la single", async () => {
    const t = await torneo();
    const [a, b] = [await jugador("Mix A"), await jugador("Mix B")];
    await enrollPair(ctx.coord, {
      tournamentId: t,
      modality: "DOBLE",
      level: "TERCERA",
      clientIds: [a, b],
    });
    const s = await enrollSingles(ctx.coord, { tournamentId: t, clientId: a, levels: ["PRIMERA"] });
    expect(s[0].fee).toBe(40000);
  });

  it("la pareja no puede quedar incompleta ni repetida", async () => {
    const t = await torneo();
    const [a, b] = [await jugador("Par A"), await jugador("Par B")];
    const base = { tournamentId: t, modality: "DOBLE", level: "PRIMERA" };
    expect((await err(enrollPair(ctx.coord, { ...base, clientIds: [a] }))).code).toBe("VALIDATION");
    expect((await err(enrollPair(ctx.coord, { ...base, clientIds: [a, a] }))).message).toMatch(
      /distintos/,
    );
    await enrollPair(ctx.coord, { ...base, clientIds: [a, b] });
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(2);
    // un jugador inexistente no deja la mitad de la pareja anotada
    const e = await err(
      enrollPair(ctx.coord, { ...base, level: "SEGUNDA", clientIds: [a, "no-existe"] }),
    );
    expect(e.code).toBe("VALIDATION");
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(2);
  });

  it("no se anota dos veces en la misma categoría", async () => {
    const t = await torneo();
    const a = await jugador("Repetido");
    await enrollSingles(ctx.coord, { tournamentId: t, clientId: a, levels: ["PRIMERA"] });
    const e = await err(
      enrollSingles(ctx.coord, { tournamentId: t, clientId: a, levels: ["PRIMERA"] }),
    );
    expect(e.message).toMatch(/ya está anotado en Single primera/);
  });

  it("quitar una pareja saca a los dos; con pagos no se puede", async () => {
    const t = await torneo();
    const [a, b] = [await jugador("Quita A"), await jugador("Quita B")];
    const [e1] = await enrollPair(ctx.coord, {
      tournamentId: t,
      modality: "DOBLE",
      level: "PRIMERA",
      clientIds: [a, b],
    });
    await removeEntry(ctx.coord, e1.id);
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(0);
    const [f1] = await enrollPair(ctx.coord, {
      tournamentId: t,
      modality: "DOBLE",
      level: "PRIMERA",
      clientIds: [a, b],
    });
    await registerPayment(ctx.recep, {
      tournamentEntryId: f1.id,
      amount: 1000,
      method: "EFECTIVO",
    });
    const e = await err(removeEntry(ctx.coord, f1.id));
    expect(e.message).toMatch(/pareja tiene pagos/);
    expect(await db.tournamentEntry.count({ where: { tournamentId: t } })).toBe(2);
  });

  it("al quitar la primera single, la siguiente pasa a precio de lista (si no tiene pagos)", async () => {
    const t = await torneo();
    const a = await jugador("Reprecio");
    const [s1] = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: a,
      levels: ["PRIMERA"],
    });
    await enrollSingles(ctx.coord, { tournamentId: t, clientId: a, levels: ["SEGUNDA"] });
    await removeEntry(ctx.coord, s1.id);
    const rest = await db.tournamentEntry.findMany({ where: { tournamentId: t } });
    expect(rest).toHaveLength(1);
    expect(rest[0]).toMatchObject({ fee: 40000, discountPct: 0 });
  });

  it("una inscripción ya pagada conserva su precio aunque cambie el descuento o se quite otra", async () => {
    const t = await torneo();
    const a = await jugador("Pagada");
    const [s1] = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: a,
      levels: ["PRIMERA"],
    });
    const [s2] = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: a,
      levels: ["SEGUNDA"],
    });
    await registerPayment(ctx.recep, {
      tournamentEntryId: s2.id,
      amount: 5000,
      method: "EFECTIVO",
    });
    await removeEntry(ctx.coord, s1.id);
    expect((await db.tournamentEntry.findUniqueOrThrow({ where: { id: s2.id } })).fee).toBe(32000);
  });

  it("cambiar la tarifa no altera lo ya anotado y se aplica a lo nuevo", async () => {
    const t = await torneo();
    const [a, b] = [await jugador("Tarifa A"), await jugador("Tarifa B")];
    const [antes] = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: a,
      levels: ["PRIMERA"],
    });
    await db.setting.upsert({
      where: { key: "precio_torneo_single" },
      update: { value: "50000" },
      create: { key: "precio_torneo_single", value: "50000" },
    });
    try {
      const [despues] = await enrollSingles(ctx.coord, {
        tournamentId: t,
        clientId: b,
        levels: ["PRIMERA"],
      });
      expect(despues.fee).toBe(50000);
      expect((await db.tournamentEntry.findUniqueOrThrow({ where: { id: antes.id } })).fee).toBe(
        40000,
      );
    } finally {
      await db.setting.update({ where: { key: "precio_torneo_single" }, data: { value: "40000" } });
    }
  });

  it("se cobra en dos medios y el detalle de la deuda dice la categoría", async () => {
    const t = await torneo();
    const a = await jugador("Cobro Dos Medios");
    const [s] = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: a,
      levels: ["PRIMERA"],
    });
    await registerPayments(ctx.recep, {
      tournamentEntryId: s.id,
      parts: [
        { amount: 25000, method: "EFECTIVO" },
        { amount: 10000, method: "MERCADOPAGO" },
      ],
    });
    const bal = await clientBalance(ctx.recep, a);
    expect(bal.debt).toBe(5000);
    expect(balanceItemLabel(bal.items[0].type)).toContain("Single primera");
  });

  it("sólo coordinadora o ADMIN inscriben; recepción no", async () => {
    const t = await torneo();
    const a = await jugador("Permiso");
    const e = await err(
      enrollSingles(ctx.recep, { tournamentId: t, clientId: a, levels: ["PRIMERA"] }),
    );
    expect(e.code).toBe("FORBIDDEN");
  });

  it("el torneo mensual no admite la carga libre vieja ni un torneo cancelado", async () => {
    const t = await torneo();
    const a = await jugador("Vieja");
    expect(
      (await err(addEntry(ctx.coord, { tournamentId: t, clientIds: [a], category: "x" }))).message,
    ).toMatch(/por categoría/);
    await db.tournament.update({ where: { id: t }, data: { status: "CANCELADO" } });
    expect(
      (await err(enrollSingles(ctx.coord, { tournamentId: t, clientId: a, levels: ["PRIMERA"] })))
        .message,
    ).toMatch(/cancelado/);
  });

  it("los torneos viejos (alta manual) siguen funcionando con su inscripción única", async () => {
    const t = await createTournament(ctx.coord, {
      name: `Viejo ${++seq}`,
      kind: "SINGLE",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      entryFee: 8000,
    });
    const a = await jugador("Viejo Jugador");
    await addEntry(ctx.coord, { tournamentId: t.id, clientIds: [a], category: "damas +40A" });
    expect((await clientBalance(ctx.recep, a)).debt).toBe(8000);
    expect(
      (
        await err(
          enrollSingles(ctx.coord, { tournamentId: t.id, clientId: a, levels: ["PRIMERA"] }),
        )
      ).message,
    ).toMatch(/categorías/);
  });

  it("getTournament devuelve las categorías y las parejas", async () => {
    const t = await torneo();
    const [a, b] = [await jugador("Det A"), await jugador("Det B")];
    await enrollPair(ctx.coord, {
      tournamentId: t,
      modality: "DOBLE_MIXTO",
      level: "TERCERA",
      clientIds: [a, b],
    });
    const got = await getTournament(ctx.recep, t);
    expect(got.format).toBe("MENSUAL");
    expect(got.entries.map((e) => [e.modality, e.level, e.fee])).toEqual([
      ["DOBLE_MIXTO", "TERCERA", 28000],
      ["DOBLE_MIXTO", "TERCERA", 28000],
    ]);
    expect(got.entries[0].pairId).toBe(got.entries[1].pairId);
  });
});

describe("bonificar inscripción (regalarla)", () => {
  it("sólo ADMIN/coordinadora; queda cobrada a $0, sin deuda, y anular el $0 la revierte", async () => {
    const t = await torneo();
    const eva = await jugador("Eva Bonificada");
    const [e] = await enrollSingles(ctx.coord, {
      tournamentId: t,
      clientId: eva,
      levels: ["PRIMERA"],
    });
    expect((await err(waiveEntryFee(ctx.recep, e.id))).code).toBe("FORBIDDEN");
    await registerPayment(ctx.recep, {
      tournamentEntryId: e.id,
      amount: 10000,
      method: "EFECTIVO",
    });

    const r = await waiveEntryFee(ctx.coord, e.id);
    expect(r.waived).toBe(30000);
    const pay = await db.payment.findUniqueOrThrow({ where: { id: r.id } });
    expect(pay).toMatchObject({ amount: 0, tournamentEntryId: e.id, voided: false });
    let row = (await getTournament(ctx.coord, t)).entries.find((x) => x.id === e.id)!;
    expect(row).toMatchObject({ fee: 10000, paid: 10000, status: "PAGADO" });
    expect((await clientBalance(ctx.recep, eva)).debt).toBe(0);
    expect((await err(waiveEntryFee(ctx.admin, e.id))).message).toMatch(/ya está paga/);
    const log = await db.auditLog.findFirst({ where: { action: "ENTRY_WAIVE", entityId: e.id } });
    expect(log).not.toBeNull();

    await voidPayment(ctx.recep, r.id);
    row = (await getTournament(ctx.coord, t)).entries.find((x) => x.id === e.id)!;
    expect(row).toMatchObject({ fee: 40000, paid: 10000 });
    expect((await clientBalance(ctx.recep, eva)).debt).toBe(30000);
  });
});
