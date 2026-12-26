import { describe, expect, it } from "vitest";
import { navItemsFor } from "@/components/nav-config";

describe("navItemsFor", () => {
  it("recepción ve sólo sus 8 secciones, en el orden pedido", () => {
    expect(navItemsFor("RECEPCION").map((i) => i.label)).toEqual([
      "Hoy",
      "Semana",
      "Buffet",
      "Precios",
      "Clientes",
      "Fijos",
      "Clases",
      "Torneos",
    ]);
  });
  it("la coordinadora de torneos ve torneos, clientes, precios y las planillas, sin caja ni buffet", () => {
    expect(navItemsFor("COORD_TORNEOS").map((i) => i.label)).toEqual([
      "Hoy",
      "Semana",
      "Torneos",
      "Clientes",
      "Precios",
    ]);
  });
  it("el administrador sigue viendo todas las secciones", () => {
    const labels = navItemsFor("ADMIN").map((i) => i.label);
    for (const l of ["Clases", "Profesores", "Caja", "Reportes", "Config"]) {
      expect(labels).toContain(l);
    }
  });
});
