import { describe, expect, it } from "vitest";
import {
  TEAM_NAME_MAX,
  captainKeyOf,
  planLigaImport,
  summarizeLigaPlan,
  type WebLigaTeam,
} from "@/domain/liga-import";

const categories = [
  { id: "c1", name: "Damas A" },
  { id: "c2", name: "Mixto B" },
];
const team = (id: string, categoryId: string, name: string, captainName: string | null) =>
  ({ id, categoryId, name, captainName }) satisfies WebLigaTeam;

describe("capitán de un equipo de la web", () => {
  it("la clave es el nombre sin orden, mayúsculas ni tildes; sin nombre, el equipo", () => {
    expect(captainKeyOf({ id: "t1", captainName: "Beltrán Lorena" })).toBe(
      captainKeyOf({ id: "t2", captainName: "LORENA BELTRAN" }),
    );
    expect(captainKeyOf({ id: "t1", captainName: null })).toBe("t:t1");
    expect(captainKeyOf({ id: "t1", captainName: " , " })).toBe("t:t1");
  });
});

describe("plan de importación de la liga", () => {
  const teams = [
    team("t2", "c2", "MATCH POINT", "Medina Paula"),
    team("t1", "c1", "MATCH POINT", "Medina Paula"),
    team("t3", "c1", "VOLEADORAS", "Zamora Carolina"),
    team("t4", "c2", "PUNTO MIXTO", null),
    team("t5", "c2", "INVENCIBLES", "Castro Noelia"),
    team("t6", "cX", "SIN CATEGORIA", "Nadie"),
  ];
  const plan = (over: Partial<Parameters<typeof planLigaImport>[0]> = {}) =>
    planLigaImport({
      categories,
      teams,
      importedIds: new Set(),
      existingNameKeys: new Set(),
      hasCaptain: (k) => k.startsWith("n:"),
      ...over,
    });

  it("sigue el orden de las categorías; un nombre repetido en otra categoría lleva la categoría", () => {
    const rows = plan();
    expect(rows.map((r) => [r.externalId, r.name, r.category, r.status])).toEqual([
      ["t1", "MATCH POINT", "Damas A", "NUEVO"],
      ["t3", "VOLEADORAS", "Damas A", "NUEVO"],
      ["t2", "MATCH POINT (Mixto B)", "Mixto B", "NUEVO"],
      ["t4", "PUNTO MIXTO", "Mixto B", "SIN_CAPITAN"],
      ["t5", "INVENCIBLES", "Mixto B", "NUEVO"],
    ]);
    // La misma capitana en dos equipos comparte clave.
    expect(rows[0].captainKey).toBe(rows[2].captainKey);
    expect(rows[3].captainKey).toBe("t:t4");
  });

  it("lo ya importado (id) y lo ya cargado a mano (nombre) no se repite", () => {
    const rows = plan({
      importedIds: new Set(["t3"]),
      existingNameKeys: new Set(["invencibles", "voleadoras"]),
    });
    expect(Object.fromEntries(rows.map((r) => [r.externalId, r.status]))).toEqual({
      t1: "NUEVO",
      t3: "IMPORTADO",
      t2: "NUEVO",
      t4: "SIN_CAPITAN",
      t5: "EXISTE",
    });
    expect(summarizeLigaPlan(rows)).toEqual({
      nuevos: 2,
      importados: 1,
      existentes: 1,
      sinCapitan: 1,
    });
  });

  it("el nombre con la categoría agregada no pasa del largo máximo", () => {
    const long = "X".repeat(TEAM_NAME_MAX);
    const rows = plan({ teams: [team("a", "c1", long, "Uno"), team("b", "c2", long, "Dos")] });
    expect(rows[1].name.endsWith(" (Mixto B)")).toBe(true);
    expect(rows[1].name.length).toBe(TEAM_NAME_MAX);
  });
});
