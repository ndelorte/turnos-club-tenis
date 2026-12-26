import { MASTER_COLOR, MASTER_LABEL, MENSUAL_COLOR, type BookingType } from "@/domain/types";

/** Colores por tipo = los de la planilla del club (el personal ya lee la grilla por color). */
export const TYPE_COLORS: Record<BookingType, string> = {
  FIJO: "#FF9900", // naranja
  DIA: "#FFFF00", // amarillo
  CLASE_PARTICULAR: "#00FF00", // verde flúo
  CLASE_GRUPAL: "#93C47D", // verde medio, distinto del flúo de la clase particular y del oscuro del torneo mensual
  TORNEO_EQUIPOS: "#00FFFF", // cian
  TORNEO_SINGLE_DOBLE: "#F4CCCC", // rosa suave por defecto (cada torneo puede tener su color)
  INTERPARQUE: "#E06666", // rojo suave: partido de Interparque (cada jugador paga el fijo)
  ANULADA: "#CC0000", // rojo fuerte: cancha fuera de servicio (lluvia, mantenimiento…)
};

/** Cancelado / "no vino" / fecha liberada. */
export const GHOST_COLOR = "#999999";

export const TOURNAMENT_PRESETS = [
  { name: "Torneo mensual", color: MENSUAL_COLOR },
  { name: MASTER_LABEL, color: MASTER_COLOR },
] as const;

/** Luminancia relativa WCAG de un color "#RRGGBB" (null si no es un HEX válido). */
function luminance(hex: string): number | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const lin = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

/** Relación de contraste WCAG 2.x entre dos colores HEX (1 a 21). */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return 1;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Texto negro o blanco según la luminancia del fondo (WCAG), para mantener el contraste. */
export function readableText(hex: string): "#111111" | "#FFFFFF" {
  if (luminance(hex) === null) return "#111111";
  return contrastRatio(hex, "#111111") >= contrastRatio(hex, "#FFFFFF") ? "#111111" : "#FFFFFF";
}

/** Color de fondo de un bloque activo: el del torneo (si tiene) o el del tipo. */
export function blockColor(type: string, tournamentColor?: string | null): string {
  if (tournamentColor && /^#[0-9a-f]{6}$/i.test(tournamentColor)) return tournamentColor;
  return TYPE_COLORS[type as BookingType] ?? "#E5E7EB";
}
