import { describe, expect, it } from "vitest";
import { suggestPrice, type Tariffs } from "@/domain/pricing";

const tariffs: Tariffs = {
  sinLuz: 10000,
  conLuz: 14000,
  particularManana: 12000,
  particularTarde: 15000,
  equipos6: 60000,
  equipos4: 40000,
  interparque: 12000,
  torneoSingle: 40000,
  torneoDoble: 28000,
  masterSingle: 50000,
  masterDoble: 35000,
  ligaPartido: 90000,
  ligaInscripcion: 120000,
  torneoDescuentoSingle: 20,
};

describe("suggestPrice", () => {
  it("hora en que se prendió la luz: cada bloque de 30' según corresponda", () => {
    const at = (startMin: number, endMin: number, type = "DIA") =>
      suggestPrice({ tariffs, type, startMin, endMin, lightsOnMin: 1110 }).price; // luz 18:30
    expect(at(1080, 1140)).toBe(12000); // 18–19: media sin luz + media con luz
    expect(at(1110, 1170)).toBe(14000); // 18:30–19:30: todo con luz
    expect(at(1050, 1110)).toBe(10000); // 17:30–18:30: todo sin luz
    expect(at(1080, 1140, "FIJO")).toBe(12000);
    expect(at(1080, 1140, "CLASE_PARTICULAR")).toBe(15000); // la clase no depende de la luz
    // marcado «con luz» a mano: todo con luz igual
    expect(
      suggestPrice({
        tariffs,
        type: "DIA",
        startMin: 1050,
        endMin: 1110,
        lights: true,
        lightsOnMin: 1110,
      }).price,
    ).toBe(14000);
  });
  it("turno del día sin luz: tarifa por hora", () => {
    expect(suggestPrice({ tariffs, type: "DIA", startMin: 600, endMin: 660 })).toEqual({
      price: 10000,
      warning: null,
    });
  });
  it("con luz usa la tarifa con luz, igual para fijo", () => {
    expect(
      suggestPrice({ tariffs, type: "DIA", startMin: 600, endMin: 660, lights: true }).price,
    ).toBe(14000);
    expect(
      suggestPrice({ tariffs, type: "FIJO", startMin: 600, endMin: 660, lights: true }).price,
    ).toBe(14000);
    expect(suggestPrice({ tariffs, type: "FIJO", startMin: 600, endMin: 660 }).price).toBe(10000);
  });
  it("hora y media", () => {
    expect(suggestPrice({ tariffs, type: "DIA", startMin: 600, endMin: 690 }).price).toBe(15000);
  });
  it("redondea medias sumas impares", () => {
    const odd = { ...tariffs, sinLuz: 1001 };
    expect(suggestPrice({ tariffs: odd, type: "DIA", startMin: 600, endMin: 690 }).price).toBe(
      1502,
    );
  });
  it("clase particular: mañana antes de las 13, tarde desde las 13", () => {
    expect(
      suggestPrice({ tariffs, type: "CLASE_PARTICULAR", startMin: 480, endMin: 540 }).price,
    ).toBe(12000);
    expect(
      suggestPrice({ tariffs, type: "CLASE_PARTICULAR", startMin: 780, endMin: 840 }).price,
    ).toBe(15000);
  });
  it("clase particular que cruza las 13 prorratea por bloques", () => {
    // 12:30–13:30: media hora de mañana (6000) + media de tarde (7500)
    expect(
      suggestPrice({ tariffs, type: "CLASE_PARTICULAR", startMin: 750, endMin: 810 }).price,
    ).toBe(13500);
  });
  it("la luz no afecta a la clase particular", () => {
    expect(
      suggestPrice({ tariffs, type: "CLASE_PARTICULAR", startMin: 480, endMin: 540, lights: true })
        .price,
    ).toBe(12000);
  });
  it("clase grupal y torneos no tienen tarifa: $ 0 sin advertencia", () => {
    for (const type of ["CLASE_GRUPAL", "TORNEO_EQUIPOS", "TORNEO_SINGLE_DOBLE"])
      expect(suggestPrice({ tariffs, type, startMin: 600, endMin: 660 })).toEqual({
        price: 0,
        warning: null,
      });
  });
  it("tarifa en 0 -> advertencia SIN_TARIFA", () => {
    const r = suggestPrice({
      tariffs: { ...tariffs, conLuz: 0 },
      type: "DIA",
      startMin: 600,
      endMin: 660,
      lights: true,
    });
    expect(r).toEqual({ price: 0, warning: "SIN_TARIFA" });
  });
});
