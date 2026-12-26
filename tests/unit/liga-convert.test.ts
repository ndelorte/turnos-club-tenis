import { describe, expect, it } from "vitest";
import { suggestLigaTeams } from "@/domain/liga-convert";

const teams = [
  { id: "a", name: "VOLEADORAS", category: "Damas A" },
  { id: "b", name: "PUNTO FINAL", category: "Damas A" },
  { id: "c", name: "DROP SHOT A", category: "Mixto A" },
  { id: "d", name: "DROP SHOT B", category: "Mixto B" },
  { id: "e", name: "LA OVACION", category: "Caballeros A" },
  { id: "f", name: "LA OVACION DE QUINTA", category: "Caballeros B" },
  { id: "g", name: "MATCH POINT", category: "Damas A" },
  { id: "h", name: "MATCH POINT (Mixto B)", category: "Mixto B" },
];
const s = (teamName: string | null, rival: string | null) =>
  suggestLigaTeams(teams, { teamName, rival });

describe("equipos de la liga sugeridos para un partido viejo", () => {
  it("local por nombre (sin mayúsculas ni tildes) y visitante por el texto del rival", () => {
    expect(s("Voleadoras", "vs Punto Final")).toEqual({ homeId: "a", awayId: "b" });
    expect(s("voleadoras", "Voleadoras vs. PUNTO  FINAL")).toEqual({ homeId: "a", awayId: "b" });
    expect(s("Punto Final", "punto final")).toEqual({ homeId: "b", awayId: null });
  });

  it("un nombre contenido en otro: gana el más largo que aparece en el texto", () => {
    expect(s("Voleadoras", "vs la ovacion de quinta").awayId).toBe("f");
    expect(s("Voleadoras", "contra La Ovación").awayId).toBe("e");
  });

  it("sin coincidencia clara no sugiere nada", () => {
    expect(s("Otro Club", "vs Club Rival")).toEqual({ homeId: null, awayId: null });
    expect(s(null, null)).toEqual({ homeId: null, awayId: null });
    // Dos candidatos del mismo largo y ninguno de la categoría del local.
    expect(s("Voleadoras", "drop shot a / drop shot b").awayId).toBeNull();
    // ...pero la categoría del local desempata.
    expect(s("DROP SHOT B", "drop shot a / match point (mixto b)").awayId).toBe("h");
    expect(s("Voleadoras", "match point").awayId).toBe("g");
  });
});
