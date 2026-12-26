import { BOOKING_TYPE_LABELS, type BookingType } from "@/domain/types";

export const DEBT_CATEGORY_LABELS = {
  TURNOS: "Turnos",
  CLASES: "Clases/Cuotas",
  TORNEOS: "Torneos",
  BUFFET: "Buffet",
} as const;

/** Texto de un ítem de `clientBalance` (turno, cuota mensual, inscripción o buffet a cuenta). */
export function balanceItemLabel(type: string): string {
  if (type.startsWith("LOCALIA:")) return `Localía ${type.slice(8)}`;
  if (type.startsWith("PARTIDO:")) return `Partido ${type.slice(8)}`;
  if (type.startsWith("INSCRIPCION:")) return `Inscripción ${type.slice(12)}`;
  if (type.startsWith("BUFFET_PAGO:")) return `Buffet · ${type.slice(12)}`;
  if (type.startsWith("BUFFET:")) return `Buffet a cuenta · ${type.slice(7)}`;
  if (type.startsWith("MENSUAL:")) {
    const [y, m] = type.slice(8).split("-");
    return `Cuota mensual ${m}/${y}`;
  }
  return BOOKING_TYPE_LABELS[type as BookingType] ?? type;
}
