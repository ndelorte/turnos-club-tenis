import { describe, expect, it } from "vitest";
import {
  categoryHints,
  linkMatchPlayers,
  parseMatchPlayers,
  resolvePlayerName,
  type LinkCandidate,
} from "@/domain/match-players-link";

const c = (clientId: string, name: string, categories: string[] = []): LinkCandidate => ({
  clientId,
  name,
  categories: categories.map((category) => ({ category, modality: null, level: null })),
});
const pool = [
  c("1", "Ana Pérez", ["Single primera"]),
  c("2", "Beto Gómez", ["Single primera"]),
  c("3", "Caro Salas", ["Doble primera"]),
  c("4", "Dani Ruiz", ["Doble primera"]),
  c("5", "Ana Gómez", ["Single segunda"]),
];

describe("parseMatchPlayers", () => {
  it("parte single y dobles", () => {
    expect(parseMatchPlayers("Ana / Beto").names).toEqual(["Ana", "Beto"]);
    expect(parseMatchPlayers(" Ana  /Beto VS Caro/ Dani ").names).toEqual([
      "Ana",
      "Beto",
      "Caro",
      "Dani",
    ]);
  });
  it("tolera «-» y «,» pero avisa", () => {
    const r = parseMatchPlayers("Ana - Beto, Caro");
    expect(r.names).toEqual(["Ana", "Beto", "Caro"]);
    expect(r.warnings.length).toBe(1);
  });
  it("no parte guiones dentro de un nombre", () => {
    expect(parseMatchPlayers("Ana-María / Beto").names).toEqual(["Ana-María", "Beto"]);
  });
});

describe("resolvePlayerName", () => {
  it("igualdad normalizada", () => {
    expect(resolvePlayerName("ana perez", pool)).toMatchObject({ status: "ok", clientId: "1" });
  });
  it("apellido único o por palabras", () => {
    expect(resolvePlayerName("Ruiz", pool)).toMatchObject({ status: "ok", clientId: "4" });
    expect(resolvePlayerName("Beto G", pool)).toMatchObject({ status: "ok", clientId: "2" });
  });
  it("ambiguo con candidatos y sin coincidencias", () => {
    const r = resolvePlayerName("Gómez", pool);
    expect(r.status).toBe("ambiguous");
    if (r.status === "ambiguous") expect(r.candidates.length).toBe(2);
    expect(resolvePlayerName("Zoe", pool).status).toBe("none");
  });
  it("la categoría del bloque desambigua", () => {
    expect(resolvePlayerName("Ana", pool).status).toBe("ambiguous");
    expect(resolvePlayerName("Ana", pool, "Single primera")).toMatchObject({ clientId: "1" });
    expect(resolvePlayerName("Ana", pool, "Single segunda — Master")).toMatchObject({
      clientId: "5",
    });
  });
  it("si nadie de la categoría coincide, busca entre todos", () => {
    expect(resolvePlayerName("Dani", pool, "Single primera")).toMatchObject({ clientId: "4" });
  });
});

describe("linkMatchPlayers", () => {
  it("vincula single y dobles", () => {
    const s = linkMatchPlayers("Ana Pérez / Beto", pool, "Single primera");
    expect(s).toMatchObject({ ok: true, clientIds: ["1", "2"] });
    const d = linkMatchPlayers("Ana Pérez / Beto vs Caro / Dani", pool);
    expect(d).toMatchObject({ ok: true, clientIds: ["1", "2", "3", "4"] });
  });
  it("no vincula si algo no resuelve", () => {
    const r = linkMatchPlayers("Ana / Zoe", pool);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("«Zoe»");
  });
  it("rechaza repetidos, de más y de menos", () => {
    expect(linkMatchPlayers("Ana Pérez / ana perez", pool).ok).toBe(false);
    expect(linkMatchPlayers("Ana Pérez", pool).ok).toBe(false);
    expect(linkMatchPlayers("a / b / c / d / e", pool).ok).toBe(false);
  });
});

describe("categoryHints", () => {
  it("reconoce modalidad y nivel escritos a mano", () => {
    expect(categoryHints("1ra")).toEqual({ level: "PRIMERA" });
    expect(categoryHints("Single Primera")).toEqual({ modality: "SINGLE", level: "PRIMERA" });
    expect(categoryHints("Dobles Int.")).toEqual({ modality: "DOBLE", level: "INTERMEDIA" });
    expect(categoryHints("Doble mixto 2da")).toEqual({ modality: "DOBLE_MIXTO", level: "SEGUNDA" });
    expect(categoryHints("Master 3ra")).toEqual({ level: "TERCERA" });
  });
  it("sin pistas no hay nada", () => {
    expect(categoryHints("Final Master")).toEqual({});
    expect(categoryHints(null)).toEqual({});
  });
});

describe("matching aproximado (tipeos)", () => {
  const enrolled = [
    c("1", "Juan Rodriguez"),
    c("2", "Laura Fernandez"),
    c("3", "Pedro Barboza"),
    c("4", "Marta Montenegro"),
    c("5", "Luis Sol"),
    c("6", "Ana Vega Castillo"),
    c("7", "Sofia Perez"),
    c("8", "Sofia Peres"),
  ];
  it("resuelve tipeos de un solo candidato", () => {
    for (const [typo, id] of [
      ["Rodriuguez", "1"],
      ["RODRGUEZ", "1"],
      ["Fernnadez", "2"],
      ["barbosa", "3"],
      ["montenegrio", "4"],
      ["vega castilo", "6"],
    ] as const) {
      expect(resolvePlayerName(typo, enrolled, null, true)).toMatchObject({
        status: "ok",
        clientId: id,
        approx: true,
      });
    }
  });
  it("sin fuzzy no aproxima", () => {
    expect(resolvePlayerName("Rodriuguez", enrolled).status).toBe("none");
  });
  it("tokens cortos no matchean aproximado: «Slo» no es «Sol»", () => {
    expect(resolvePlayerName("Slo", enrolled, null, true).status).toBe("none");
  });
  it("un empate entre dos candidatos queda ambiguo", () => {
    const r = resolvePlayerName("Sofia Pere", enrolled, null, true);
    expect(r.status).toBe("ambiguous");
    expect(resolvePlayerName("Pere", enrolled, null, true).status).toBe("ambiguous");
  });
  it("los exactos tienen prioridad y no se marcan como aproximados", () => {
    const r = resolvePlayerName("Sofia Perez", enrolled, null, true);
    expect(r).toMatchObject({ status: "ok", clientId: "7" });
    expect((r as { approx?: boolean }).approx).toBeUndefined();
  });
  it("linkMatchPlayers avisa de los aproximados", () => {
    const r = linkMatchPlayers("Rodriuguez / Fernnadez", enrolled);
    expect(r).toMatchObject({ ok: true, clientIds: ["1", "2"] });
    if (r.ok) {
      expect(r.approx).toHaveLength(2);
      expect(r.warnings[0]).toContain("aprox");
    }
  });
});
