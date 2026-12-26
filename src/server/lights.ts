import { z } from "zod";
import { suggestPrice } from "@/domain/pricing";
import { isValidDateStr } from "@/domain/time";
import { db, writeTx, type DbLike } from "./db";
import { audit } from "./audit";
import { assertAuthenticated, type SessionUser } from "./auth";
import { getTariffs } from "./settings";
import { parseInput } from "./validate";

/** Tipos cuyo precio depende de la luz. */
const LIT_TYPES = ["DIA", "FIJO"];

/** Minuto en que se prendió la luz ese día, o null si no se cargó. */
export async function lightsOnFor(tx: DbLike, date: string): Promise<number | null> {
  const row = await tx.dayLights.findUnique({ where: { date } });
  return row?.onMin ?? null;
}

export async function getDayLights(actor: SessionUser, date: string) {
  assertAuthenticated(actor);
  return lightsOnFor(db, date);
}

const setSchema = z.object({
  date: z.string().refine(isValidDateStr, "Fecha inválida."),
  /** null: borra la hora (se vuelve a cobrar según la marca «con luz» de cada turno). */
  onMin: z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
    .refine((m) => m % 30 === 0, "La hora tiene que ser en punto o y media.")
    .nullable(),
});

/**
 * Carga (o corrige, o borra) la hora en que se prendió la luz de las canchas un día. Cualquier rol.
 * Recalcula el precio de los turnos del día y fijos de esa fecha que seguían a la tarifa: los
 * bloques desde esa hora van con luz y los anteriores sin luz. Los precios puestos a mano se respetan.
 */
export async function setDayLights(actor: SessionUser, input: unknown) {
  assertAuthenticated(actor);
  const d = parseInput(setSchema, input);
  return writeTx(async (tx) => {
    const before = await lightsOnFor(tx, d.date);
    if (d.onMin === null) await tx.dayLights.deleteMany({ where: { date: d.date } });
    else
      await tx.dayLights.upsert({
        where: { date: d.date },
        create: { date: d.date, onMin: d.onMin, updatedById: actor.id },
        update: { onMin: d.onMin, updatedById: actor.id },
      });

    const tariffs = await getTariffs(tx);
    const rows = await tx.booking.findMany({
      where: { date: d.date, status: "CONFIRMADO", type: { in: LIT_TYPES }, lights: false },
    });
    let repriced = 0;
    for (const b of rows) {
      const old = suggestPrice({ tariffs, ...b, lightsOnMin: before }).price;
      if (old !== b.price) continue; // precio puesto a mano
      const price = suggestPrice({ tariffs, ...b, lightsOnMin: d.onMin }).price;
      if (price === b.price) continue;
      await tx.booking.update({ where: { id: b.id }, data: { price } });
      repriced++;
    }
    await audit(tx, actor.id, "DAY_LIGHTS_SET", "DayLights", d.date, {
      from: before,
      to: d.onMin,
      repriced,
    });
    return { onMin: d.onMin, repriced };
  });
}
