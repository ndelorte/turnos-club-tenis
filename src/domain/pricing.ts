import { halfHourBlocks } from "./time";

/** Precios por hora configurables (ARS). Todos valen de lunes a domingo. */
export interface Tariffs {
  /** Turno del día y fijo sin luz. */
  sinLuz: number;
  /** Turno del día y fijo con luz. */
  conLuz: number;
  /** Clase particular que empieza antes de las 13:00. */
  particularManana: number;
  /** Clase particular desde las 13:00. */
  particularTarde: number;
  /** Inscripción de un equipo de 6 jugadores. */
  equipos6: number;
  /** Inscripción de un equipo de 4 jugadores. */
  equipos4: number;
  /** Interparque: fijo que paga cada jugador por partido. */
  interparque: number;
  /** Torneo mensual: inscripción a una categoría single. */
  torneoSingle: number;
  /** Torneo mensual: inscripción por jugador a una categoría de dobles o dobles mixto. */
  torneoDoble: number;
  /** Torneo mensual (y Master): descuento (%) de la segunda categoría single en adelante. */
  torneoDescuentoSingle: number;
  /** Torneo Master: inscripción a una categoría single. */
  masterSingle: number;
  /** Torneo Master: inscripción por jugador a una categoría de dobles o dobles mixto. */
  masterDoble: number;
  /** Liga por equipos: lo que paga cada equipo por partido (pagan los dos). */
  ligaPartido: number;
  /** Liga por equipos: inscripción que cada equipo paga una sola vez. */
  ligaInscripcion: number;
}

/** Minuto del día (13:00) donde la clase particular cambia de tarifa. */
export const PARTICULAR_CORTE_MIN = 13 * 60;

export interface PriceSuggestion {
  price: number;
  /** SIN_TARIFA si el precio aplicable no está cargado (queda en $ 0). */
  warning: "SIN_TARIFA" | null;
}

export interface SuggestOptions {
  tariffs: Tariffs;
  type: string;
  startMin: number;
  endMin: number;
  /** Sólo aplica a turno del día y fijo: todo el turno con luz. */
  lights?: boolean;
  /**
   * Minuto en que se prendió la luz ese día (turno del día y fijo): los bloques de 30' que empiezan
   * desde ahí van con luz y los anteriores sin luz.
   */
  lightsOnMin?: number | null;
}

function rateOf(
  t: Tariffs,
  type: string,
  block: number,
  lights: boolean,
  lightsOnMin: number | null,
): number {
  if (type === "CLASE_PARTICULAR")
    return block < PARTICULAR_CORTE_MIN ? t.particularManana : t.particularTarde;
  const lit = lights || (lightsOnMin != null && block >= lightsOnMin);
  return lit ? t.conLuz : t.sinLuz;
}

/**
 * Precio sugerido. Turno del día y fijo: tarifa sin/con luz (con la hora en que se prendió la luz,
 * cada bloque de 30' según corresponda). Clase particular: tarifa de mañana o de
 * tarde según el bloque; Interparque: fijo por jugador. Se prorratea por bloques de 30'. Clase grupal y torneos no tienen tarifa
 * por hora (la clase grupal la maneja el club): $ 0 sin advertencia.
 */
export function suggestPrice({
  tariffs,
  type,
  startMin,
  endMin,
  lights = false,
  lightsOnMin = null,
}: SuggestOptions): PriceSuggestion {
  // Interparque: fijo por jugador y por partido, sin importar la duración.
  if (type === "INTERPARQUE")
    return { price: tariffs.interparque, warning: tariffs.interparque > 0 ? null : "SIN_TARIFA" };
  if (type !== "DIA" && type !== "FIJO" && type !== "CLASE_PARTICULAR")
    return { price: 0, warning: null };
  let perHourUnits = 0; // suma de tarifas/hora; cada bloque de 30' vale la mitad
  let missing = false;
  for (const b of halfHourBlocks(startMin, endMin)) {
    const rate = rateOf(tariffs, type, b, lights, lightsOnMin);
    if (rate <= 0) missing = true;
    perHourUnits += rate;
  }
  return { price: Math.round(perHourUnits / 2), warning: missing ? "SIN_TARIFA" : null };
}
