import { describe, expect, it } from "vitest";
import { BOOKING_TYPES } from "@/domain/types";
import {
  GHOST_COLOR,
  TOURNAMENT_PRESETS,
  TYPE_COLORS,
  blockColor,
  contrastRatio,
  readableText,
} from "@/lib/colors";

describe("colores de la planilla", () => {
  it("coinciden con los de la planilla del club", () => {
    expect(TYPE_COLORS.FIJO).toBe("#FF9900");
    expect(TYPE_COLORS.DIA).toBe("#FFFF00");
    expect(TYPE_COLORS.CLASE_PARTICULAR).toBe("#00FF00");
    expect(TYPE_COLORS.CLASE_GRUPAL).toBe("#93C47D");
    expect(TYPE_COLORS.TORNEO_EQUIPOS).toBe("#00FFFF");
    expect(TOURNAMENT_PRESETS.map((p) => p.color)).toEqual(["#38761D", "#674EA7"]);
  });
  it("cada tipo tiene un color propio y distinto", () => {
    const colors = BOOKING_TYPES.map((t) => TYPE_COLORS[t]);
    expect(new Set(colors).size).toBe(BOOKING_TYPES.length);
    expect(TYPE_COLORS.CLASE_GRUPAL).not.toBe("#38761D"); // no se confunde con el verde oscuro de torneos
  });
  it("texto legible sobre cada color", () => {
    expect(readableText("#FFFF00")).toBe("#111111");
    expect(readableText("#00FF00")).toBe("#111111");
    expect(readableText("#FF9900")).toBe("#111111");
    expect(readableText("#93C47D")).toBe("#111111");
    expect(readableText("#38761D")).toBe("#FFFFFF");
    expect(readableText("#000000")).toBe("#FFFFFF");
    expect(readableText("#FFFFFF")).toBe("#111111");
    expect(readableText("zzz")).toBe("#111111");
  });
  it("blockColor prioriza el color del torneo", () => {
    expect(blockColor("TORNEO_EQUIPOS", "#E06666")).toBe("#E06666");
    expect(blockColor("TORNEO_EQUIPOS", null)).toBe("#00FFFF");
    expect(blockColor("TORNEO_EQUIPOS", "rojo")).toBe("#00FFFF");
    expect(blockColor("DIA")).toBe("#FFFF00");
    expect(blockColor("???")).toBe("#E5E7EB");
  });
  it("contrastRatio sigue la fórmula WCAG", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastRatio("#FFFFFF", "#FFFFFF")).toBeCloseTo(1, 5);
    expect(contrastRatio("#FF9900", "#111111")).toBeCloseTo(8.82, 1);
    expect(contrastRatio("#38761D", "#FFFFFF")).toBeCloseTo(5.56, 1);
  });
  it("todos los fondos de bloque pasan WCAG AA (4,5:1) para texto de 12 px con el color usado", () => {
    // la línea secundaria usa el mismo color que la principal, sin opacidad
    const backgrounds = [
      ...Object.values(TYPE_COLORS),
      ...TOURNAMENT_PRESETS.map((p) => p.color),
      GHOST_COLOR,
      "#E5E7EB", // fallback de blockColor
      "#7F7F7F", // gris medio: el peor caso posible de readableText
      "#FF0000",
      "#0000FF",
    ];
    for (const bg of backgrounds) {
      expect(contrastRatio(bg, readableText(bg)), bg).toBeGreaterThanOrEqual(4.5);
    }
  });
});
