import { describe, expect, it } from "vitest";
import { isGuessablePassword } from "@/domain/password";

describe("isGuessablePassword", () => {
  it.each([
    "recepcion123",
    "recepción",
    "Recepción2026!",
    "admin123",
    "admin12345",
    "Administrador",
    "contraseña1",
    "password1234",
    "clubtenis123",
    "Club Tenis 2026",
    "2026tenis",
    "admin-recepcion",
    "Turno2026",
    "parque2026",
    "qwertyuiop",
    "abcd1234",
    "12345678",
    "22222222",
    "aaaaaaaa",
    "        ",
    "",
  ])("rechaza «%s»", (p) => {
    expect(isGuessablePassword(p, "recepcion")).toBe(true);
  });
  it("responde enseguida aunque el usuario sea una palabra común repetida miles de veces", () => {
    const start = performance.now();
    expect(isGuessablePassword("admin".repeat(5000) + "x", "admin")).toBe(false);
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it("rechaza el propio usuario, con o sin números, aunque tenga símbolos", () => {
    expect(isGuessablePassword("maria.jose", "maria.jose")).toBe(true);
    expect(isGuessablePassword("Maria.Jose-2026", "maria.jose")).toBe(true);
    expect(isGuessablePassword("mariaxjose", "maria.jose")).toBe(false); // no es el mismo usuario
  });
  it.each([
    "ana-luz-canchas",
    "anaconda-verde",
    "tenis bajo la lluvia",
    "7-gatos-al-sol",
    "k3f9wq2x",
  ])("acepta «%s»", (p) => {
    expect(isGuessablePassword(p, "ana")).toBe(false);
  });
});
