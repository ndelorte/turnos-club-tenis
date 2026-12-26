import { describe, expect, it } from "vitest";
import { matchPlayersText, matchesNameQuery } from "@/domain/names";

describe("matchesNameQuery", () => {
  const name = "Martín Soler";
  it("encuentra por el comienzo del nombre o del apellido", () => {
    expect(matchesNameQuery(name, "mar")).toBe(true);
    expect(matchesNameQuery(name, "sol")).toBe(true);
    expect(matchesNameQuery(name, "SOLER")).toBe(true);
  });
  it("con varias palabras, todas tienen que coincidir, en cualquier orden", () => {
    expect(matchesNameQuery(name, "martin so")).toBe(true);
    expect(matchesNameQuery(name, "soler mar")).toBe(true);
    expect(matchesNameQuery(name, "martin gomez")).toBe(false);
  });
  it("ignora tildes y no coincide por letras sueltas del medio", () => {
    expect(matchesNameQuery(name, "martín")).toBe(true);
    expect(matchesNameQuery("Ana Pérez", "perez")).toBe(true);
    expect(matchesNameQuery(name, "tin")).toBe(false);
    expect(matchesNameQuery(name, "a")).toBe(false);
  });
  it("sin texto no sugiere nada", () => {
    expect(matchesNameQuery(name, "")).toBe(false);
    expect(matchesNameQuery(name, "   ")).toBe(false);
  });
});

describe("matchPlayersText", () => {
  it("single: los dos jugadores", () => {
    expect(matchPlayersText(["Ana", "Beto"], false)).toBe("Ana / Beto");
    expect(matchPlayersText(["Ana", ""], false)).toBe("Ana");
  });
  it("dobles: pareja 1 vs pareja 2, aunque falte alguno", () => {
    expect(matchPlayersText(["Ana", "Beto", "Caro", "Dani"], true)).toBe(
      "Ana / Beto vs Caro / Dani",
    );
    expect(matchPlayersText(["Ana", "", "Caro", ""], true)).toBe("Ana vs Caro");
    expect(matchPlayersText(["Ana", "Beto", "", ""], true)).toBe("Ana / Beto");
    expect(matchPlayersText(["", "", "", ""], true)).toBe("");
  });
});
