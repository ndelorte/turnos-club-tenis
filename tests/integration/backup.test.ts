import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { db } from "@/server/db";
import { createSale } from "@/server/buffet";
import { setCashClose } from "@/server/cash";
import { createClient } from "@/server/clients";
import { createBooking } from "@/server/bookings";
import { registerPayment } from "@/server/payments";
import { createSeries } from "@/server/recurring";
import { createTournamentMatch } from "@/server/tournaments";
import {
  CHECKED_TABLES,
  countRows,
  droppedTables,
  restoreInstructions,
} from "../../scripts/migrate-safe";
import { backupDatabase, backupFileName, exportSnapshot, restoreOrder } from "../../scripts/backup";
import { readSnapshot, restoreSnapshot } from "../../scripts/restore";
import { SCHEMA_PREFIX, createSchema, dropSchema } from "../helpers/test-db";
import { seedTestDb } from "../helpers/fixtures";

const NOW = new Date("2026-10-01T15:00:00Z");
const opts = { now: NOW };
const dirs: string[] = [];
const schemas: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "turnos-bk-"));
  dirs.push(d);
  return d;
};
/** Cliente sobre un schema nuevo de la base de tests (con o sin migraciones). */
async function newDb(migrate: boolean) {
  const schema = `${SCHEMA_PREFIX}${randomBytes(6).toString("hex")}`;
  schemas.push(schema);
  return new PrismaClient({ datasourceUrl: await createSchema(schema, { migrate }) });
}

let ctx: Awaited<ReturnType<typeof seedTestDb>>;

beforeAll(async () => {
  ctx = await seedTestDb();
  // Datos de todo tipo: clientes, turnos con pagos, serie de fijos, equipo de torneo, buffet y caja.
  const client = (await createClient(ctx.recep, { name: "Ana Pérez", phone: "11 1234-5678" })).id;
  const b = await createBooking(
    ctx.recep,
    {
      courtId: ctx.courts[0].id,
      date: "2026-11-02",
      startMin: 600,
      endMin: 660,
      type: "DIA",
      clientId: client,
    },
    opts,
  );
  await registerPayment(ctx.recep, { amount: 3000, method: "EFECTIVO", bookingId: b.id });
  await createSeries(
    ctx.recep,
    {
      type: "FIJO",
      courtId: ctx.courts[1].id,
      weekday: 1,
      startMin: 720,
      endMin: 780,
      validFrom: "2026-11-02",
      validUntil: "2026-12-14",
      clientId: client,
    },
    opts,
  );
  await createTournamentMatch(
    ctx.recep,
    {
      format: "EQUIPOS",
      teamName: "Los Halcones",
      tournamentName: "Copa Backup",
      category: "damas +40A",
      courtId: ctx.courts[0].id,
      courtCount: 3,
      date: "2026-11-10",
      startMin: 600,
      endMin: 780,
      captainId: client,
      teamSize: 6,
    },
    opts,
  );
  await createSale(ctx.recep, { item: "Agua", quantity: 2, unitPrice: 1000, method: "EFECTIVO" });
  await setCashClose(ctx.admin, {
    date: "2026-10-01",
    realEfectivo: 5000,
    realTransferencia: null,
    realMercadoPago: null,
    notes: "cierre de prueba",
  });
});

afterAll(async () => {
  dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  for (const s of schemas) await dropSchema(s);
});

describe("backup", () => {
  it("nombre fechado", () => {
    expect(backupFileName(new Date(2026, 9, 10, 8, 5, 3))).toBe("turnos-20261010-080503.json.gz");
  });

  it("el orden de restauración pone las dependencias primero y cubre todos los modelos salvo LoginThrottle", () => {
    const order = restoreOrder();
    expect(order).not.toContain("LoginThrottle");
    expect(order.indexOf("Court")).toBeLessThan(order.indexOf("Booking"));
    expect(order.indexOf("User")).toBeLessThan(order.indexOf("Booking"));
    expect(order.indexOf("Booking")).toBeLessThan(order.indexOf("Payment"));
    expect(order.indexOf("Tournament")).toBeLessThan(order.indexOf("TournamentEntry"));
  });

  it("ida y vuelta: restaurar en una base vacía deja TODAS las tablas idénticas", async () => {
    const dir = tmp();
    const file = await backupDatabase(db, dir, { now: new Date(2026, 9, 10, 9, 0, 0) });
    expect(path.basename(file)).toBe("turnos-20261010-090000.json.gz");
    const source = await exportSnapshot(db, new Date(2026, 9, 10));
    expect(source.tables.Booking.length).toBeGreaterThan(5); // el escenario no es trivial
    expect(source.tables.Payment.length).toBeGreaterThan(0);
    expect(source.tables.TournamentEntry.length).toBeGreaterThan(0);
    expect(source.tables.CashClose.length).toBe(1);

    const target = await newDb(true);
    const counts = await restoreSnapshot(target, file);
    expect(counts.Booking).toBe(source.tables.Booking.length);
    const restored = await exportSnapshot(target, new Date(2026, 9, 10));
    expect(restored.tables).toEqual(source.tables); // fechas, dinero, auditoría: todo igual
    // y la regla anti-solapamiento sigue vigente en la base restaurada
    const b = source.tables.Booking.find((r) => r.status === "CONFIRMADO")!;
    await expect(
      target.booking.create({
        data: {
          courtId: b.courtId as string,
          date: b.date as string,
          startMin: b.startMin as number,
          endMin: b.endMin as number,
          type: "DIA",
          price: 0,
          createdById: ctx.admin.id,
        },
      }),
    ).rejects.toThrow(/23P01|Booking_no_overlap/);
    await target.$disconnect();
  });

  it("se niega a restaurar sobre una base con datos", async () => {
    const file = await backupDatabase(db, tmp(), { now: new Date(2026, 9, 10, 9, 0, 1) });
    await expect(restoreSnapshot(db, file)).rejects.toThrow(/no está vacía/);
  });

  it("se niega a restaurar un backup de otro esquema", async () => {
    const file = await backupDatabase(db, tmp(), { now: new Date(2026, 9, 10, 9, 0, 2) });
    const snap = readSnapshot(file);
    expect(snap.schemaHash).toMatch(/^[0-9a-f]{16}$/);
    const bad = path.join(tmp(), "malo.json.gz");
    const zlib = await import("node:zlib");
    fs.writeFileSync(bad, zlib.gzipSync(JSON.stringify({ ...snap, schemaHash: "otro" })));
    const target = await newDb(true);
    await expect(restoreSnapshot(target, bad)).rejects.toThrow(/otra versión del modelo/);
    await target.$disconnect();
  });

  it("no pisa un backup existente", async () => {
    const dir = tmp();
    const now = new Date(2026, 9, 10, 9, 0, 3);
    await backupDatabase(db, dir, { now });
    await expect(backupDatabase(db, dir, { now })).rejects.toThrow(/Ya existe/);
  });

  it("conserva sólo los últimos N backups y no deja temporales", async () => {
    const dir = tmp();
    for (let i = 0; i < 4; i++)
      await backupDatabase(db, dir, { now: new Date(2026, 9, 10, 9, 0, i), keep: 2 });
    expect(fs.readdirSync(dir).sort()).toEqual([
      "turnos-20261010-090002.json.gz",
      "turnos-20261010-090003.json.gz",
    ]);
  });
});

describe("db:migrate:safe (lógica de chequeo)", () => {
  it("detecta tablas que pierden filas", () => {
    const b = { Booking: 10, Payment: 5, BuffetSale: 3, RecurringSeries: 2, Client: 7 };
    expect(droppedTables(b, { ...b })).toEqual([]);
    expect(droppedTables(b, { ...b, Payment: 6, Booking: 11 })).toEqual([]); // crecer está bien
    expect(droppedTables(b, { ...b, Payment: 4, Client: 0 })).toEqual([
      "Payment: 5 -> 4",
      "Client: 7 -> 0",
    ]);
  });

  it("las instrucciones de restauración incluyen el backup y las dos vías", () => {
    const txt = restoreInstructions("backups/turnos-20261010-090000.json.gz");
    expect(txt).toContain("backups/turnos-20261010-090000.json.gz");
    expect(txt).toContain("Neon");
    expect(txt).toContain("npm run restore");
  });

  it("countRows cuenta las tablas con datos y devuelve 0 si las tablas no existen todavía", async () => {
    const counts = await countRows(db);
    expect(counts.Client).toBeGreaterThan(0);
    expect(counts.Booking).toBeGreaterThan(5);
    const empty = await newDb(false); // schema sin migraciones: ninguna tabla existe
    expect(await countRows(empty)).toEqual(Object.fromEntries(CHECKED_TABLES.map((t) => [t, 0])));
    await empty.$disconnect();
  });
});
