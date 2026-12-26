import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { updateClient } from "@/server/clients";
import { createCoach, updateCoach } from "@/server/coaches";
import { seedTestDb } from "../helpers/fixtures";

let ctx: Awaited<ReturnType<typeof seedTestDb>>;
beforeAll(async () => {
  ctx = await seedTestDb();
});

describe("profesor y su ficha de cliente comparten nombre y teléfono", () => {
  it("renombrar la ficha del cliente renombra al profesor", async () => {
    const coach = await createCoach(ctx.recep, { name: "Profe Original", phone: "1111" });
    const clientId = (await db.coach.findUniqueOrThrow({ where: { id: coach.id } })).clientId!;
    await updateClient(ctx.recep, { id: clientId, name: "Profe Renombrado", phone: "2222" });
    expect(await db.coach.findUniqueOrThrow({ where: { id: coach.id } })).toMatchObject({
      name: "Profe Renombrado",
      phone: "2222",
    });
  });

  it("renombrar al profesor renombra su ficha", async () => {
    const coach = await createCoach(ctx.recep, { name: "Otra Profe" });
    await updateCoach(ctx.recep, { id: coach.id, name: "Otra Profe Nueva" });
    const clientId = (await db.coach.findUniqueOrThrow({ where: { id: coach.id } })).clientId!;
    expect((await db.client.findUniqueOrThrow({ where: { id: clientId } })).name).toBe(
      "Otra Profe Nueva",
    );
  });

  it("un cliente común no toca a ningún profesor", async () => {
    const before = await db.coach.findMany({ orderBy: { id: "asc" } });
    const c = await db.client.create({ data: { name: "Cliente Común" } });
    await updateClient(ctx.recep, { id: c.id, name: "Cliente Común 2" });
    expect(await db.coach.findMany({ orderBy: { id: "asc" } })).toEqual(before);
  });
});
