import { describe, expect, it } from "vitest";
import { tournamentPlayers } from "@/lib/tournament-players";

const p = (...names: string[]) => names.map((name) => ({ name }));

describe("jugadores de un partido de torneo", () => {
  it("junta los jugadores cargados y el texto libre", () => {
    expect(tournamentPlayers({ participants: p("Ana", "Luis"), players: null })).toBe("Ana / Luis");
    expect(tournamentPlayers({ participants: [], players: " Gómez vs Pérez " })).toBe(
      "Gómez vs Pérez",
    );
    expect(tournamentPlayers({ participants: p("Ana"), players: "Luis (invitado)" })).toBe(
      "Ana · Luis (invitado)",
    );
  });
  it("no repite a los jugadores que ya están en el texto", () => {
    expect(tournamentPlayers({ participants: p("Ana", "Luis"), players: "Ana vs Luis" })).toBe(
      "Ana vs Luis",
    );
    expect(tournamentPlayers({ participants: [], players: null })).toBe("");
  });
});
