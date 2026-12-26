import type { Tariffs } from "./pricing";
import type { TournamentModality } from "./types";

export interface EntryFee {
  /** Precio de lista de la categoría. */
  listPrice: number;
  /** Descuento aplicado, en %. */
  discountPct: number;
  /** Lo que paga el jugador. */
  fee: number;
}

/** Precio con descuento (%), redondeado al peso. */
export function discountedFee(listPrice: number, discountPct: number): number {
  return Math.round((listPrice * (100 - discountPct)) / 100);
}

/**
 * Inscripción de un jugador a una categoría del torneo mensual. Single vale `torneoSingle`; dobles y
 * dobles mixto valen `torneoDoble` por jugador. En el torneo Master (`master`) rigen `masterSingle` y
 * `masterDoble`. A la segunda categoría single en adelante se le aplica el descuento
 * (`singlesBefore` = singles en las que el jugador ya está anotado en ese torneo; el mismo % en el
 * Master); las dobles ni reciben ni disparan el descuento.
 */
export function entryFee(
  tariffs: Pick<
    Tariffs,
    "torneoSingle" | "torneoDoble" | "torneoDescuentoSingle" | "masterSingle" | "masterDoble"
  >,
  modality: TournamentModality,
  singlesBefore: number,
  master = false,
): EntryFee {
  const single = master ? tariffs.masterSingle : tariffs.torneoSingle;
  const doble = master ? tariffs.masterDoble : tariffs.torneoDoble;
  if (modality !== "SINGLE") {
    return { listPrice: doble, discountPct: 0, fee: doble };
  }
  const discountPct = singlesBefore >= 1 ? tariffs.torneoDescuentoSingle : 0;
  return {
    listPrice: single,
    discountPct,
    fee: discountedFee(single, discountPct),
  };
}
