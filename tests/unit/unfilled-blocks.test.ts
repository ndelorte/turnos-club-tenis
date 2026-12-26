import { describe, expect, it } from "vitest";
import { hasPlayers, unfilledCancelDue } from "@/domain/unfilled-blocks";

describe("bloques de torneo mensual sin rivales", () => {
  it("tiene jugadores si hay alguno elegido o nombres escritos", () => {
    expect(hasPlayers(null, 0)).toBe(false);
    expect(hasPlayers("   ", 0)).toBe(false);
    expect(hasPlayers("Pérez vs Gómez", 0)).toBe(true);
    expect(hasPlayers(null, 2)).toBe(true);
  });

  it("se cancela desde las 6:00 del día del partido", () => {
    expect(unfilledCancelDue("2026-11-10", { date: "2026-11-10", minutes: 5 * 60 + 59 })).toBe(
      false,
    );
    expect(unfilledCancelDue("2026-11-10", { date: "2026-11-10", minutes: 6 * 60 })).toBe(true);
    expect(unfilledCancelDue("2026-11-11", { date: "2026-11-10", minutes: 23 * 60 })).toBe(false);
  });
});
