import { describe, expect, it } from "vitest";
import { entryFee } from "@/domain/tournament-fees";
import { categoryLabel } from "@/domain/types";

const t = {
  torneoSingle: 40000,
  torneoDoble: 28000,
  torneoDescuentoSingle: 20,
  masterSingle: 60000,
  masterDoble: 45000,
};

describe("entryFee (torneo mensual)", () => {
  it("la primera single paga el precio de lista", () => {
    expect(entryFee(t, "SINGLE", 0)).toEqual({ listPrice: 40000, discountPct: 0, fee: 40000 });
  });
  it("la segunda single en adelante lleva 20% de descuento", () => {
    expect(entryFee(t, "SINGLE", 1)).toEqual({ listPrice: 40000, discountPct: 20, fee: 32000 });
    expect(entryFee(t, "SINGLE", 2).fee).toBe(32000);
  });
  it("dobles y dobles mixto valen lo mismo por jugador y no reciben descuento", () => {
    expect(entryFee(t, "DOBLE", 0).fee).toBe(28000);
    expect(entryFee(t, "DOBLE_MIXTO", 3)).toEqual({ listPrice: 28000, discountPct: 0, fee: 28000 });
  });
  it("redondea al peso y respeta un descuento editado", () => {
    expect(
      entryFee({ ...t, torneoSingle: 40001, torneoDescuentoSingle: 15 }, "SINGLE", 1).fee,
    ).toBe(34001);
    expect(entryFee({ ...t, torneoDescuentoSingle: 0 }, "SINGLE", 1).fee).toBe(40000);
  });
  it("torneo Master: precios propios de single y dobles", () => {
    expect(entryFee(t, "SINGLE", 0, true)).toEqual({
      listPrice: 60000,
      discountPct: 0,
      fee: 60000,
    });
    expect(entryFee(t, "DOBLE", 0, true)).toEqual({ listPrice: 45000, discountPct: 0, fee: 45000 });
    expect(entryFee(t, "DOBLE_MIXTO", 2, true).fee).toBe(45000);
  });
  it("torneo Master: la segunda single en adelante lleva el mismo descuento", () => {
    expect(entryFee(t, "SINGLE", 1, true)).toEqual({
      listPrice: 60000,
      discountPct: 20,
      fee: 48000,
    });
  });
  it("etiqueta de categoría", () => {
    expect(categoryLabel("DOBLE_MIXTO", "INTERMEDIA")).toBe("Doble mixto intermedia");
    expect(categoryLabel("SINGLE", "PRIMERA")).toBe("Single primera");
  });
});
